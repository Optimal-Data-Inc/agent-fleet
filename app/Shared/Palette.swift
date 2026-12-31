import SwiftUI

/// Search everything from one box (⌘K): agents, sections, notes and past conversations.
struct Palette: View {
    @Environment(Fleet.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    let go: (AppSection) -> Void
    @State private var query = ""
    @State private var ideas: [Idea] = []
    @State private var lists: [IdeaList] = []
    @State private var history: [Conversation] = []
    @FocusState private var focused: Bool

    private func m(_ s: String) -> Bool { let q = query.trimmingCharacters(in: .whitespaces).lowercased(); return q.isEmpty || s.lowercased().contains(q) }

    var body: some View {
        NavigationStack {
            List {
                let agents = fleet.agents.filter { m("\($0.name) \($0.task) \($0.tool)") }
                if !agents.isEmpty {
                    Section("Agents") {
                        ForEach(agents) { a in
                            Button { fleet.openAgent = a.name; dismiss() } label: {
                                HStack { AgentTile(tool: a.tool, status: a.status); VStack(alignment: .leading) { Text(a.name).fontWeight(.semibold); Text(a.activity).font(.caption).foregroundStyle(.secondary).lineLimit(1) } }
                            }.buttonStyle(.plain)
                        }
                    }
                }
                let sections = AppSection.allCases.filter { m($0.title) }
                if !sections.isEmpty { Section("Go to") { ForEach(sections) { s in Button { go(s); dismiss() } label: { Label(s.title, systemImage: s.icon) } } } }
                if !query.trimmingCharacters(in: .whitespaces).isEmpty {
                    let notes = ideas.filter { m($0.text) }.prefix(8)
                    if !notes.isEmpty {
                        Section("Notes") { ForEach(Array(notes)) { i in NavigationLink(value: i.id) { VStack(alignment: .leading) { Text(i.text).lineLimit(2); Text(i.isDone ? "\(i.list) · done" : i.list).font(.caption).foregroundStyle(.secondary) } } } }
                    }
                }
                if !history.isEmpty {
                    Section("Past conversations") {
                        ForEach(history) { c in
                            if let name = c.running { Button { fleet.openAgent = name; dismiss() } label: { Text(c.shown).lineLimit(2) }.buttonStyle(.plain) }
                            else { NavigationLink(value: c) { VStack(alignment: .leading) { Text(c.shown).lineLimit(2); Text(c.cwd.split(separator: "/").last.map(String.init) ?? "").font(.caption).foregroundStyle(.secondary) } } }
                        }
                    }
                }
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                TextField("Agents, notes, past conversations…", text: $query).textFieldStyle(.roundedBorder).autocorrectionDisabled().focused($focused)
                    .padding(.horizontal).padding(.vertical, 8).background(.bar)
                    .onSubmit { if let a = fleet.agents.first(where: { m("\($0.name) \($0.task) \($0.tool)") }) { fleet.openAgent = a.name; dismiss() } }
            }
            .navigationTitle("Search")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .navigationDestination(for: Int.self) { IdeaDetail(id: $0, lists: lists) }
            .navigationDestination(for: Conversation.self) { ConversationView(c: $0) }
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
            .task {
                focused = true
                ideas = (try? await fleet.client?.get("/api/ideas")) ?? []
                lists = (try? await fleet.client?.get("/api/lists")) ?? []
            }
            .task(id: query) {
                try? await Task.sleep(for: .milliseconds(150)); if Task.isCancelled { return }
                if let h: [Conversation] = try? await fleet.client?.get("/api/history?q=\(FleetClient.enc(query))") { history = Array(h.prefix(8)) }
            }
        }
        #if os(macOS)
        .frame(minWidth: 560, minHeight: 520)
        #endif
    }
}
