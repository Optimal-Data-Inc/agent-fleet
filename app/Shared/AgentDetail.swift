import LocalAuthentication
import SwiftUI
import PhotosUI
import UniformTypeIdentifiers

/// One agent: its conversation, live screen and git changes, with the reply box underneath.
struct AgentDetail: View {
    @Environment(Fleet.self) private var fleet
    let name: String
    @AppStorage("detail.tab") private var saved = "chat"
    @State private var pending = ""
    @State private var terminal = false
    @State private var pauseUntil = false

    var body: some View {
        if let a = fleet.agent(name) { content(a) } else if !fleet.loaded { ProgressView() // opened from a notification, list not in yet
        } else {
            ContentUnavailableView("This agent has ended", systemImage: "checkmark.circle", description: Text("Its conversation is in History."))
        }
    }

    @ViewBuilder private func content(_ a: Agent) -> some View {
        let subs = a.subagents ?? []
        let tab = !a.controllable ? "chat" : (saved == "chat" && !a.hasChat) || (saved == "subagents" && subs.isEmpty) ? (a.hasChat ? "chat" : "screen") : saved
        VStack(spacing: 0) {
            if a.controllable {
                Picker("View", selection: $saved) {
                    if a.hasChat { Text("Chat").tag("chat") }
                    Text("Screen").tag("screen")
                    Text("Changes").tag("changes")
                    Text("Files").tag("files")
                    if !subs.isEmpty { Text("Subs").tag("subagents") } // "Subagents" truncates beside four tabs on a phone
                }.pickerStyle(.segmented).labelsHidden().padding(.horizontal).padding(.vertical, 8)
            }
            Group {
                if !a.controllable && !a.hasChat {
                    ContentUnavailableView("Read-only", systemImage: "eye", description: Text("This agent was started in a plain terminal window, so Fleet can see it but can't type into it."))
                } else if tab == "chat" {
                    ChatView(tool: a.tool, id: a.sessionId, agent: a.name, cwd: a.cwd, live: true,
                             waiting: a.status == .needsYou && a.ask == nil ? a.message : "",
                             working: a.status == .working ? (a.workingLine.isEmpty ? "Working…" : a.workingLine)
                                : a.status == .waiting ? (a.workingLine.isEmpty ? "Waiting on a background job, it picks up again when that finishes" : a.workingLine) : "",
                             pending: $pending, peek: a.controllable)
                } else if tab == "changes" { ChangesView(name: a.name)
                } else if tab == "files" { FilesView(cwd: a.cwd)
                } else if tab == "subagents" { SubagentsList(tool: a.tool, cwd: a.cwd, subs: subs)
                } else { TermPane(name: a.name, mode: .screen) }
            }.frame(maxWidth: .infinity, maxHeight: .infinity)
            if let k = a.keyAsk { KeyBox(ask: k, agent: a.name).id(k.name) }
            if let s = a.sudoAsk { SudoBox(ask: s).id(s.id) }
            if let t = a.toolAsk { ToolBox(ask: t, agent: a.name).id(t.id) }
            if !a.controllable {
                if a.hasChat { note("This one runs in a plain terminal window, so it's read-only here. Add to Fleet moves it into Fleet with the same conversation.") }
            } else if let ask = a.ask { AskForm(ask: ask).id(ask.id)
            } else if a.pid != nil, !a.hasChat, ["claude", "codex"].contains(a.tool), a.ageS > 20, a.lastLine.isEmpty {
                // started but nothing on its screen and no conversation: the tool itself isn't launching (seen when macOS held a new version back)
                note("\(a.toolLabel) hasn't started after \(a.ageS) seconds. If Screen is still empty, it isn't launching on your Mac: run \(a.tool) --version in Terminal there to see why.")
                Composer(agent: a, pending: $pending)
            } else if a.pid != nil { Composer(agent: a, pending: $pending)
            } else { note("This agent exited (\(a.exit)). Its last screen is kept under Screen.") }
        }
        .background(Color.fleetBack)
        .navigationTitle(a.name)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        #else
        .navigationSubtitle("\(a.status.label) · \(a.toolLabel) · \(a.folderName)")
        #endif
        .toolbar {
            #if os(iOS)
            ToolbarItem(placement: .principal) {
                VStack(spacing: 0) {
                    Text(a.name).font(.headline).lineLimit(1)
                    Text("\(a.status.label) · \(a.toolLabel) · \(a.folderName)").font(.caption2).foregroundStyle(a.status == .needsYou ? Color.fleetAmber : .secondary).lineLimit(1)
                }
            }
            #endif
            ToolbarItemGroup(placement: .primaryAction) {
                if !a.controllable && a.pid != nil && !a.sessionId.isEmpty {
                    Button("Add to Fleet") { fleet.act { try await $0.run("POST", "/api/agents/\(FleetClient.enc(a.name))/adopt") } }
                }
                if a.controllable {
                    Button("Terminal", systemImage: "apple.terminal") { terminal = true }.keyboardShortcut("t")
                    if a.canPause {
                        Menu("Pause", systemImage: "pause") {
                            Button("Pause now") { fleet.act { try await $0.run("POST", "/api/agents/\(FleetClient.enc(a.name))/pause") } }
                            Button("Pause until…") { pauseUntil = true }
                        }
                    }
                }
            }
        }
        .sheet(isPresented: $pauseUntil) { PauseUntilSheet(agent: a) }
        #if os(iOS)
        .fullScreenCover(isPresented: $terminal) { FullTerminal(name: a.name) }
        #else
        .sheet(isPresented: $terminal) { FullTerminal(name: a.name).frame(minWidth: 900, minHeight: 560) }
        #endif
    }

