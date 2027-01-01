import SwiftUI
import AVKit

/// Team: the assistants that work on a schedule, plus the posts you've shared to Fleet.
struct TeamSection: View {
    @Environment(Fleet.self) private var fleet
    @State private var roles: [Role]?
    @State private var shares: [Share] = []
    @State private var selection: Pick?
    @State private var creating = false

    enum Pick: Hashable { case role(String), share(Int) }

    var body: some View {
        ListDetail {
            List(selection: $selection) {
                Section {
                    ForEach(roles ?? []) { r in
                        VStack(alignment: .leading, spacing: 2) {
                            HStack {
                                Text(r.title).font(.body.weight(.semibold))
                                Spacer()
                                if r.questions + r.cards > 0 { Text("\(r.questions + r.cards)").font(.caption.bold()).foregroundStyle(.white).padding(.horizontal, 7).padding(.vertical, 2).background(Color.fleetAmber, in: Capsule()) }
                                Text(r.running ? "Working…" : r.scheduleText).font(.caption).foregroundStyle(.secondary)
                            }
                            Text(r.last?.status == "error" ? "Last run failed: \(r.last?.error ?? "")" : (r.last?.brief).flatMap { $0.isEmpty ? nil : $0 } ?? "Not run yet")
                                .font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
                        }.tag(Pick.role(r.name))
                    }
                    if roles?.isEmpty == true { Text("No roles yet. A role is an assistant that works on a schedule and reports back here.").foregroundStyle(.secondary) }
                }
                if !shares.isEmpty {
                    Section("Shared") {
                        ForEach(shares) { s in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(s.title.isEmpty ? String(s.url.replacing(#/^https?:\/\/(www\.)?/#, with: "").prefix(50)) : s.title).lineLimit(1).strikethrough(s.done == 1)
                                Text(s.state).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                            }.tag(Pick.share(s.id))
                        }
                    }
                }
            }
            #if os(iOS)
            .listStyle(.insetGrouped).scrollContentBackground(.hidden).background(Color.fleetBack)
            #endif
            .overlay { if roles == nil { ProgressView() } }
            .navigationTitle("Team")
            .toolbar { ToolbarItem(placement: .primaryAction) { Button("New role", systemImage: "plus") { creating = true } } }
            .sheet(isPresented: $creating) { NavigationStack { RoleSettings(role: nil) { selection = .role($0) } } }
        } detail: {
            NavigationStack {
                switch selection {
                case .role(let name): RoleView(name: name) { selection = nil }.id(name)
                case .share(let id): ShareView(id: id).id(id)
                case nil: ContentUnavailableView("Pick a role", systemImage: "person.2")
                }
            }
        }
        // a notification about a role or a shared post
        .onChange(of: fleet.route, initial: true) {
            guard let r = fleet.route, r.hasPrefix("team/") else { return }
            fleet.route = nil
            selection = r.hasPrefix("team/shared/") ? Int(r.dropFirst(12)).map { .share($0) } : .role(String(r.dropFirst(5)))
        }
        .task {
            while !Task.isCancelled {
                if let r: [Role] = try? await fleet.client?.get("/api/roles") { roles = r }
                if let s: [Share] = try? await fleet.client?.get("/api/shares") { shares = s }
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }
}

/// A titled block with an optional hint, like a desk's sections on the web.
private struct Sec<Content: View>: View {
    let title: String
    var hint: String?
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.headline)
            if let hint { Text(hint).font(.footnote).foregroundStyle(.secondary) }
            content
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct Card<Content: View>: View {
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 8) { content }.padding(12).frame(maxWidth: .infinity, alignment: .leading).background(Color.fleetCard, in: RoundedRectangle(cornerRadius: 14))
    }
}

/// A one-line field with its button: answer a question, tell a role something.
private struct SendBox: View {
    let placeholder: String
    let button: String
    var initial = ""
    let onSend: (String) -> Void
    @State private var text = ""
    var body: some View {
        HStack(alignment: .bottom) {
            TextField(placeholder, text: $text, axis: .vertical).lineLimit(1...5).textFieldStyle(.roundedBorder)
            Button(button) { let t = text.trimmingCharacters(in: .whitespacesAndNewlines); if !t.isEmpty { onSend(t); text = "" } }
                .buttonStyle(.borderedProminent).tint(.fleetGreen).disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }.onAppear { text = initial }
    }
}

struct RoleView: View {
    @Environment(Fleet.self) private var fleet
    let name: String
    let onDeleted: () -> Void
    @State private var page: RolePage?
    @State private var error = ""
    @State private var settings = false
    @State private var showRuns = false
    @State private var showClosed = false
    @State private var files: [RoleFile] = []
    @State private var openFile: RoleFile?

    struct RoleFile: Codable, Hashable, Identifiable { var id: String { path }; let path: String; let mtime: Int }

    private var path: String { "/api/roles/\(FleetClient.enc(name))" }
    private func act(_ work: @escaping (FleetClient) async throws -> Void) {
        guard let client = fleet.client else { return }
        Task { do { try await work(client); await load() } catch { fleet.toast = error.localizedDescription } }
    }
    private func load() async {
        do { if let p: RolePage = try await fleet.client?.get(path) { page = p; error = "" } } catch is CancellationError {} catch let e { if page == nil { error = e.localizedDescription } }
    }
    private func item(_ i: RoleItem, _ body: [String: Any]) { act { try await $0.run("PATCH", "/api/role-items/\(i.id)", body) } }
    private func card(_ i: RoleItem, _ body: [String: Any]) { act { try await $0.run("POST", "/api/role-items/\(i.id)/act", body) } }

    var body: some View {
        Group {
            if let page { content(page) } else if !error.isEmpty { ContentUnavailableView(error, systemImage: "exclamationmark.triangle") } else { ProgressView() }
        }
        .navigationTitle(page?.role.title ?? "")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            if let r = page?.role {
                ToolbarItemGroup(placement: .primaryAction) {
                    Button("Settings", systemImage: "gearshape") { settings = true }
                    Button(r.running ? "Working…" : "Run now", systemImage: "play.fill") { act { try await $0.run("POST", "\(path)/run") } }.disabled(r.running)
                }
            }
        }
        .sheet(isPresented: $settings) { if let r = page?.role { NavigationStack { RoleSettings(role: r, onDeleted: onDeleted) { _ in Task { await load() } } } } }
        .sheet(item: $openFile) { f in FileViewer(ref: FileRef(cwd: page?.role.cwd ?? "", path: f.path)) }
        .task(id: name) { while !Task.isCancelled { await load(); try? await Task.sleep(for: .seconds(3)) } }
    }

    @ViewBuilder private func content(_ p: RolePage) -> some View {
        let r = p.role, last = p.runs.first { $0.status != "running" }
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(r.scheduleText + (r.enabled == 1 && r.nextRun != nil ? " · next \(when(r.nextRun!))" : "")).font(.caption).foregroundStyle(.secondary)
                    Text(r.running ? "\(r.title) is working on it…" : last.map { when($0.finishedAt ?? $0.startedAt) } ?? "Not run yet").font(.caption).foregroundStyle(.secondary)
                    MarkdownText(last.map { $0.status == "error" ? "Didn't finish: \($0.error)" : $0.brief } ?? "Press Run now to see what \(r.title) does.")
                }
                .padding(14).frame(maxWidth: .infinity, alignment: .leading)
                .background((last?.status == "error" ? Color.red.opacity(0.12) : Color.fleetGreen.opacity(0.12)), in: RoundedRectangle(cornerRadius: 16))

                if r.kind == "chief" { chief(p) } else if r.kind == "clerk" { clerk(p) } else { questions(p) }
                tasks(p)
                Sec(title: "Tell \(r.title) something", hint: "A correction, a fact it needs, or something to look into. It reads this on its next run.") {
                    SendBox(placeholder: "e.g. Ignore the Someday list", button: "Send") { text in act { try await $0.run("POST", "\(path)/messages", ["text": text]) } }
                }
                history(p)
            }.padding()
        }
        .background(Color.fleetBack)
        .scrollDismissesKeyboard(.interactively)
    }

    // MARK: pieces every desk has

    @ViewBuilder private func questions(_ p: RolePage, title: String = "Questions for you", hint: String? = nil) -> some View {
        let qs = p.items.filter { $0.kind == "question" && $0.status == "open" }
        if !qs.isEmpty || p.role.kind == "custom" {
            Sec(title: title + (qs.isEmpty ? "" : " · \(qs.count)"), hint: qs.isEmpty ? nil : hint ?? "\(p.role.title) reads your answers on its next run.") {
                ForEach(qs) { q in
                    Card {
                        Text(q.text).fontWeight(.semibold)
                        if !q.detail.isEmpty { Text(q.detail).font(.footnote).foregroundStyle(.secondary) }
                        SendBox(placeholder: "Your answer", button: "Answer") { item(q, ["answer": $0]) }
                        Button("Skip") { item(q, ["status": "dismissed"]) }.font(.footnote)
                    }
                }
                if qs.isEmpty { Text("Nothing to answer.").font(.footnote).foregroundStyle(.secondary) }
            }
        }
    }

    @ViewBuilder private func tasks(_ p: RolePage) -> some View {
        let ts = p.items.filter { $0.kind == "task" && $0.status == "open" }
        if !ts.isEmpty || p.role.kind == "custom" {
            Sec(title: "For you to do" + (ts.isEmpty ? "" : " · \(ts.count)")) {
                ForEach(ts) { t in
                    HStack(alignment: .top) {
                        Button { item(t, ["status": "done"]) } label: { Image(systemName: "circle").font(.title3).foregroundStyle(.secondary) }.buttonStyle(.plain).accessibilityLabel("Done")
                        VStack(alignment: .leading) { Text(t.text); if !t.detail.isEmpty { Text(t.detail).font(.footnote).foregroundStyle(.secondary) } }
                        Spacer()
                        Button("Not needed", systemImage: "xmark") { item(t, ["status": "dismissed"]) }.labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(.secondary)
                    }
                }
                if ts.isEmpty { Text("Nothing waiting on you.").font(.footnote).foregroundStyle(.secondary) }
            }
        }
    }

    @ViewBuilder private func history(_ p: RolePage) -> some View {
        let closed = p.items.filter { ($0.status != "open" && $0.status != "expired") || $0.kind == "message" }
        Sec(title: "History") {
            DisclosureGroup("Runs · \(p.runs.count)", isExpanded: $showRuns) {
                ForEach(p.runs) { run in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(when(run.startedAt) + (run.status == "running" ? " · working…" : run.cost > 0 ? String(format: " · $%.2f", run.cost) : "")).font(.caption).foregroundStyle(.secondary)
                        Text(run.status == "error" ? "Didn't finish: \(run.error)" : run.brief).font(.footnote)
                    }.frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 3)
                }
            }
            if !closed.isEmpty {
                DisclosureGroup("What you've answered, done and sent · \(closed.count)", isExpanded: $showClosed) {
                    ForEach(closed) { i in
                        VStack(alignment: .leading, spacing: 2) {
                            Text((i.kind == "message" ? "You said" : i.status == "answered" ? "You answered" : i.status == "done" ? (i.kind == "proposal" ? "Accepted" : "Done") : i.kind == "proposal" ? "Rejected" : "Not needed") + (i.seen == 1 ? "" : " · not read yet"))
                                .font(.caption).foregroundStyle(.secondary)
                            Text(i.text).font(.footnote)
                            if !i.answer.isEmpty { Text(i.answer).font(.footnote.bold()) }
                            if i.kind == "proposal" { Button("Undo") { card(i, ["action": "undo"]) }.font(.footnote) }
                            else if i.kind != "message" { Button("Reopen") { item(i, ["status": "open", "answer": ""]) }.font(.footnote) }
                        }.frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 3)
                    }
                }
            }
        }.font(.subheadline)
    }

    private func note(_ p: RolePage, _ id: Int?) -> some View {
        Group {
            if let id, let n = p.notes[String(id)] {
                VStack(alignment: .leading, spacing: 2) {
                    Text(n.text).strikethrough(n.done == 1)
                    Label { Text(n.list) } icon: { Circle().fill(Color(light: Areas.color(n.area) ?? 0x9a9ca3, dark: Areas.color(n.area) ?? 0x9a9ca3)).frame(width: 7, height: 7) }.font(.caption).foregroundStyle(.secondary)
                }
            } else { Text("That note is gone").foregroundStyle(.secondary) }
        }
    }

    // MARK: chief of staff

    @ViewBuilder private func chief(_ p: RolePage) -> some View {
        let cards = p.items.filter { $0.kind == "proposal" && $0.status == "open" }
        let today = cards.filter { $0.proposal.type == "today" }, hand = cards.filter { $0.proposal.type == "handoff" }, tidy = cards.filter { ["merge", "close"].contains($0.proposal.type) }
        let dayAgo = Int(Date.now.timeIntervalSince1970) - 86400
        let handled = p.items.filter { $0.kind == "proposal" && ($0.status == "done" || $0.status == "dismissed") && ($0.closedAt ?? 0) > dayAgo }
        Sec(title: "Today", hint: today.isEmpty ? nil : "The chief's picks for today. Done checks the note off.") {
            ForEach(today) { c in
                Card {
                    note(p, c.proposal.ids.first)
                    Text(c.detail).font(.footnote).foregroundStyle(.secondary)
                    HStack { Spacer(); Button("Not today") { card(c, ["action": "reject"]) }; Button("Done") { card(c, ["action": "accept"]) }.buttonStyle(.borderedProminent).tint(.fleetGreen) }
                }
            }
            if today.isEmpty { Text("No picks right now. The chief chooses again on its next run.").font(.footnote).foregroundStyle(.secondary) }
        }
        if !hand.isEmpty {
            Sec(title: "Hand to an agent", hint: "Work an agent can finish without you. Check the prompt, then start it.") {
                ForEach(hand) { c in HandoffCard(card: c, note: AnyView(note(p, c.proposal.ids.first)), reject: { card(c, ["action": "reject"]) }, started: { name in card(c, ["action": "started", "agent": name]); fleet.openAgent = name }) }
            }
        }
        Sec(title: "Tidy up", hint: tidy.isEmpty ? nil : "Notes that say the same thing, or look finished. Undo puts them back exactly.") {
            ForEach(tidy) { c in
                if c.proposal.type == "merge" {
                    MergeCard(card: c, page: p, noteView: { AnyView(note(p, $0)) }, reject: { card(c, ["action": "reject"]) }, merge: { keep, text in card(c, ["action": "accept", "keep": keep, "text": text]) })
                } else {
                    Card {
                        Text("LOOKS FINISHED").font(.caption2.bold()).foregroundStyle(.secondary)
                        note(p, c.proposal.ids.first)
                        Text(c.detail).font(.footnote).foregroundStyle(.secondary)
                        HStack { Spacer(); Button("Keep it") { card(c, ["action": "reject"]) }; Button("Check it off") { card(c, ["action": "accept"]) }.buttonStyle(.borderedProminent).tint(.fleetGreen) }
                    }
                }
            }
            if tidy.isEmpty { Text("Your lists look tidy.").font(.footnote).foregroundStyle(.secondary) }
        }
        if !handled.isEmpty {
            Sec(title: "Handled today") {
                ForEach(handled) { c in
                    HStack {
                        Text("\(c.status == "done" ? "✓" : "–") \(c.text)" + (c.proposal.agent.map { " · \($0)" } ?? "")).font(.footnote)
                        Spacer()
                        if let agent = c.proposal.agent { Button("Open agent") { fleet.openAgent = agent }.font(.footnote) } else { Button("Undo") { card(c, ["action": "undo"]) }.font(.footnote) }
                    }
                }
            }
        }
        questions(p)
    }

    // MARK: clerk

    @ViewBuilder private func clerk(_ p: RolePage) -> some View {
        let b = (try? FleetClient.decoder.decode(ClerkBoard.self, from: Data(p.role.board.utf8))) ?? ClerkBoard()
        let board: (String, Int, [String: Any]) -> Void = { section, index, body in act { try await $0.run("POST", "\(path)/board", ["section": section, "index": index].merging(body) { a, _ in a }) } }
        questions(p, title: "The clerk needs to know", hint: "Facts only you have. Each answer fixes a date on the calendar below.")
        let deadlines = Array((b.deadlines ?? []).enumerated()).sorted { Self.order($0.element) < Self.order($1.element) }
        Sec(title: "Deadlines", hint: deadlines.isEmpty ? "The clerk builds this calendar on its first run." : nil) {
            ForEach(deadlines, id: \.offset) { i, d in
                let n = Self.daysTo(d.due), done = d.status == "done"
                Card {
                    HStack(alignment: .top, spacing: 12) {
                        VStack {
                            Text(done ? "✓" : n == nil ? "?" : n! < 0 ? "late" : "\(n!)").font(.title3.bold().monospacedDigit())
                            Text(done ? "done" : n == nil ? "needs a date" : n! < 0 ? "\(-n!) days" : n == 1 ? "day" : "days").font(.caption2)
                        }
                        .frame(width: 58).foregroundStyle(done ? Color.fleetGreen : n.map { $0 <= 30 } == true ? Color.fleetAmber : .primary)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(d.title).fontWeight(.semibold)
                            Text([d.form, d.due.flatMap(Self.dueText)].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary)
                            if let s = d.source, let url = URL(string: s) { Link("Source", destination: url).font(.caption) }
                            if let note = d.note, !note.isEmpty { Text(note).font(.footnote).foregroundStyle(.secondary) }
                            Button(done ? "Not done" : "Mark done") { board("deadlines", i, ["status": done ? "upcoming" : "done"]) }.font(.footnote)
                        }
                    }
                }
            }
        }
        if let flights = b.inflight, !flights.isEmpty {
            Sec(title: "In progress") {
                ForEach(flights, id: \.self) { f in
                    Card {
                        Text(f.title).fontWeight(.semibold)
                        if let next = f.nextStep { Text("Next: \(next)").font(.subheadline) }
                        if let w = f.waitingOn, !w.isEmpty { Text("Waiting on \(w)").font(.caption).foregroundStyle(Color.fleetAmber) }
                    }
                }
            }
        }
        Sec(title: "Drafts and files", hint: files.isEmpty ? "Nothing written yet." : "Drafts are for you to review, never signed or filed by the clerk.") {
            ForEach(files) { f in
                Button { openFile = f } label: {
                    HStack { Text(f.path.split(separator: "/").last.map(String.init) ?? f.path).fontWeight(.medium); Spacer(); Text("updated \(when(f.mtime))").font(.caption).foregroundStyle(.secondary) }
                }.buttonStyle(.plain).padding(.vertical, 3)
            }
        }
        .task(id: name) { files = (try? await fleet.client?.get("\(path)/files")) ?? [] }
        if let cpa = b.cpa, !cpa.isEmpty {
            Sec(title: "For your CPA or lawyer", hint: "Questions the clerk won't answer itself. Record what they tell you and the clerk files it.") {
                ShareLink("Copy for email", item: cpa.enumerated().map { "\($0 + 1). \($1.question)" + (($1.why ?? "").isEmpty ? "" : "\n   (\($1.why!))") }.joined(separator: "\n\n")).font(.footnote)
                ForEach(Array(cpa.enumerated()), id: \.offset) { i, q in
                    Card {
                        Text(q.question).fontWeight(.semibold)
                        if let why = q.why, !why.isEmpty { Text(why).font(.footnote).foregroundStyle(.secondary) }
                        if let a = q.answer, !a.isEmpty { Text("Their answer: \(a)").font(.subheadline) } else { SendBox(placeholder: "What they said", button: "Save answer") { board("cpa", i, ["answer": $0]) } }
                    }
                }
            }
        }
        if let facts = b.facts, !facts.isEmpty {
            Sec(title: "What the clerk knows", hint: "From your answers. Fix one if it's wrong.") {
                ForEach(Array(facts.enumerated()), id: \.offset) { i, f in FactRow(fact: f) { board("facts", i, ["value": $0]) } }
            }
        }
    }

    private static let day: DateFormatter = { let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd"; f.locale = Locale(identifier: "en_US_POSIX"); return f }()
    /// Days from now to noon on a yyyy-MM-dd date; nil when there isn't one.
    static func daysTo(_ due: String?) -> Int? {
        guard let due, let d = day.date(from: due) else { return nil }
        return Int((d.addingTimeInterval(12 * 3600).timeIntervalSinceNow / 86400).rounded())
    }
    static func dueText(_ due: String) -> String? { day.date(from: due)?.formatted(date: .abbreviated, time: .omitted) }
    static func order(_ d: ClerkBoard.Deadline) -> Int { (d.status == "done" ? 3 : (d.due ?? "").isEmpty ? 1 : 0) * 1_000_000 + (daysTo(d.due) ?? 0) }
}

