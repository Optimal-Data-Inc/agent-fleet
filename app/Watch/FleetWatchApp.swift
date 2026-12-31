import SwiftUI
import WatchConnectivity
import WatchKit
import WidgetKit

// The watch has no connection to the Mac of its own, so everything goes through the iPhone app (iOS/WatchBridge.swift).
// It asks ({"cmd": "agents" | "send" | "text" | "stop" | "peek" | "note" | "start" | "opti", …}) and the phone answers;
// the phone also sends the list on its own whenever it learns something, which keeps the watch face current.

@Observable final class WatchLink: NSObject, WCSessionDelegate {
    var snap = WatchSnapshot()
    var loaded = false
    var problem = ""
    /// A line that confirms what just happened ("Saved to Brain Dump"), shown for a few seconds.
    var flash = ""
    /// An agent a complication or a new-agent start asked to open.
    var open: String?

    func start() {
        #if targetEnvironment(simulator)
        // no phone to ask in the simulator: sample agents, so the layout can be looked at
        snap = .sample; loaded = true
        if let name = ProcessInfo.processInfo.environment["FLEET_SELECT"], !name.isEmpty { open = name }
        return
        #else
        if let cached = WatchStore.load() { snap = cached; loaded = true } // something to look at before the phone answers
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
        #endif
    }
    func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
        let waiting = session.receivedApplicationContext
        Task { @MainActor in if !waiting.isEmpty { take(waiting) }; await refresh() }
    }
    func sessionReachabilityDidChange(_ session: WCSession) { Task { @MainActor in await refresh() } }
    // what the phone sends unasked: the list after a push, and at once when a watch-face complication is showing it
    func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) { Task { @MainActor in take(applicationContext) } }
    func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) { Task { @MainActor in take(userInfo) } }

    /// A fresh list from the phone: show it, keep it, and redraw the watch face.
    @MainActor private func take(_ payload: [String: Any]) {
        let new = WatchSnapshot(payload)
        guard new.at >= snap.at else { return } // an older list that arrived late
        let before = Set(snap.needs.map { "\($0.name):\($0.since)" })
        if loaded, new.needs.contains(where: { !before.contains("\($0.name):\($0.since)") }) { WKInterfaceDevice.current().play(.notification) } // a new question while you're looking
        snap = new; loaded = true; problem = ""
        WatchStore.save(payload)
        WidgetCenter.shared.reloadAllTimelines()
    }

    /// One request to the phone. Throws a line you can show when the phone is away or the Mac can't be reached.
    func ask(_ message: [String: Any]) async throws -> [String: Any] {
        #if targetEnvironment(simulator)
        try? await Task.sleep(for: .seconds(1))
        switch message["cmd"] as? String {
        case "peek": return ["lines": ["● Editing MealPlan.swift", "  ⎿ Added 12 lines, removed 3", "● Bash(./build.sh ios)", "  ⎿ ** BUILD SUCCEEDED **", "✻ Thinking… (42s)"]]
        case "opti": return ["reply": "Two agents are working and shopping-search is waiting on you about the search migration.", "thread": 1]
        case "start": return ["name": "claude-4f2a"]
        default: return ["ok": true]
        }
        #else
        guard WCSession.default.activationState == .activated, WCSession.default.isReachable else { throw Problem("Your iPhone isn't in reach.") }
        return try await withCheckedThrowingContinuation { c in
            WCSession.default.sendMessage(message, replyHandler: { r in
                if let e = r["error"] as? String { c.resume(throwing: Problem(e)) } else { c.resume(returning: r) }
            }, errorHandler: { _ in c.resume(throwing: Problem("Your iPhone didn't answer.")) })
        }
        #endif
    }
    struct Problem: LocalizedError { let text: String; init(_ t: String) { text = t }; var errorDescription: String? { text } }

    @MainActor func refresh() async {
        #if !targetEnvironment(simulator)
        do { take(try await ask(["cmd": "agents"])) } catch { problem = error.localizedDescription }
        #endif
    }

    /// Run something on the phone, tap the wrist with how it went, and say so on screen.
    @MainActor @discardableResult func run(_ message: [String: Any], done: String) async -> [String: Any]? {
        do {
            let r = try await ask(message)
            WKInterfaceDevice.current().play(.success)
            show(done)
            await refresh()
            return r
        } catch {
            WKInterfaceDevice.current().play(.failure)
            show(error.localizedDescription)
            return nil
        }
    }
    @MainActor private func show(_ text: String) {
        flash = text
        Task { try? await Task.sleep(for: .seconds(4)); if flash == text { flash = "" } }
    }

    @MainActor func answer(_ a: WatchAgent, key: String, label: String) async { await run(["cmd": "send", "name": a.name, "key": key, "since": a.since], done: "Sent “\(label)” to \(a.name)") }
    @MainActor func tell(_ a: WatchAgent, _ text: String) async { await run(["cmd": "text", "name": a.name, "text": text], done: "Sent to \(a.name)") }
    @MainActor func stop(_ a: WatchAgent) async { await run(["cmd": "stop", "name": a.name], done: "Interrupted \(a.name)") }
    @MainActor func note(_ text: String) async { await run(["cmd": "note", "text": text], done: "Saved to Brain Dump") }
    @MainActor func startAgent(_ prompt: String) async {
        if let name = (await run(["cmd": "start", "text": prompt], done: "Agent started"))?["name"] as? String { show("Started \(name)") }
    }
}