    private func note(_ text: String) -> some View {
        Text(text).font(.footnote).foregroundStyle(.secondary).padding().frame(maxWidth: .infinity, alignment: .leading).background(.bar)
    }
}

// MARK: - Reply box

/// The helpers an agent started (Claude's Agent tool, Codex's spawned threads); each opens its own conversation.
struct SubagentsList: View {
    let tool: String
    let cwd: String
    let subs: [Subagent]

    var body: some View {
        List {
            Section {
                ForEach(subs, id: \.self) { s in
                    if let id = s.id {
                        NavigationLink { SubagentChat(tool: tool, id: id, cwd: cwd, sub: s) } label: { row(s) }
                    } else { row(s) }
                }
            } footer: { Text("Subagents from the last 12 hours. Tap one to read what it was asked and what it did.") }
        }
    }

    private func row(_ s: Subagent) -> some View {
        HStack(spacing: 12) {
            Circle().fill(s.running ? Color.fleetGreen : Color.secondary.opacity(0.4)).frame(width: 9, height: 9)
            VStack(alignment: .leading, spacing: 2) {
                Text(s.title).lineLimit(2)
                Text("\(s.type) · \(s.running ? "running" : "done") · \(Date(timeIntervalSince1970: s.updated / 1000).formatted(.relative(presentation: .named)))")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
    }
}

struct SubagentChat: View {
    let tool: String
    let id: String
    let cwd: String
    let sub: Subagent

    var body: some View {
        ChatView(tool: tool, id: id, cwd: cwd, live: sub.running, working: sub.running ? "Working…" : "", pending: .constant(""))
            .background(Color.fleetBack)
            .navigationTitle(sub.title)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
    }
}

struct Composer: View {
    @Environment(Fleet.self) private var fleet
    let agent: Agent
    @Binding var pending: String
    @State private var text = ""
    @State private var queuing: [String] = []
    @State private var attached: [Attachment] = []
    @State private var photos: [PhotosPickerItem] = []
    @State private var pickFile = false
    @State private var pickPhoto = false
    @FocusState private var focused: Bool

    struct Attachment: Identifiable { let id = UUID(); let name: String; let image: Bool; var path: String?; var failed = false }

    private var busy: Bool { agent.status == .working }
    private var uploading: Bool { attached.contains { $0.path == nil && !$0.failed } }
    private var canSend: Bool { (!text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || attached.contains { $0.path != nil }) && !uploading }
    private var draftKey: String { "draft.\(agent.name)" }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !agent.queued.isEmpty || !queuing.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Queued · sends when \(agent.name) finishes").font(.caption).foregroundStyle(.secondary)
                    ForEach(agent.queued) { q in
                        HStack {
                            Text(q.text).font(.footnote).lineLimit(2)
                            Spacer()
                            Button("Send now") { fleet.act { try await $0.run("POST", "/api/queued/\(q.id)/send") } }.controlSize(.small)
                            Button("Remove", systemImage: "xmark") { fleet.act { try await $0.run("DELETE", "/api/queued/\(q.id)") } }.labelStyle(.iconOnly).controlSize(.small)
                        }
                    }
                    ForEach(queuing, id: \.self) { Text($0).font(.footnote).foregroundStyle(.secondary).lineLimit(2) }
                }.buttonStyle(.bordered)
            }
            ScrollView(.horizontal) {
                HStack(spacing: 6) {
                    ForEach(agent.quickReplies, id: \.self) { q in chip(q.label, key: q.key, hint: q.key) }
                    if agent.status == .needsYou && agent.quickReplies.isEmpty {
                        chip("↑", key: "Up"); chip("↓", key: "Down"); chip("Select", key: "Enter", hint: "⏎")
                    }
                    chip("Interrupt", key: "Escape", hint: "esc")
                    if !agent.mode.isEmpty || ["claude", "copilot", "agy"].contains(agent.tool) { chip(agent.mode.isEmpty ? "Mode" : agent.mode, key: "BTab", hint: "⇧⇥") }
                }
            }.scrollIndicators(.hidden)
            if !attached.isEmpty {
                ScrollView(.horizontal) {
                    HStack {
                        ForEach(attached) { a in
                            HStack(spacing: 4) {
                                if a.path == nil && !a.failed { ProgressView().controlSize(.mini) }
                                Image(systemName: a.failed ? "exclamationmark.triangle" : a.image ? "photo" : "doc")
                                Text(a.failed ? "Couldn't upload" : a.name).lineLimit(1)
                                Button("Remove \(a.name)", systemImage: "xmark") { attached.removeAll { $0.id == a.id } }.labelStyle(.iconOnly).buttonStyle(.plain)
                            }.font(.caption).padding(.horizontal, 8).padding(.vertical, 5).background(Color.fleetChip, in: Capsule())
                        }
                    }
                }
            }
            HStack(alignment: .bottom, spacing: 8) {
                Menu("Add a photo or file", systemImage: "plus") {
                    Button("Photo or video", systemImage: "photo") { pickPhoto = true }
                    Button("File", systemImage: "doc") { pickFile = true }
                }.labelStyle(.iconOnly).menuStyle(.button).menuIndicator(.hidden).buttonStyle(.bordered).buttonBorderShape(.circle).fixedSize()
                TextField(busy ? "Queue a message for when \(agent.name) finishes…" : "Reply to \(agent.name)…", text: $text, axis: .vertical)
                    .lineLimit(1...8).textFieldStyle(.plain).focused($focused)
                    .padding(.horizontal, 12).padding(.vertical, 8)
                    .background(Color.fleetCard, in: RoundedRectangle(cornerRadius: 18))
                    #if os(macOS)
                    .onSubmit(submit) // Return sends; Option-Return makes a new line
                    #endif
                Button(busy ? "Queue" : "Send", systemImage: busy ? "clock" : "arrow.up", action: submit)
                    .labelStyle(.iconOnly).buttonStyle(.borderedProminent).buttonBorderShape(.circle).tint(.fleetGreen).disabled(!canSend)
                    .keyboardShortcut(.return, modifiers: .command)
            }
        }
        .padding(.horizontal).padding(.vertical, 10)
        .background(.bar)
        .onAppear { text = UserDefaults.standard.string(forKey: draftKey) ?? "" }
        .onChange(of: text) { UserDefaults.standard.set(text.isEmpty ? nil : text, forKey: draftKey) }
        .onChange(of: agent.queued.count) { queuing = [] }
        .photosPicker(isPresented: $pickPhoto, selection: $photos, matching: .any(of: [.images, .videos]))
        .onChange(of: photos) {
            for item in photos {
                if item.supportedContentTypes.contains(where: { $0.conforms(to: .movie) }) {
                    add(name: "Video", image: false) { c in
                        guard let v = try await item.loadTransferable(type: PickedVideo.self) else { return nil }
                        defer { try? FileManager.default.removeItem(at: v.url.deletingLastPathComponent()) }
                        return try await c.upload(file: v.url)
                    }
                } else {
                    add(name: "Photo", image: true) { c in
                        guard let d = try await item.loadTransferable(type: Data.self) else { return nil }
                        return try await c.upload(d, name: "Photo", image: true)
                    }
                }
            }
            photos = []
        }
        .fileImporter(isPresented: $pickFile, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            for url in (try? result.get()) ?? [] {
                let image = UTType(filenameExtension: url.pathExtension)?.conforms(to: .image) ?? false
                add(name: url.lastPathComponent, image: image) { c in
                    let ok = url.startAccessingSecurityScopedResource(); defer { if ok { url.stopAccessingSecurityScopedResource() } }
                    return image ? try await c.upload(Data(contentsOf: url), name: url.lastPathComponent, image: true) : try await c.upload(file: url)
                }
            }
        }
    }

    private func chip(_ label: String, key: String, hint: String? = nil) -> some View {
        Button { fleet.send(agent.name, key: key) } label: {
            HStack(spacing: 5) {
                if let hint, hint != label { Text(hint).font(.caption2.monospaced()).foregroundStyle(.secondary) }
                Text(label).lineLimit(1)
            }.font(.footnote)
        }.buttonStyle(.bordered).buttonBorderShape(.capsule).controlSize(.small)
    }

    /// Uploads start as soon as you pick: the agent gets the file's path on the Mac.
    private func add(name: String, image: Bool, send: @escaping (FleetClient) async throws -> String?) {
        let a = Attachment(name: name, image: image)
        attached.append(a)
        Task {
            var path: String?
            if let client = fleet.client { do { path = try await send(client) } catch { fleet.toast = error.localizedDescription } }
            if let i = attached.firstIndex(where: { $0.id == a.id }) { attached[i].path = path; attached[i].failed = path == nil }
        }
    }

    private func submit() {
        guard canSend, let client = fleet.client else { return }
        let ready = attached.filter { $0.path != nil }
        let t = ([text.trimmingCharacters(in: .whitespacesAndNewlines)] + ready.map { "[\($0.image ? "Photo" : "File"): \($0.path!)]" }).filter { !$0.isEmpty }.joined(separator: "\n\n")
        let name = FleetClient.enc(agent.name), queue = busy || !agent.queued.isEmpty
        text = ""; attached = []
        if queue { queuing.append(t) } else { pending = t }
        Task {
            do {
                try await client.run("POST", "/api/agents/\(name)/\(queue ? "queue" : "send")", ["text": t])
                await fleet.refresh(all: false)
            } catch { // nothing typed is lost: it goes back in the box
                text = t; pending = ""; queuing.removeAll { $0 == t }; fleet.toast = error.localizedDescription
            }
        }
    }
}