private struct FactRow: View {
    let fact: ClerkBoard.Fact
    let onFix: (String) -> Void
    @State private var value: String?
    var body: some View {
        HStack {
            Text(fact.fact).font(.footnote).foregroundStyle(.secondary)
            Spacer()
            if let v = value {
                TextField("Value", text: Binding(get: { v }, set: { value = $0 })).textFieldStyle(.roundedBorder).frame(maxWidth: 180)
                Button("Save") { let t = v.trimmingCharacters(in: .whitespaces); if !t.isEmpty && t != fact.value { onFix(t) }; value = nil }
            } else {
                Text(fact.value).fontWeight(.semibold)
                Button("Fix") { value = fact.value }.font(.footnote)
            }
        }
    }
}

private struct MergeCard: View {
    let card: RoleItem
    let page: RolePage
    let noteView: (Int) -> AnyView
    let reject: () -> Void
    let merge: (Int, String) -> Void
    @State private var keep = 0
    @State private var text = ""
    var body: some View {
        let p = card.proposal
        Card {
            Text("SAME THING, \(p.ids.count) NOTES").font(.caption2.bold()).foregroundStyle(.secondary)
            ForEach(p.ids, id: \.self) { id in
                Button { keep = id } label: {
                    HStack(alignment: .top) {
                        Image(systemName: keep == id ? "largecircle.fill.circle" : "circle").foregroundStyle(keep == id ? Color.fleetGreen : .secondary)
                        noteView(id)
                        Spacer()
                        if keep == id { Text("keep").font(.caption).foregroundStyle(Color.fleetGreen) }
                    }
                }.buttonStyle(.plain)
            }
            Text(card.detail).font(.footnote).foregroundStyle(.secondary)
            TextField("Merged note", text: $text, axis: .vertical).lineLimit(2...5).textFieldStyle(.roundedBorder)
            HStack { Spacer(); Button("Keep separate", action: reject); Button("Merge") { merge(keep, text) }.buttonStyle(.borderedProminent).tint(.fleetGreen) }
        }
        .onAppear { keep = p.keep ?? p.ids.first ?? 0; text = p.text ?? page.notes[String(keep)]?.text ?? "" }
    }
}

