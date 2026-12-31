import SwiftUI

/// More → Reports: what came in about your product (the lists of kind "reports"), such as what testers found. One list opens straight away.
struct Reports: View {
    @Environment(Fleet.self) private var fleet
    @State private var lists: [IdeaList]?
    var body: some View {
        Group {
            if let lists, lists.count == 1 { ReportItems(list: lists[0].name) } else {
                List(lists ?? []) { l in
                    NavigationLink(value: l.name) { HStack { Text(l.name); Spacer(); Text("\(l.open)").foregroundStyle(.secondary).monospacedDigit() } }
                        .contextMenu { Button("Back to an ideas list") { Task { try? await fleet.client?.run("PATCH", "/api/lists/\(l.id)", ["kind": "ideas"]); await load() } } }
                }
                .overlay { if lists == nil { ProgressView() } else if lists?.isEmpty == true { Text("No reports lists. Hold a list in Ideas to make it one.").foregroundStyle(.secondary).padding() } }
                .navigationTitle("Reports")
                .navigationDestination(for: String.self) { ReportItems(list: $0) }
            }
        }.task { await load() }
    }
    private func load() async {
        let all: [IdeaList]? = try? await fleet.client?.get("/api/lists", offline: true)
        lists = all?.filter { $0.kind == "reports" } ?? lists ?? []
    }
}

/// One reports list. Not an Ideas list: you pick whose reports to see, search them, check them off or hand one to an agent.
struct ReportItems: View {
    @Environment(Fleet.self) private var fleet
    let list: String
    @State private var items: [Idea]?
    @State private var query = ""
    @State private var showDone = false
    @State private var seed: NewAgentSeed?
    @State private var adding = false
    @State private var draft = ""
    @AppStorage private var who: String // whose reports show: "" is everyone

    init(list: String) {
        self.list = list
        _who = AppStorage(wrappedValue: "", "reports.who.\(list)")
    }

    /// The reports to show, newest first: whose they are, and containing what you searched for.
    static func shown(_ items: [Idea], who: String, query: String) -> [Idea] {
        let q = query.trimmingCharacters(in: .whitespaces)
        return items.filter { !$0.isHeading && (who.isEmpty || Origins.of($0) == who) && (q.isEmpty || "\($0.text)\n\($0.notes)".localizedCaseInsensitiveContains(q)) }
            .sorted { ($0.createdAt, $0.id) > ($1.createdAt, $1.id) }
    }

    var body: some View {
        let all = items ?? [], shown = Self.shown(all, who: who, query: query)
        let open = shown.filter { !$0.isDone }, done = shown.filter(\.isDone)
        List {
            Section {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        chip("", "Everyone", all.filter { !$0.isDone }.count, nil)
                        ForEach(Origins.all, id: \.name) { o in chip(o.name, o.title, all.filter { !$0.isDone && Origins.of($0) == o.name }.count, o.color) }
                    }.padding(.horizontal, 16)
                }
            }.listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
            if who.isEmpty {
                ForEach(Origins.all, id: \.name) { o in
                    let theirs = open.filter { Origins.of($0) == o.name }
                    if !theirs.isEmpty {
                        Section {
                            ForEach(theirs) { row($0) }
                        } header: {
                            HStack(spacing: 6) { Circle().fill(Color(light: o.color, dark: o.color)).frame(width: 8, height: 8); Text(o.title); Spacer(); Text("\(theirs.count)") }
                        }
                    }
                }
            } else {
                Section { ForEach(open) { row($0) } }
            }
            if !done.isEmpty {
                Section {
                    Button { withAnimation { showDone.toggle() } } label: {
                        HStack { Text("Done").foregroundStyle(.secondary); Spacer(); Text("\(done.count)").foregroundStyle(.secondary); Image(systemName: "chevron.right").font(.footnote).foregroundStyle(.tertiary).rotationEffect(.degrees(showDone ? 90 : 0)) }.contentShape(Rectangle())
                    }.buttonStyle(.plain)
                    if showDone { ForEach(done) { row($0) } }
                }
            }
            if items != nil && open.isEmpty && done.isEmpty { Text(query.isEmpty && who.isEmpty ? "No reports yet." : "No reports match.").foregroundStyle(.secondary) }
        }
        #if os(iOS)
        .listStyle(.insetGrouped).scrollContentBackground(.hidden).background(Color.fleetBack)
        #endif
        .overlay { if items == nil { ProgressView() } }
        .searchable(text: $query, prompt: "Search reports")
        .navigationTitle(list)
        .navigationDestination(for: Int.self) { id in ReportDetail(id: id, list: list) }
        .toolbar { ToolbarItem(placement: .primaryAction) { Button("Add a report", systemImage: "plus") { adding = true } } }
        .alert("Add a report", isPresented: $adding) {
            TextField("What did you notice?", text: $draft)
            Button("Add") {
                let t = draft.trimmingCharacters(in: .whitespaces)
                draft = ""
                if !t.isEmpty { change { try await $0.note(["text": t, "list": list, "origin": "Me"]) } }
            }
            Button("Cancel", role: .cancel) { draft = "" }
        }
        .sheet(item: $seed) { s in NewAgentSheet(seed: s) { fleet.openAgent = $0 } }
        .refreshable { await load() }
        .task(id: list) { while !Task.isCancelled { await load(); try? await Task.sleep(for: .seconds(4)) } }
    }

    private func chip(_ name: String, _ title: String, _ count: Int, _ color: UInt32?) -> some View {
        Button { who = name } label: {
            HStack(spacing: 5) {
                if let color { Circle().fill(Color(light: color, dark: color)).frame(width: 7, height: 7) }
                Text(title); Text("\(count)").foregroundStyle(.secondary).monospacedDigit()
            }
            .font(.subheadline.weight(who == name ? .semibold : .regular)).padding(.horizontal, 12).padding(.vertical, 7)
            .background(who == name ? Color.fleetGreen.opacity(0.22) : Color.secondary.opacity(0.12), in: Capsule())
        }.buttonStyle(.plain).accessibilityAddTraits(who == name ? .isSelected : [])
    }

    private func load() async {
        guard let client = fleet.client else { return }
        if let got: [Idea] = try? await client.get("/api/ideas?list=\(FleetClient.enc(list))", offline: true) { items = got } else if items == nil { items = [] }
    }
    private func change(_ work: @escaping (FleetClient) async throws -> Void) {
        guard let client = fleet.client else { return }
        Task { do { try await work(client); await load() } catch { fleet.toast = error.localizedDescription } }
    }
    private func patch(_ i: Idea, _ body: [String: Any]) { change { try await $0.run("PATCH", "/api/ideas/\(i.id)", body) } }

    private func row(_ i: Idea) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Button { patch(i, ["done": !i.isDone]) } label: {
                Image(systemName: i.isDone ? "checkmark.circle.fill" : "circle").font(.title3).foregroundStyle(i.isDone ? Color.fleetGreen : .secondary)
            }.buttonStyle(.plain).accessibilityLabel(i.isDone ? "Mark not done" : "Mark done")
            NavigationLink(value: i.id) {
                VStack(alignment: .leading, spacing: 3) {
                    (Text(i.priority > 0 && !i.isDone ? String(repeating: "!", count: i.priority) + " " : "").foregroundStyle(Color.fleetAmber).bold() + Text(i.text))
                        .strikethrough(i.isDone).foregroundStyle(i.isDone ? .secondary : .primary).lineLimit(4)
                    HStack(spacing: 8) {
                        if !who.isEmpty || i.isDone { Text(Origins.of(i)) } // under its own heading it would only repeat
                        Text(Date(timeIntervalSince1970: Double(i.createdAt)).formatted(.relative(presentation: .named)))
                        if let agent = i.agent { Text("● \(agent)").foregroundStyle(i.agentStatus == "gone" ? Color.secondary : Color.fleetGreen) }
                    }.font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
            }
        }
        .swipeActions(edge: .trailing) {
            Button("Delete", systemImage: "trash", role: .destructive) { change { try await $0.run("DELETE", "/api/ideas/\(i.id)") } }
            if !i.isDone { Button("Start", systemImage: "play.fill") { seed = NewAgentSeed(idea: i) }.tint(.fleetGreen) }
        }
        .contextMenu {
            Button("Start an agent on this", systemImage: "play") { seed = NewAgentSeed(idea: i) }
            Menu("Send to a running agent") {
                ForEach(fleet.agents.filter { $0.controllable && $0.pid != nil }) { a in
                    Button(a.name) { change { try await $0.run("POST", "/api/ideas/\(i.id)/send", ["agent": a.name]) } }
                }
            }
            Menu("It came from") { ForEach(Origins.all, id: \.name) { o in Button(o.name) { patch(i, ["origin": o.name]) } } }
            Divider()
            Button("Delete", systemImage: "trash", role: .destructive) { change { try await $0.run("DELETE", "/api/ideas/\(i.id)") } }
        }
    }
}