/// A video from Photos, as a file of its own (the one Photos hands over goes away).
struct PickedVideo: Transferable {
    let url: URL
    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .movie) { got in
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let url = dir.appendingPathComponent(got.file.lastPathComponent)
            try FileManager.default.copyItem(at: got.file, to: url)
            return PickedVideo(url: url)
        }
    }
}

// MARK: - Claude's question or plan as a form

struct AskForm: View {
    @Environment(Fleet.self) private var fleet
    let ask: Ask
    @State private var picks: [Set<String>] = []
    @State private var own: [String] = []
    @State private var feedback = ""
    @State private var busy = false
    @State private var error = ""

    private func answer(_ i: Int) -> String {
        let q = ask.questions[i]
        return (q.options.map(\.label).filter { picks[i].contains($0) } + [own[i].trimmingCharacters(in: .whitespaces)]).filter { !$0.isEmpty }.joined(separator: ", ")
    }
    private var ready: Bool { picks.count == ask.questions.count && ask.questions.indices.allSatisfy { !answer($0).isEmpty } }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if ask.kind == "plan" { plan } else { questions }
                if !error.isEmpty { Text(error).font(.footnote).foregroundStyle(.red) }
            }.padding()
        }
        .frame(maxHeight: 420).fixedSize(horizontal: false, vertical: true)
        .background(.bar)
        .onAppear { if picks.isEmpty { picks = ask.questions.map { _ in [] }; own = ask.questions.map { _ in "" } } }
    }

    @ViewBuilder private var plan: some View {
        Text("Plan for your approval").font(.headline)
        if !ask.plan.isEmpty { MarkdownText(ask.plan).padding(10).background(Color.fleetCard, in: RoundedRectangle(cornerRadius: 12)) }
        TextField("What should change? (for Keep planning)", text: $feedback, axis: .vertical).lineLimit(1...4).textFieldStyle(.roundedBorder)
        ViewThatFits {
            HStack { planButtons }
            VStack(alignment: .leading) { planButtons }
        }.disabled(busy)
    }
    @ViewBuilder private var planButtons: some View {
        Button("Keep planning") { submit(["feedback": feedback]) }.buttonStyle(.bordered)
        Button("Approve · ask before edits") { submit(["approve": "default"]) }.buttonStyle(.bordered)
        Button("Approve · auto mode") { submit(["approve": "auto"]) }.buttonStyle(.borderedProminent).tint(.fleetGreen)
    }

    @ViewBuilder private var questions: some View {
        if picks.count == ask.questions.count {
            ForEach(Array(ask.questions.enumerated()), id: \.offset) { i, q in
                VStack(alignment: .leading, spacing: 6) {
                    Text(q.question + (q.multiSelect == true ? " · pick any" : "")).font(.subheadline.weight(.semibold))
                    ForEach(q.options, id: \.self) { o in
                        let on = picks[i].contains(o.label)
                        Button {
                            if q.multiSelect == true { if on { picks[i].remove(o.label) } else { picks[i].insert(o.label) } } else { picks[i] = [o.label]; own[i] = "" }
                        } label: {
                            HStack(alignment: .top) {
                                Image(systemName: on ? (q.multiSelect == true ? "checkmark.square.fill" : "largecircle.fill.circle") : (q.multiSelect == true ? "square" : "circle"))
                                    .foregroundStyle(on ? Color.fleetGreen : .secondary)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(o.label).fontWeight(.medium)
                                    if let d = o.description, !d.isEmpty { Text(d).font(.footnote).foregroundStyle(.secondary) }
                                }.multilineTextAlignment(.leading)
                                Spacer(minLength: 0)
                            }
                            .padding(10).background(Color.fleetCard, in: RoundedRectangle(cornerRadius: 12))
                            .overlay(RoundedRectangle(cornerRadius: 12).stroke(on ? Color.fleetGreen : .clear, lineWidth: 1.5))
                        }.buttonStyle(.plain)
                    }
                    TextField("Or type your own answer", text: $own[i]).textFieldStyle(.roundedBorder)
                        .onChange(of: own[i]) { if q.multiSelect != true && !own[i].isEmpty { picks[i] = [] } }
                }
            }
            Button(busy ? "Sending…" : ask.questions.count > 1 ? "Submit answers" : "Submit") {
                submit(["answers": Dictionary(ask.questions.indices.map { (ask.questions[$0].question, answer($0)) }, uniquingKeysWith: { a, _ in a })])
            }.buttonStyle(.borderedProminent).tint(.fleetGreen).disabled(busy || !ready)
        }
    }

    private func submit(_ body: [String: Any]) {
        guard let client = fleet.client else { return }
        busy = true; error = ""
        Task {
            do { try await client.run("POST", "/api/ask/\(ask.id)/answer", body); await fleet.refresh(all: false) } catch let e { error = e.localizedDescription; busy = false }
        }
    }
}