@main
struct FleetWatchApp: App {
    @State private var link = WatchLink()
    var body: some Scene {
        WindowGroup { WatchHome().environment(link).task { link.start() } }
    }
}

struct WatchHome: View {
    @Environment(WatchLink.self) private var link
    @Environment(\.scenePhase) private var phase
    @State private var path: [String] = []
    @State private var opti = false

    var body: some View {
        NavigationStack(path: $path) {
            List {
                if !link.flash.isEmpty { Label(link.flash, systemImage: "checkmark.circle.fill").font(.footnote).foregroundStyle(Color.fleetGreen).listRowBackground(Color.clear) }
                if !link.problem.isEmpty {
                    // the phone is away: what's below is the last list it sent
                    VStack(alignment: .leading, spacing: 2) {
                        Label(link.problem, systemImage: "iphone.slash").font(.footnote).foregroundStyle(.orange)
                        if link.loaded { Text("Showing \(link.snap.at, format: .relative(presentation: .named))").font(.caption2).foregroundStyle(.secondary) }
                    }.listRowBackground(Color.clear)
                }
                shortcuts
                let needs = link.snap.needs, working = link.snap.working, finished = link.snap.finished
                if !needs.isEmpty {
                    Section("Needs you") {
                        ForEach(needs) { a in
                            NavigationLink(value: a.name) { row(a, lines: 4) }.listRowBackground(RoundedRectangle(cornerRadius: 14).fill(a.color.opacity(0.22)))
                            ForEach(a.replies.prefix(3), id: \.self) { r in
                                Button { Task { await link.answer(a, key: r[0], label: r[1]) } } label: { Text(r[1]).font(.body.weight(.semibold)).frame(maxWidth: .infinity) }
                                    .listRowBackground(RoundedRectangle(cornerRadius: 14).fill(r == a.replies.first ? Color.fleetGreen.opacity(0.85) : Color.gray.opacity(0.3)))
                            }
                        }
                    }
                }
                if !working.isEmpty { Section("Working") { ForEach(working) { a in NavigationLink(value: a.name) { row(a, lines: 2) } } } }
                if !finished.isEmpty { Section("Finished") { ForEach(finished.prefix(6)) { a in NavigationLink(value: a.name) { row(a, lines: 1) } } } }
                if link.loaded && link.snap.agents.isEmpty { Text("No agents are running. Start one with the plus button.").font(.footnote).foregroundStyle(.secondary).listRowBackground(Color.clear) }
                if !link.loaded && link.problem.isEmpty { ProgressView().listRowBackground(Color.clear) }
            }
            .navigationTitle(link.snap.needs.isEmpty ? "Fleet" : link.snap.summary)
            .navigationDestination(for: String.self) { WatchAgentView(name: $0) }
            .navigationDestination(isPresented: $opti) { WatchOpti() }
            .refreshable { await link.refresh() }
        }
        // a tap on a watch-face complication opens the agent it was showing
        .onOpenURL { url in if url.host() == "agent", let name = url.pathComponents.dropFirst().first { path = [name] } else if url.host() == "opti" { opti = true } }
        .onChange(of: link.open, initial: true) { if let name = link.open { if name == "@opti" { opti = true } else { path = [name] }; link.open = nil } }
        // the phone is only asked while you're looking: every 10 s, and when the watch wakes
        .task(id: phase) { while phase == .active && !Task.isCancelled { await link.refresh(); try? await Task.sleep(for: .seconds(10)) } }
    }

    /// Three round buttons across the top: talk to Opti, dictate a note, dictate a new agent.
    private var shortcuts: some View {
        HStack(spacing: 8) {
            Button { opti = true } label: { Image(systemName: "mic.fill").frame(maxWidth: .infinity) }.tint(.fleetGreen)
            TextFieldLink(prompt: Text("A note for Brain Dump")) { Image(systemName: "square.and.pencil").frame(maxWidth: .infinity) } onSubmit: { t in Task { await link.note(t) } }.tint(.fleetAmber)
            TextFieldLink(prompt: Text("What should the agent do?")) { Image(systemName: "plus").frame(maxWidth: .infinity) } onSubmit: { t in Task { await link.startAgent(t) } }.tint(.fleetBlue)
        }
        .buttonStyle(.bordered).buttonBorderShape(.capsule).font(.body.weight(.semibold))
        .listRowBackground(Color.clear).listRowInsets(EdgeInsets())
    }