/// One report: what was said, who said it and when, where they were, and handing it to an agent.
struct ReportDetail: View {
    @Environment(Fleet.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    let id: Int
    let list: String
    @State private var report: Idea?
    @State private var seed: NewAgentSeed?

    var body: some View {
        Group {
            if let r = report {
                Form {
                    Section {
                        Text(r.text).textSelection(.enabled)
                        LabeledContent("Sent", value: Date(timeIntervalSince1970: Double(r.createdAt)).formatted(date: .abbreviated, time: .shortened))
                        Picker("From", selection: Binding(get: { Origins.of(r) }, set: { save(["origin": $0]) })) { ForEach(Origins.all, id: \.name) { Text($0.name).tag($0.name) } }
                        Toggle("Done", isOn: Binding(get: { r.isDone }, set: { save(["done": $0]) }))
                    }
                    if !r.notes.isEmpty { Section("Details") { Text(r.notes).font(.callout).textSelection(.enabled) } }
                    Section {
                        if let agent = r.agent {
                            Button { if r.agentStatus != "gone" { fleet.openAgent = agent } } label: {
                                Label("\(agent) · \(r.agentStatus == "gone" ? "finished" : Status(rawValue: r.agentStatus ?? "")?.label ?? r.agentStatus ?? "")", systemImage: "rectangle.stack")
                            }
                        }
                        Button("Start an agent on this", systemImage: "play.fill") { seed = NewAgentSeed(idea: r) }
                    }
                    Section {
                        Button("Delete report", systemImage: "trash", role: .destructive) { fleet.act { try await $0.run("DELETE", "/api/ideas/\(id)") }; dismiss() }
                    }
                }.formStyle(.grouped)
            } else { ProgressView() }
        }
        .navigationTitle("Report")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .task(id: id) { while !Task.isCancelled { await load(); try? await Task.sleep(for: .seconds(4)) } }
        .sheet(item: $seed) { s in NewAgentSheet(seed: s) { fleet.openAgent = $0 } }
    }
    private func load() async {
        guard let all: [Idea] = try? await fleet.client?.get("/api/ideas?list=\(FleetClient.enc(list))"), let found = all.first(where: { $0.id == id }) else { return }
        report = found
    }
    private func save(_ body: [String: Any]) {
        guard let client = fleet.client else { return }
        Task { do { try await client.run("PATCH", "/api/ideas/\(id)", body); await load() } catch { fleet.toast = error.localizedDescription } }
    }
}