// MARK: - A command that needs the Mac password

struct SudoBox: View {
    @Environment(Fleet.self) private var fleet
    let ask: SudoAsk
    @State private var password = ""
    @State private var busy = false
    @State private var error = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Label("Needs your Mac password", systemImage: "lock.fill").font(.subheadline.weight(.semibold))
                Spacer()
                Button("Not now") { send("DELETE", "/api/sudo/\(ask.id)", [:]) }.font(.footnote).disabled(busy)
            }
            Text(ask.why).font(.footnote).foregroundStyle(.secondary)
            Text(ask.command).font(.caption.monospaced()).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            HStack {
                SecureField("Mac password", text: $password).textFieldStyle(.roundedBorder).autocorrectionDisabled()
                Button(busy ? "Checking…" : "Run") { run() }
                    .buttonStyle(.borderedProminent).tint(.fleetGreen).disabled(busy || password.isEmpty)
            }
            Text("Runs this command once with full control of your Mac. Your password isn't saved or shown to the agent.").font(.caption).foregroundStyle(.secondary)
            if !error.isEmpty { Text(error).font(.footnote).foregroundStyle(.red) }
        }
        .padding().background(.bar)
    }

    private func run() {
        #if os(iOS)
        busy = true; error = ""
        Task {
            do {
                // Face ID, or the phone's passcode when that fails
                guard try await LAContext().evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Run this command on your Mac") else { busy = false; return }
                send("POST", "/api/sudo/\(ask.id)/run", ["password": password])
            } catch let e { error = e.localizedDescription; busy = false }
        }
        #else
        send("POST", "/api/sudo/\(ask.id)/run", ["password": password])
        #endif
    }

    private func send(_ method: String, _ path: String, _ body: [String: Any]) {
        guard let client = fleet.client else { busy = false; return }
        busy = true; error = ""; password = ""
        Task {
            do { try await client.run(method, path, body); await fleet.refresh(all: false) } catch let e { error = e.localizedDescription }
            busy = false
        }
    }
}

