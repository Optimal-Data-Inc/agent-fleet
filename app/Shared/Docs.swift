import SwiftUI

struct Doc: Codable, Hashable, Identifiable {
    var id: String { path }
    let root: String; let rel: String; let path: String; let title: String; let mtime: Double; let plan: Bool
    var place: String { let parts = rel.split(separator: "/"); return parts.count > 1 ? parts.dropLast().joined(separator: "/") : (root.split(separator: "/").last.map(String.init) ?? "") }
    var changed: String { Date(timeIntervalSince1970: mtime / 1000).formatted(.relative(presentation: .named)) }
}
struct DocNote: Codable { let root: String; let rel: String; let path: String; let title: String; let mtime: Double; let plan: Bool; let text: String; let linkedFrom: [Doc] }

/// Docs: the notes in the folders picked in Settings. Plans waiting to be done, what changed lately, folders, and search.
struct DocsSection: View {
    @Environment(Fleet.self) private var fleet
    @AppStorage("docs.view") private var view = "plans"
    @State private var docs: [Doc]?
    @State private var folder = ""
    @State private var query = ""
    @State private var hits: [Doc] = []

    var body: some View {
        List {
            if let docs {
                if docs.isEmpty { Text("No notes yet. Add a folder of notes under Settings → Docs folders.").foregroundStyle(.secondary) }
                else if view == "plans" {
                    ForEach(docs.filter(\.plan)) { row($0) }
                    if !docs.contains(where: \.plan) { Text("No plans waiting. Plans are notes in a plans/pending/ folder.").foregroundStyle(.secondary) }
                } else if view == "recent" { ForEach(docs.prefix(100)) { row($0) }
                } else if view == "folders" { folders(docs)
                } else {
                    TextField("Search inside every note", text: $query).autocorrectionDisabled()
                    ForEach(hits) { row($0) }
                    if !query.isEmpty && hits.isEmpty { Text("Nothing matches.").foregroundStyle(.secondary) }
                }
            }
        }
        #if os(iOS)
        .listStyle(.insetGrouped).scrollContentBackground(.hidden).background(Color.fleetBack)
        #endif
        // above the list, not a row in it: as a row its neighbour was drawn clipped underneath
        .safeAreaInset(edge: .top, spacing: 0) {
            Picker("View", selection: $view) { Text("Plans").tag("plans"); Text("Recent").tag("recent"); Text("Folders").tag("folders"); Text("Search").tag("search") }
                .pickerStyle(.segmented).labelsHidden().padding(.horizontal).padding(.vertical, 8).background(Color.fleetBack)
        }
        .toolbar { ToolbarItem(placement: .primaryAction) { NavigationLink(value: MorePage.map) { Label("Map", systemImage: "point.3.connected.trianglepath.dotted") } } }
        .overlay { if docs == nil { ProgressView() } }
        .navigationTitle("Docs")
        .navigationDestination(for: Doc.self) { NoteView(path: $0.path) }
        .task { while !Task.isCancelled { if let d: [Doc] = try? await fleet.client?.get("/api/docs") { docs = d }; try? await Task.sleep(for: .seconds(15)) } }
        .task(id: query) {
            guard !query.trimmingCharacters(in: .whitespaces).isEmpty else { hits = []; return }
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
            if let d: [Doc] = try? await fleet.client?.get("/api/docs/search?q=\(FleetClient.enc(query))") { hits = d }
        }
    }