    private func row(_ a: WatchAgent, lines: Int) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 5) {
                Circle().fill(a.color).frame(width: 7, height: 7)
                Text(a.name).font(.headline).lineLimit(1)
                Spacer(minLength: 2)
                Text(a.age).font(.caption2).foregroundStyle(.secondary)
            }
            if !a.line.isEmpty { Text(a.line).font(.footnote).foregroundStyle(a.needsYou ? .primary : .secondary).lineLimit(lines) }
        }
    }
}

/// One agent: the whole question, every answer it offers, a dictated reply, what it's printing, and a way to stop it.
struct WatchAgentView: View {
    @Environment(WatchLink.self) private var link
    @Environment(\.dismiss) private var dismiss
    let name: String
    @State private var lines: [String] = []

    var body: some View {
        ScrollView {
            if let a = link.snap.agents.first(where: { $0.name == name }) {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 5) {
                        Circle().fill(a.color).frame(width: 8, height: 8)
                        Text(a.statusText).font(.footnote.weight(.semibold)).foregroundStyle(a.color)
                        Spacer()
                        Text([a.tool, a.age].filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption2).foregroundStyle(.secondary)
                    }
                    if !a.line.isEmpty { Text(a.line).font(.body) }
                    if !link.flash.isEmpty { Label(link.flash, systemImage: "checkmark.circle.fill").font(.footnote).foregroundStyle(Color.fleetGreen) }
                    ForEach(a.replies, id: \.self) { r in
                        Button { Task { await link.answer(a, key: r[0], label: r[1]) } } label: { Text(r[1]).frame(maxWidth: .infinity) }
                            .buttonStyle(.borderedProminent).tint(r == a.replies.first ? Color.fleetGreen : Color.gray.opacity(0.5))
                    }
                    TextFieldLink(prompt: Text("Tell \(a.name)")) { Label(a.needsYou ? "Say something else" : "Tell it something", systemImage: "mic.fill").frame(maxWidth: .infinity) } onSubmit: { t in Task { await link.tell(a, t) } }
                        .buttonStyle(.bordered)
                    if a.working { Button(role: .destructive) { Task { await link.stop(a) } } label: { Label("Interrupt", systemImage: "stop.fill").frame(maxWidth: .infinity) }.buttonStyle(.bordered) }
                    if !lines.isEmpty {
                        Text("On its screen").font(.caption2.weight(.semibold)).foregroundStyle(.secondary).padding(.top, 4)
                        Text(lines.joined(separator: "\n")).font(.system(size: 11, design: .monospaced)).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
                    }
                }.padding(.horizontal, 4)
            } else {
                ContentUnavailableView("\(name) is gone", systemImage: "rectangle.stack", description: Text("It finished or was closed."))
            }
        }
        .navigationTitle(name)
        // what it's printing right now, looked at again every 6 s while this is open
        .task { while !Task.isCancelled { if let l = (try? await link.ask(["cmd": "peek", "name": name]))?["lines"] as? [String] { lines = l }; try? await Task.sleep(for: .seconds(6)) } }
    }
}

/// Talk to Opti: dictate or scribble, the answer comes back as text, and the conversation carries on.
struct WatchOpti: View {
    @Environment(WatchLink.self) private var link
    struct Line: Identifiable { let id = UUID(); let mine: Bool; let text: String }
    @State private var lines: [Line] = []
    @State private var thread: Int?
    @State private var busy = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                if lines.isEmpty { Text("Ask about your agents, add a note, or have Opti start something.").font(.footnote).foregroundStyle(.secondary) }
                ForEach(lines) { l in
                    Text(l.text).font(l.mine ? .footnote : .body).foregroundStyle(l.mine ? .secondary : .primary)
                        .frame(maxWidth: .infinity, alignment: l.mine ? .trailing : .leading).multilineTextAlignment(l.mine ? .trailing : .leading)
                }
                if busy { ProgressView().frame(maxWidth: .infinity) } else {
                    TextFieldLink(prompt: Text("Ask Opti")) { Label(lines.isEmpty ? "Ask Opti" : "Reply", systemImage: "mic.fill").frame(maxWidth: .infinity) } onSubmit: { send($0) }
                        .buttonStyle(.borderedProminent).tint(.fleetGreen)
                }
            }.padding(.horizontal, 4)
        }
        .defaultScrollAnchor(.bottom)
        .navigationTitle("Opti")
    }

    private func send(_ text: String) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, !busy else { return }
        lines.append(Line(mine: true, text: t)); busy = true
        Task {
            var message: [String: Any] = ["cmd": "opti", "text": t]
            if let thread { message["thread"] = thread }
            do {
                let r = try await link.ask(message)
                thread = r["thread"] as? Int ?? thread
                lines.append(Line(mine: false, text: r["reply"] as? String ?? ""))
                WKInterfaceDevice.current().play(.success)
            } catch {
                lines.append(Line(mine: false, text: error.localizedDescription))
                WKInterfaceDevice.current().play(.failure)
            }
            busy = false
            await link.refresh() // Opti may have started or answered an agent
        }
    }
}