// MARK: - A key the agent asked for

struct KeyBox: View {
    @Environment(Fleet.self) private var fleet
    let ask: KeyAsk
    let agent: String
    @State private var value = ""
    @State private var busy = false
    @State private var error = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Label("Needs a key: \(ask.name)", systemImage: "key.fill").font(.subheadline.weight(.semibold))
                Spacer()
                Button("Not now") { send("DELETE", "/api/secrets/ask/\(agent.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? agent)", [:]) }.font(.footnote)
            }
            if !ask.why.isEmpty { Text(ask.why).font(.footnote).foregroundStyle(.secondary) }
            HStack {
                SecureField("Paste the key", text: $value).textFieldStyle(.roundedBorder).autocorrectionDisabled()
                Button(busy ? "Saving…" : "Save") { send("POST", "/api/secrets/\(ask.name)", ["value": value]) }
                    .buttonStyle(.borderedProminent).tint(.fleetGreen).disabled(busy || value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            Text("Saved on your Mac for the agent to use. It never appears in the chat.").font(.caption).foregroundStyle(.secondary)
            if !error.isEmpty { Text(error).font(.footnote).foregroundStyle(.red) }
        }
        .padding().background(.bar)
    }

    private func send(_ method: String, _ path: String, _ body: [String: Any]) {
        guard let client = fleet.client else { return }
        busy = true; error = ""
        Task {
            do { try await client.run(method, path, body); value = ""; await fleet.refresh(all: false) } catch let e { error = e.localizedDescription }
            busy = false
        }
    }
}