private struct HandoffCard: View {
    @Environment(Fleet.self) private var fleet
    let card: RoleItem
    let note: AnyView
    let reject: () -> Void
    let started: (String) -> Void
    @State private var prompt = ""
    @State private var edit = false
    @State private var busy = false
    var body: some View {
        Card {
            note
            Text(card.detail).font(.footnote).foregroundStyle(.secondary)
            if edit { TextField("Prompt", text: $prompt, axis: .vertical).lineLimit(4...14).textFieldStyle(.roundedBorder) } else {
                Button { edit = true } label: { Text(prompt).font(.footnote.monospaced()).lineLimit(4).multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading).padding(8).background(Color.fleetChip, in: RoundedRectangle(cornerRadius: 8)) }.buttonStyle(.plain)
            }
            HStack {
                Spacer()
                Button("Not now", action: reject)
                Button(busy ? "Starting…" : "Start agent") {
                    guard let client = fleet.client, let id = card.proposal.ids.first else { return }
                    busy = true
                    Task {
                        do { let s: Started = try await client.post("/api/ideas/\(id)/start", ["prompt": prompt]); started(s.name) } catch { fleet.toast = error.localizedDescription }
                        busy = false
                    }
                }.buttonStyle(.borderedProminent).tint(.fleetGreen).disabled(busy || prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }.onAppear { prompt = card.proposal.prompt ?? "" }
    }
}

/// One shared post: the video at the top, then a conversation with the agent that watched it.
struct ShareView: View {
    @Environment(Fleet.self) private var fleet
    let id: Int
    @State private var page: SharePage?
    @State private var player: AVPlayer?
    @State private var seed: NewAgentSeed?