    private func row(_ d: Doc) -> some View {
        NavigationLink(value: d) {
            VStack(alignment: .leading, spacing: 2) {
                Text(d.title).lineLimit(2)
                Text("\(d.place) · \(d.changed)").font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
        }
    }

    /// Tap through folders that hold notes.
    @ViewBuilder private func folders(_ docs: [Doc]) -> some View {
        let roots = Array(Set(docs.map(\.root))).sorted()
        let dir = !folder.isEmpty && docs.contains(where: { $0.path.hasPrefix(folder + "/") }) ? folder : roots.count == 1 ? roots[0] : ""
        if dir.isEmpty {
            ForEach(roots, id: \.self) { r in Button { folder = r } label: { Label(r.split(separator: "/").last.map(String.init) ?? r, systemImage: "folder") } }
        } else {
            let inside = docs.filter { $0.path.hasPrefix(dir + "/") }.map { (doc: $0, rest: String($0.path.dropFirst(dir.count + 1))) }
            let subs = Array(Set(inside.filter { $0.rest.contains("/") }.map { String($0.rest.split(separator: "/")[0]) })).sorted()
            if !(roots.contains(dir) && roots.count == 1) {
                Button { folder = roots.contains(dir) ? "" : dir.split(separator: "/").dropLast().joined(separator: "/").withLeadingSlash } label: { Label("Up from \(dir.split(separator: "/").last.map(String.init) ?? "")", systemImage: "chevron.left") }
            }
            ForEach(subs, id: \.self) { s in
                Button { folder = "\(dir)/\(s)" } label: {
                    HStack { Label(s, systemImage: "folder"); Spacer(); Text("\(inside.filter { $0.rest.hasPrefix(s + "/") }.count)").foregroundStyle(.secondary) }
                }
            }
            ForEach(inside.filter { !$0.rest.contains("/") }.sorted { $0.rest < $1.rest }, id: \.doc) { row($0.doc) }
        }
    }
}

private extension String { var withLeadingSlash: String { hasPrefix("/") ? self : "/" + self } }

/// One note: read it, see what links to it, edit it by hand, or hand a plan to an agent.
struct NoteView: View {
    @Environment(Fleet.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    let path: String
    @State private var note: DocNote?
    @State private var error = ""
    @State private var draft: String?
    @State private var saving = false
    @State private var seed: NewAgentSeed?

    var body: some View {
        Group {
            if let draft { TextEditor(text: Binding(get: { draft }, set: { self.draft = $0 })).font(.callout.monospaced()).padding(8)
            } else if let note {
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        Text("\(note.rel) · changed \(Date(timeIntervalSince1970: note.mtime / 1000).formatted(.relative(presentation: .named)))").font(.caption).foregroundStyle(.secondary)
                        MarkdownText(note.text).textSelection(.enabled)
                        if !note.root.isEmpty {
                            Divider()
                            Text("Linked from" + (note.linkedFrom.isEmpty ? "" : " (\(note.linkedFrom.count))")).font(.headline)
                            ForEach(note.linkedFrom) { d in NavigationLink(value: d) { VStack(alignment: .leading) { Text(d.title); Text(d.place).font(.caption).foregroundStyle(.secondary) } } }
                            if note.linkedFrom.isEmpty { Text("No other note links here yet.").font(.footnote).foregroundStyle(.secondary) }
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading).padding()
                }
            } else if !error.isEmpty { ContentUnavailableView(error, systemImage: "doc") } else { ProgressView() }
        }
        .background(Color.fleetBack)
        .navigationTitle(note?.title ?? path.split(separator: "/").last.map(String.init) ?? "")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                if let note, draft == nil {
                    if note.plan { Button("Start agent", systemImage: "play.fill") { seed = NewAgentSeed(prompt: "Carry out the plan in `\(note.rel)`. Read the project's agent instructions first. Delete the plan file when it's finished.", cwd: note.root) } }
                    // moves it out of the waiting plans, into plans/done/
                    if note.plan { Button("Done", systemImage: "checkmark") { Task { do { try await fleet.client?.run("POST", "/api/docs/plan/done", ["path": note.path]); dismiss() } catch { fleet.toast = error.localizedDescription } } } }
                    if !note.root.isEmpty { Button("Edit") { draft = note.text } }
                } else if let draft {
                    Button("Cancel") { self.draft = nil }
                    Button(saving ? "Saving…" : "Save") { save(draft) }.disabled(saving || draft == note?.text)
                }
            }
        }
        .sheet(item: $seed) { s in NewAgentSheet(seed: s) { fleet.openAgent = $0 } }
        .task(id: path) { await load() }
    }

    private func load() async {
        do { note = try await fleet.client?.get("/api/docs/note?path=\(FleetClient.enc(path))"); error = "" } catch let e { error = e.localizedDescription }
    }
    /// Saving refuses if an agent changed the file after you opened it, so neither of you overwrites the other.
    private func save(_ text: String) {
        guard let client = fleet.client, let note else { return }
        saving = true
        Task {
            do { try await client.run("PUT", "/api/docs/file", ["path": note.path, "text": text, "mtime": note.mtime]); draft = nil; await load() } catch { fleet.toast = error.localizedDescription }
            saving = false
        }
    }
}

// MARK: - History

struct Conversation: Codable, Hashable, Identifiable {
    let tool: String; let id: String; let title: String; let prompt: String; let cwd: String; let updated: Double; let running: String?
    /// What you see of a prompt: the agent got the opening tag, you don't need it (untag in the web's areas.ts).
    var shown: String {
        let t = (title.isEmpty ? prompt : title).replacing(#/^\[from my [^\]\n]*\] ?/#, with: "").replacing(#/\n\n\(From my "[^"\n]*" list[^)\n]*\)\s*$/#, with: "")
        return t.isEmpty ? "Untitled" : t
    }
}

/// Past conversations: search them, read one, pick it back up.
struct HistorySection: View {
    @Environment(Fleet.self) private var fleet
    @State private var items: [Conversation]?
    @State private var query = ""
    var body: some View {
        List {
            ForEach(items ?? []) { c in
                NavigationLink(value: c) {
                    HStack(spacing: 10) {
                        AgentTile(tool: c.tool, status: c.running != nil ? .working : nil, size: 28)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(c.shown).lineLimit(1)
                            Text(c.running.map { "Running as \($0)" } ?? "\(c.cwd.split(separator: "/").last.map(String.init) ?? "~") · \(Date(timeIntervalSince1970: c.updated / 1000).formatted(.relative(presentation: .named)))")
                                .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                        }
                    }
                }
            }
            if items?.isEmpty == true { Text("Nothing matches.").foregroundStyle(.secondary) }
        }
        .overlay { if items == nil { ProgressView("Reading conversations…") } }
        .searchable(text: $query, prompt: "Search past conversations")
        .navigationTitle("History")
        .navigationDestination(for: Conversation.self) { ConversationView(c: $0) }
        .task(id: query) {
            try? await Task.sleep(for: .milliseconds(query.isEmpty ? 0 : 250))
            guard !Task.isCancelled else { return }
            if let h: [Conversation] = try? await fleet.client?.get("/api/history?q=\(FleetClient.enc(query))") { items = h }
        }
    }
}