// MARK: - Git changes

struct ChangesView: View {
    @Environment(Fleet.self) private var fleet
    let name: String
    @State private var repos: [RepoChanges]?
    @State private var error = ""

    var body: some View {
        Group {
            if !error.isEmpty { ContentUnavailableView(error, systemImage: "exclamationmark.triangle")
            } else if let repos {
                if repos.isEmpty { ContentUnavailableView("Nothing changed", systemImage: "checkmark.seal", description: Text("No uncommitted files and no commits since this agent started."))
                } else {
                    List {
                        ForEach(repos, id: \.repo) { r in
                            Section {
                                ForEach(r.commits, id: \.hash) { c in
                                    HStack(alignment: .firstTextBaseline) {
                                        Text(c.hash).font(.caption.monospaced()).foregroundStyle(.secondary)
                                        Text(c.subject).font(.subheadline)
                                        Spacer(minLength: 0)
                                        if !c.pushed { Circle().fill(Color.fleetAmber).frame(width: 7, height: 7).accessibilityLabel("Not pushed") }
                                    }
                                }
                                ForEach(r.files, id: \.path) { f in
                                    HStack(alignment: .firstTextBaseline) {
                                        Text(f.status == "??" ? "new" : f.status).font(.caption.monospaced()).foregroundStyle(f.status == "D" ? .red : Color.fleetGreen).frame(width: 30, alignment: .leading)
                                        Text(f.path).font(.footnote.monospaced()).lineLimit(2)
                                    }
                                }
                            } header: {
                                HStack {
                                    Text(r.repo == "." ? "this folder" : r.repo)
                                    Text(r.branch.isEmpty ? "detached" : r.branch).font(.caption).padding(.horizontal, 6).padding(.vertical, 2).background(Color.fleetChip, in: Capsule())
                                    Spacer()
                                    if r.unpushed > 0 { Text("\(r.unpushed) not pushed").foregroundStyle(Color.fleetAmber) } else if !r.commits.isEmpty { Text("pushed").foregroundStyle(Color.fleetGreen) }
                                }.textCase(nil)
                            }
                        }
                        Section {} footer: { Text("Everything in the repos under this agent's folder, so it can include other agents' work too.") }
                    }.scrollContentBackground(.hidden)
                }
            } else { ProgressView("Checking git…") }
        }
        .task(id: name) {
            while !Task.isCancelled {
                do { repos = try await fleet.client?.get("/api/agents/\(FleetClient.enc(name))/changes"); error = "" } catch is CancellationError {} catch let e { if repos == nil { error = e.localizedDescription } }
                try? await Task.sleep(for: .seconds(10))
            }
        }
    }
}