    private func act(_ work: @escaping (FleetClient) async throws -> Void) {
        guard let client = fleet.client else { return }
        Task { do { try await work(client); await load() } catch { fleet.toast = error.localizedDescription } }
    }
    private func load() async { if let p: SharePage = try? await fleet.client?.get("/api/shares/\(id)") { page = p } }

    var body: some View {
        Group {
            if let page {
                let s = page.share, busy = s.status == "watching" || s.status == "thinking"
                ScrollView {
                    VStack(alignment: .leading, spacing: 10) {
                        if s.video == true, let player { VideoPlayer(player: player).aspectRatio(9 / 16, contentMode: .fit).frame(maxHeight: 420).clipShape(RoundedRectangle(cornerRadius: 14)).frame(maxWidth: .infinity) }
                        else if !busy { Text("No video to show here; Original has it.").font(.footnote).foregroundStyle(.secondary) }
                        ForEach(page.messages) { m in Bubble(m: Message(role: m.who == "you" ? "user" : "assistant", text: m.text)) }
                        if busy { Label(s.status == "watching" ? "Watching it…" : "Thinking…", systemImage: "ellipsis").font(.footnote).foregroundStyle(.secondary) }
                        if s.status == "error" {
                            Text("Didn't finish: \(s.error)").font(.subheadline)
                            Button("Watch again") { act { try await $0.run("POST", "/api/shares/\(id)/watch") } }
                        }
                        if !busy && s.status != "error" {
                            SendBox(placeholder: "Ask about it, or tell it what to do with it", button: "Send") { text in act { try await $0.run("POST", "/api/shares/\(id)/messages", ["text": text]) } }
                        }
                    }.padding()
                }
                .background(Color.fleetBack)
                .defaultScrollAnchor(.top)
                .navigationTitle(s.title.isEmpty ? "Shared" : s.title)
                .toolbar {
                    ToolbarItemGroup(placement: .primaryAction) {
                        if let url = URL(string: s.url) { Link(destination: url) { Label("Original", systemImage: "safari") } }
                        Menu("More", systemImage: "ellipsis.circle") {
                            Button("Save note") { act { try await $0.run("POST", "/api/shares/\(id)/note") } }.disabled(busy || s.status == "error")
                            Button("Start agent") {
                                Task { struct Brief: Decodable { let prompt: String }; if let b: Brief = try? await fleet.client?.get("/api/shares/\(id)/brief") { seed = NewAgentSeed(prompt: b.prompt) } }
                            }.disabled(busy)
                        }
                    }
                }
            } else { ProgressView() }
        }
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .sheet(item: $seed) { s in NewAgentSheet(seed: s) { fleet.openAgent = $0 } }
        .task(id: id) {
            await load()
            // the video needs the same key as every other request
            if page?.share.video == true, let client = fleet.client, let url = URL(string: "/api/shares/\(id)/video", relativeTo: client.conn.base) {
                player = AVPlayer(playerItem: AVPlayerItem(asset: AVURLAsset(url: url, options: ["AVURLAssetHTTPHeaderFieldsKey": ["x-fleet-key": client.conn.key]])))
            }
            while !Task.isCancelled { try? await Task.sleep(for: .seconds(2.5)); await load() }
        }
    }
}

/// A role's settings: what it's for, when it runs, what it may see and use.
struct RoleSettings: View {
    @Environment(Fleet.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    let existing: Role?
    var onDeleted: () -> Void = {}
    let onSaved: (String) -> Void
    @State private var r: Role
    @State private var sure = false

    init(role: Role?, onDeleted: @escaping () -> Void = {}, onSaved: @escaping (String) -> Void) {
        existing = role; self.onDeleted = onDeleted; self.onSaved = onSaved
        _r = State(initialValue: role ?? .blank)
    }

    private var slug: String { existing?.name ?? String(r.title.lowercased().replacing(#/[^a-z0-9]+/#, with: "-").trimmingCharacters(in: .init(charactersIn: "-")).prefix(40)) }
    private var kind: String { r.schedule.split(separator: ":").first.map(String.init) ?? "" }
    private var arg: Int { r.schedule.split(separator: ":").dropFirst().first.flatMap { Int($0) } ?? 1 }
    private func csv(_ keyPath: WritableKeyPath<Role, String>, _ x: String) -> Binding<Bool> {
        Binding(get: { r[keyPath: keyPath].split(separator: ",").contains(Substring(x)) },
                set: { on in r[keyPath: keyPath] = (r[keyPath: keyPath].split(separator: ",").map(String.init).filter { $0 != x } + (on ? [x] : [])).joined(separator: ",") })
    }

    var body: some View {
        Form {
            Section("Role") {
                FormField("Name (e.g. Chief of staff)", text: $r.title)
                Picker("Desk", selection: $r.kind) { Text("Chief of staff desk").tag("chief"); Text("Company clerk desk").tag("clerk"); Text("General").tag("custom") }
                FormField("Instructions: what this role is for, what to look at each run, and what it should never do.", text: $r.prompt, axis: .vertical).lineLimit(6...20)
            }
            Section {
                Picker("Repeat", selection: Binding(get: { kind }, set: { k in r.schedule = k == "daily" || k.isEmpty ? k : "\(k):\(k == "hours" ? 4 : k == "every" ? 2 : 1)" })) {
                    Text("Only when I run it").tag(""); Text("Every day").tag("daily"); Text("Every week").tag("weekly"); Text("Every month").tag("monthly"); Text("Every few days").tag("every"); Text("Every few hours").tag("hours")
                }
                if kind == "weekly" { Picker("On", selection: Binding(get: { arg }, set: { r.schedule = "weekly:\($0)" })) { ForEach(0..<7, id: \.self) { Text(Calendar.current.weekdaySymbols[$0]).tag($0) } } }
                if ["monthly", "every", "hours"].contains(kind) {
                    Stepper("\(kind == "monthly" ? "Day of month" : kind == "hours" ? "Hours" : "Days"): \(arg)", value: Binding(get: { arg }, set: { r.schedule = "\(kind):\($0)" }), in: 1...(kind == "monthly" ? 31 : kind == "hours" ? 24 : 365))
                }
                if !kind.isEmpty && kind != "hours" { FormField("At (HH:MM)", text: $r.at) }
                Toggle("Runs on this schedule", isOn: Binding(get: { r.enabled == 1 }, set: { r.enabled = $0 ? 1 : 0 }))
            } header: { Text("When it runs") } footer: { Text("Fleet on your Mac runs it. A run missed while the Mac was asleep happens when it wakes.") }
            Section {
                Picker("Model", selection: $r.model) { Text("Haiku").tag("haiku"); Text("Sonnet").tag("sonnet"); Text("Opus").tag("opus") }.pickerStyle(.segmented)
                Stepper(String(format: "Cap per run: $%.1f", r.budget), value: $r.budget, in: 0.1...20, step: 0.1)
            } header: { Text("Model and cost") } footer: { Text("Runs on your Claude subscription. The cap stops a run that goes past it.") }
            Section("What it can see") {
                Toggle("Your open ideas and checklists", isOn: csv(\.see, "ideas"))
                Toggle("The agents running now", isOn: csv(\.see, "agents"))
                if r.see.contains("ideas") {
                    DisclosureGroup("Only these areas (none picked: everything)") { ForEach(Areas.all, id: \.name) { Toggle($0.name, isOn: csv(\.areas, $0.name)) } }
                }
            }
            Section {
                Toggle("Read files in its working folder", isOn: csv(\.tools, "read"))
                Toggle("Search and read the web", isOn: csv(\.tools, "web"))
                Toggle("Write files, only in one folder", isOn: csv(\.tools, "write"))
                if r.tools.contains("read") || r.tools.contains("write") { FormField("Working folder", text: $r.cwd).autocorrectionDisabled() }
                if r.tools.contains("write") {
                    FormField("Folder it may write, inside the working folder", text: $r.writeDir).autocorrectionDisabled()
                    Toggle("Commit that folder to git after each run", isOn: Binding(get: { r.gitCommit == 1 }, set: { r.gitCommit = $0 ? 1 : 0 }))
                }
            } header: { Text("What it can use") } footer: { Text("With none of these it only reads what Fleet hands it.") }
            if existing != nil {
                Section("What it remembers") { FormField("Its own notes, rewritten each run", text: $r.memory, axis: .vertical).lineLimit(3...12) }
                Section {
                    Button(sure ? "Tap again to delete this role and its history" : "Delete role", role: .destructive) {
                        if sure { fleet.act { try await $0.run("DELETE", "/api/roles/\(FleetClient.enc(slug))") }; dismiss(); onDeleted() } else { sure = true }
                    }
                }
            }
        }
        .formStyle(.grouped)
        .navigationTitle(existing.map { "\($0.title) settings" } ?? "New role")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            ToolbarItem(placement: .confirmationAction) {
                Button(existing == nil ? "Create" : "Save") {
                    let body: [String: Any] = ["title": r.title, "kind": r.kind, "prompt": r.prompt, "schedule": r.schedule, "at": r.at, "model": r.model, "budget": r.budget, "see": r.see, "areas": r.areas,
                                               "tools": r.tools, "cwd": r.cwd, "write_dir": r.writeDir, "git_commit": r.gitCommit == 1, "memory": r.memory, "enabled": r.enabled == 1]
                    let name = slug
                    fleet.act { try await $0.run("PUT", "/api/roles/\(FleetClient.enc(name))", body); onSaved(name) }
                    dismiss()
                }.disabled(slug.isEmpty)
            }
        }
        #if os(macOS)
        .frame(minWidth: 520, minHeight: 600)
        #endif
    }
}