struct ConversationView: View {
    @Environment(Fleet.self) private var fleet
    let c: Conversation
    @State private var pending = ""
    @State private var busy = false
    var body: some View {
        ChatView(tool: c.tool, id: c.id, pending: $pending)
            .background(Color.fleetBack)
            .navigationTitle(c.shown)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    if let running = c.running { Button("Open \(running)") { fleet.openAgent = running } } else {
                        Button(busy ? "Resuming…" : "Resume") {
                            guard let client = fleet.client else { return }
                            busy = true
                            Task {
                                do { let s: Started = try await client.post("/api/history/resume", ["tool": c.tool, "id": c.id, "cwd": c.cwd, "title": c.title]); await fleet.refresh(); fleet.openAgent = s.name }
                                catch { fleet.toast = error.localizedDescription }
                                busy = false
                            }
                        }.disabled(busy)
                    }
                }
            }
    }
}

// MARK: - Usage

struct Usage: Codable, Hashable {
    struct Window: Codable, Hashable { let label: String; let pct: Double; let resetsAt: Int?; let pace: Double?; let today: Double?; let budget: Double? }
    let tool: String; let windows: [Window]; let note: String?
}

/// How much of each subscription's limits is used. The tick on a bar is an even pace through the week; compact drops tools with no numbers.
struct UsageMeters: View {
    let usage: [Usage]
    var compact = false
    static func paceLine(_ w: Usage.Window) -> String? {
        guard let pace = w.pace, let today = w.today, let budget = w.budget else { return nil }
        let d = Int(w.pct - pace)
        return "Today \(Int(today))% of \(Int(budget))% budget · " + (d > 0 ? "\(d)% ahead of pace" : d < 0 ? "\(-d)% under pace" : "on pace")
    }
    var body: some View {
        ForEach(usage.filter { !compact || !$0.windows.isEmpty }, id: \.tool) { u in
            VStack(alignment: .leading, spacing: 6) {
                Text(["claude": "Claude", "codex": "Codex", "cursor": "Cursor", "copilot": "Copilot", "agy": "Antigravity"][u.tool] ?? u.tool).fontWeight(.semibold)
                ForEach(u.windows, id: \.label) { w in
                    HStack {
                        Text(w.label).font(.caption).frame(width: 70, alignment: .leading)
                        ProgressView(value: min(100, max(0, w.pct)), total: 100).tint(w.pct >= 85 ? .red : w.pct >= 60 ? .fleetAmber : .fleetGreen)
                            .overlay { if let pace = w.pace { GeometryReader { g in Rectangle().fill(.primary).frame(width: 2, height: 10).position(x: g.size.width * min(100, pace) / 100, y: g.size.height / 2) } } }
                        Text("\(Int(w.pct))%").font(.caption.monospacedDigit()).frame(width: 40, alignment: .trailing)
                        if let r = w.resetsAt {
                            let d = Date(timeIntervalSince1970: TimeInterval(r))
                            Text(d.timeIntervalSinceNow < 86400 ? d.formatted(date: .omitted, time: .shortened) : d.formatted(.dateTime.weekday())).font(.caption2).foregroundStyle(.secondary).frame(width: 62, alignment: .trailing)
                        }
                    }
                    if let line = Self.paceLine(w) { Text(line).font(.caption2).foregroundStyle((w.today ?? 0) > (w.budget ?? 0) ? Color.fleetAmber : .secondary) }
                }
                if u.windows.isEmpty { Text(u.note ?? "No usage numbers for this tool.").font(.caption).foregroundStyle(.secondary) }
            }
        }
    }
}

/// The Usage section, loading itself and refreshing every 30 seconds while on screen.
struct UsageSection: View {
    @Environment(Fleet.self) private var fleet
    var compact = false
    @State private var usage: [Usage] = []
    var body: some View {
        Section(usage.isEmpty ? "" : "Usage") { UsageMeters(usage: usage, compact: compact) }
            .task {
                while !Task.isCancelled {
                    if let u: [Usage] = try? await fleet.client?.get("/api/usage") { usage = u }
                    try? await Task.sleep(for: .seconds(30))
                }
            }
    }
}
