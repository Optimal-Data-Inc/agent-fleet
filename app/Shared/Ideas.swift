import SwiftUI

/// Which notes a screen shows: one list, the ranked Priority view, every open note, or one project's (all of them, or one list) while every project is open.
enum IdeaScope: Hashable {
    case list(String), priority, everything, project(String, name: String, list: String?)
    var title: String { switch self { case .list(let n): n; case .priority: "Priority"; case .everything: "All notes"; case .project(_, let name, let list): list ?? name } }
    var query: String {
        switch self { case .list(let n): "list=\(FleetClient.enc(n))"; case .priority: "priority=1"; case .everything: "open=1"
        case .project(let place, _, let list): "place=\(FleetClient.enc(place))&\(list.map { "list=\(FleetClient.enc($0))" } ?? "open=1")" }
    }
}

/// The Ideas home: Priority and All notes, then your lists, checklists, and the lists you moved to More.
struct IdeasHome: View {
    @Environment(Fleet.self) private var fleet
    @Binding var selection: IdeaScope?
    var checklistsOnly = false
    @State private var lists: [IdeaList] = []
    @State private var overview: [ProjectOverview] = []
    @State private var loaded = false
    @State private var naming: Naming?
    @State private var text = ""
    @State private var capture = false
    @State private var importing = false

    enum Naming: Identifiable {
        case newList, newChecklist, rename(IdeaList)
        var id: String { switch self { case .newList: "l"; case .newChecklist: "c"; case .rename(let l): "r\(l.id)" } }
        var title: String { switch self { case .newList: "New list"; case .newChecklist: "New checklist"; case .rename(let l): "Rename \(l.name)" } }
    }

    var body: some View {
        List(selection: $selection) {
            if !checklistsOnly {
                Section {
                    Label("Priority", systemImage: "star.fill").tag(IdeaScope.priority)
                    Label("All notes", systemImage: "tray.full").tag(IdeaScope.everything)
                }
                if !fleet.all { Section("Lists") { ForEach(lists.filter { $0.kind == "ideas" && $0.section == nil }) { row($0) } } }
            }
            if fleet.all { ProjectCards(projects: overview, checklistsOnly: checklistsOnly) } else {
            let checklists = lists.filter { $0.kind == "checklist" && $0.section == nil }
            if !checklists.isEmpty || checklistsOnly { Section(checklistsOnly ? "" : "Checklists") { ForEach(checklists) { row($0) } } }
            let more = lists.filter { $0.section != nil && $0.kind != "reports" && (!checklistsOnly || $0.kind == "checklist") }
            if !more.isEmpty { Section("More") { ForEach(more) { row($0) } } }
            }
        }
        #if os(iOS)
        .listStyle(.insetGrouped).scrollContentBackground(.hidden).background(Color.fleetBack)
        .listSectionSpacing(fleet.all ? .compact : .default)
        #endif
        .overlay { if !loaded { ProgressView() } }
        .navigationTitle(checklistsOnly ? "Checklists" : "Ideas")
        .toolbar {
            if !checklistsOnly && fleet.spots.count > 1 { ToolbarItem(placement: .navigation) { ProjectMenu(onPick: { selection = nil }) {} } }
            ToolbarItem(placement: .primaryAction) {
                if checklistsOnly { Button("New checklist", systemImage: "plus") { text = ""; naming = .newChecklist } } else {
                    Button("New note", systemImage: "square.and.pencil") { capture = true }.keyboardShortcut("n")
                }
            }
            if !checklistsOnly {
                ToolbarItem(placement: .automatic) {
                    Menu("Lists", systemImage: "ellipsis.circle") {
                        if !fleet.all { // a list belongs to one project
                            Button("New list…", systemImage: "plus") { text = ""; naming = .newList }
                            Button("New checklist…", systemImage: "checklist") { text = ""; naming = .newChecklist }
                        }
                        Button("Import from Apple Notes…", systemImage: "square.and.arrow.down") { importing = true }
                    }
                }
            }
        }
        .sheet(isPresented: $importing) { ImportNotes { Task { await load() } } }
        .sheet(isPresented: $capture) { QuickCapture(lists: lists.filter { $0.kind != "checklist" }.map(\.name)) }
        .onChange(of: fleet.route, initial: true) { if fleet.route == "note" { fleet.route = nil; capture = true } }
        .alert(naming?.title ?? "", isPresented: Binding(get: { naming != nil }, set: { if !$0 { naming = nil } })) {
            TextField("Name", text: $text)
            Button("Save") {
                let name = text.trimmingCharacters(in: .whitespaces)
                guard !name.isEmpty, let naming else { return }
                change { c in
                    switch naming {
                    case .newList: try await c.run("POST", "/api/lists", ["name": name])
                    case .newChecklist: try await c.run("POST", "/api/lists", ["name": name, "kind": "checklist"])
                    case .rename(let l): try await c.run("PATCH", "/api/lists/\(l.id)", ["name": name])
                    }
                }
            }
            Button("Cancel", role: .cancel) {}
        }
        .task(id: fleet.all) { while !Task.isCancelled { await load(); try? await Task.sleep(for: .seconds(5)) } }
    }

    private func load() async {
        if let l: [IdeaList] = try? await fleet.client?.get("/api/lists", offline: true) { lists = l }
        if fleet.all, let o: [ProjectOverview] = try? await fleet.client?.get("/api/overview", offline: true) { overview = o }
        loaded = true
    }
    private func change(_ work: @escaping (FleetClient) async throws -> Void) {
        guard let client = fleet.client else { return }
        Task { do { try await work(client); await load() } catch { fleet.toast = error.localizedDescription } }
    }

    // the web's COLORS
    static let colors = [("Gray", "#8e8e93"), ("Red", "#ff3b30"), ("Orange", "#ff9500"), ("Yellow", "#ffcc00"), ("Green", "#34c759"), ("Teal", "#00c7be"), ("Blue", "#007aff"), ("Indigo", "#5856d6"), ("Purple", "#af52de"), ("Pink", "#ff2d55")]
    private func row(_ l: IdeaList) -> some View {
        HStack {
            Circle().fill(Color(hex: l.color)).frame(width: 10, height: 10)
            Text(l.name)
            Spacer()
            if l.unsorted > 0 { Text("\(l.unsorted) to sort").font(.caption).foregroundStyle(Color.fleetAmber) }
            Text(l.kind == "checklist" ? "\(l.done)/\(l.open + l.done)" : "\(l.open)").foregroundStyle(.secondary).monospacedDigit()
        }
        .tag(IdeaScope.list(l.name))
        .contextMenu {
            Button("Rename…", systemImage: "pencil") { text = l.name; naming = .rename(l) }
            Menu("Color") {
                ForEach(Self.colors, id: \.1) { name, hex in
                    Button { change { try await $0.run("PATCH", "/api/lists/\(l.id)", ["color": hex]) } } label: { Label(name, systemImage: l.color.lowercased() == hex ? "checkmark.circle.fill" : "circle.fill") }
                }
            }
            Button(l.kind == "checklist" ? "Make it an ideas list" : "Make it a checklist") { change { try await $0.run("PATCH", "/api/lists/\(l.id)", ["kind": l.kind == "checklist" ? "ideas" : "checklist"]) } }
            if l.kind == "ideas" { Button("Make it a reports list (More → Reports)") { change { try await $0.run("PATCH", "/api/lists/\(l.id)", ["kind": "reports"]) } } }
            Button(l.section != nil ? "Move out of More" : "Move to More") { change { try await $0.run("PATCH", "/api/lists/\(l.id)", ["section": l.section != nil ? NSNull() : "More" as Any]) } }
            if l.name != "Brain Dump" {
                Divider()
                Button("Delete list", systemImage: "trash", role: .destructive) { if selection == .list(l.name) { selection = nil }; change { try await $0.run("DELETE", "/api/lists/\(l.id)") } }
            }
        }
    }
}

extension Color {
    /// "#rrggbb" from the server; gray when it isn't one.
    init(hex: String) {
        let v = UInt32(hex.dropFirst(hex.hasPrefix("#") ? 1 : 0), radix: 16)
        self.init(light: v ?? 0x8e8e93, dark: v ?? 0x8e8e93)
    }
}

/// Type a thought, pick where it goes. Brain Dump unless you say otherwise.
struct QuickCapture: View {
    @Environment(Fleet.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    let lists: [String]
    @State private var text = ""
    @State private var list = "Brain Dump"
    @State private var place = ""
    @FocusState private var focused: Bool
    var body: some View {
        NavigationStack {
            Form {
                FormField("What's on your mind?", text: $text, axis: .vertical).lineLimit(3...10).focused($focused)
                if fleet.spots.count > 1 { Picker("Project", selection: $place) { ForEach(fleet.spots) { Text($0.label).tag($0.id) } } }
                Picker("List", selection: $list) { ForEach(lists.contains(list) ? lists : [list] + lists, id: \.self) { Text($0).tag($0) } }
            }
            .formStyle(.grouped)
            .navigationTitle("New note")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
                        let note = ["text": t, "list": list].merging(place.isEmpty ? [:] : ["place": place]) { a, _ in a }
                        fleet.act { try await $0.note(note) }
                        dismiss()
                    }.disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .onAppear { focused = true; if fleet.spots.count > 1 { place = fleet.openSpot?.id ?? "" } }
        }
        .presentationDetents([.medium])
        #if os(macOS)
        .frame(minWidth: 420, minHeight: 260)
        #endif
    }
}

/// The notes in one list (or Priority, or All notes): add, check off, sort, filter, hand one to an agent.
struct IdeaItems: View {
    @Environment(Fleet.self) private var fleet
    let scope: IdeaScope
    @State private var items: [Idea]?
    @State private var lists: [IdeaList] = []
    /// Notes saved here while the Mac was out of reach (Outbox), shown until they reach it.
    @State private var waiting: [String] = []
    @State private var draft = ""
    @State private var showDone = false
    @State private var summary = ""
    @State private var seed: NewAgentSeed?
    @State private var sorting = false
    private var inProject: Bool { if case .project = scope { true } else { false } }
    @State private var picked: Set<Int>? // choosing several notes to move; nil: not choosing
    @State private var moving: [Int]?
    @State private var opened: Set<String> = [] // projects whose every note shows, in All notes of all projects
    @AppStorage("ideas.sort") private var sort = "newest"
    @AppStorage private var area: String
    @AppStorage private var agentFilter: String

    init(scope: IdeaScope) {
        self.scope = scope
        _area = AppStorage(wrappedValue: "", "ideas.area.\(scope.title)")
        _agentFilter = AppStorage(wrappedValue: "", "ideas.agent.\(scope.title)")
    }

    private var isChecklist: Bool { lists.first { $0.name == listName }?.kind == "checklist" }
    private var isReports: Bool { lists.first { $0.name == listName }?.kind == "reports" }
    private var listName: String? { switch scope { case .list(let n): n; case .project(_, _, let n): n; default: nil } }
    private var grouped: Bool { fleet.all && scope == .everything }

    static func sorted(_ items: [Idea], by sort: String) -> [Idea] {
        let newest: (Idea, Idea) -> Bool = { ($0.createdAt, $0.id) > ($1.createdAt, $1.id) }
        switch sort {
        case "oldest": return items.sorted { newest($1, $0) }
        case "priority": return items.sorted { $0.priority != $1.priority ? $0.priority > $1.priority : newest($0, $1) }
        case "manual": return items.sorted { ($0.position ?? Double($0.id)) < ($1.position ?? Double($1.id)) }
        default: return items.sorted(by: newest)
        }
    }
    private func keep(_ i: Idea) -> Bool {
        (area.isEmpty || i.area == area) && (agentFilter.isEmpty || (agentFilter == "any" ? i.agent != nil
            : agentFilter == "live" ? i.agent != nil && i.agentStatus != "gone" && i.agentStatus != "crashed" : i.agent == nil))
    }

    var body: some View {
        // a checklist keeps the order you wrote it in; Priority keeps the server's ranking
        // checklist steps stay in their checklists
        let steps = listName == nil && scope != .priority ? Set(lists.filter { $0.kind == "checklist" }.map(\.name)) : []
        let all = (items ?? []).filter { keep($0) && !steps.contains($0.list) }
        let ordered = isChecklist ? Self.sorted(all, by: "manual") : scope == .priority ? all : Self.sorted(all, by: sort)
        let open = isChecklist ? ordered : ordered.filter { !$0.isDone }, done = isChecklist ? [] : ordered.filter(\.isDone)
        List {
            if let listName {
                Section {
                HStack {
                    TextField(isChecklist ? "Add a step" : "Add to \(listName)", text: $draft).onSubmit(add)
                    Button("Add", systemImage: "plus.circle.fill", action: add).labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(Color.fleetGreen).disabled(draft.trimmingCharacters(in: .whitespaces).isEmpty)
                }
                } header: { if case .project(_, let name, _) = scope { ProjectTag(name: name).textCase(nil) } }
            }
            if scope == .priority && !fleet.all { // ranking is one project's
                Section {
                    Button(fleet.notesAI == "rank" ? "Ranking…" : "Rank my notes again", systemImage: "sparkles") { ai("rank", "/api/ideas/rank") }.disabled(!fleet.notesAI.isEmpty)
                    if !summary.isEmpty { Text(summary).font(.footnote).foregroundStyle(.secondary) }
                }
            }
            if listName == "Brain Dump", !open.isEmpty { Button("Sort one at a time", systemImage: "rectangle.stack") { sorting = true } }
            if listName == "Brain Dump", !fleet.all, open.contains(where: { $0.suggestion == nil }) {
                Button(fleet.notesAI == "sort" ? "Sorting…" : "Suggest a list for each note", systemImage: "sparkles") { ai("sort", "/api/ideas/sort") }.disabled(!fleet.notesAI.isEmpty)
            }
            // drag to reorder where the order is yours: a checklist, or a list sorted by "My order"
            if !waiting.isEmpty {
                Section { ForEach(Array(waiting.enumerated()), id: \.offset) { Label($0.element, systemImage: "clock").foregroundStyle(.secondary) } } header: { Text("Waiting for your Mac") }
            }
            // ponytail: a list split by who its notes came from can't be dragged into your own order; allow it within a group if that's missed
            if let groups = isReports ? Origins.groups(open) : nil {
                ForEach(groups, id: \.name) { g in
                    Section {
                        ForEach(g.items) { row($0, grouped: true) }
                    } header: {
                        HStack(spacing: 6) { Circle().fill(Color(light: g.color, dark: g.color)).frame(width: 8, height: 8); Text(g.title); Spacer(); Text("\(g.items.count)") }
                    }
                }
            } else if grouped {
                ForEach(fleet.spots) { s in
                    let mine = open.filter { fleet.spot(of: $0) == s.id }
                    if !mine.isEmpty {
                        Section {
                            ForEach(opened.contains(s.id) ? mine : Array(mine.prefix(5))) { row($0) }
                            if mine.count > 5 {
                                Button(opened.contains(s.id) ? "Show fewer" : "Show all \(mine.count)") { withAnimation { opened.formSymmetricDifference([s.id]) } }.foregroundStyle(Color.fleetGreen)
                            }
                        } header: {
                            HStack(spacing: 8) { RoundedRectangle(cornerRadius: 2).fill(Color(hex: s.color)).frame(width: 5, height: 20); Text(s.name).font(.headline).foregroundStyle(.primary); Spacer(); Text("\(mine.count)").monospacedDigit() }.textCase(nil)
                        }
                    }
                }
            } else {
                Section { ForEach(open) { row($0) }.onMove(perform: isChecklist || (sort == "manual" && scope != .priority) ? { from, to in reorder(open, from, to) } : nil) }
            }
            if !done.isEmpty {
                Section {
                    Button { withAnimation { showDone.toggle() } } label: {
                        HStack { Text("Done").foregroundStyle(.secondary); Spacer(); Text("\(done.count)").foregroundStyle(.secondary); Image(systemName: "chevron.right").font(.footnote).foregroundStyle(.tertiary).rotationEffect(.degrees(showDone ? 90 : 0)) }.contentShape(Rectangle())
                    }.buttonStyle(.plain)
                    if showDone { ForEach(done) { row($0) } }
                }
            }
            if items != nil && open.isEmpty && done.isEmpty { Text(area.isEmpty && agentFilter.isEmpty ? "Nothing here yet." : "Nothing matches the filters.").foregroundStyle(.secondary) }
        }
        #if os(iOS)
        .listStyle(.insetGrouped).scrollContentBackground(.hidden).background(Color.fleetBack)
        #endif
        .overlay { if items == nil { ProgressView() } }
        .navigationTitle(scope.title)
        .navigationDestination(for: Int.self) { id in IdeaDetail(id: id, lists: lists) }
        .safeAreaInset(edge: .bottom) {
            if let picked {
                HStack {
                    let ids = Set((open + done).filter { !$0.isHeading }.map(\.id))
                    Button(picked == ids ? "None" : "All") { self.picked = picked == ids ? [] : ids }
                    Spacer()
                    Text("\(picked.count) chosen").foregroundStyle(.secondary)
                    Spacer()
                    Button("Move to project") { moving = Array(picked) }.buttonStyle(.borderedProminent).tint(.fleetGreen).disabled(picked.isEmpty)
                }.padding().background(.bar)
            }
        }
        .confirmationDialog(moving?.count == 1 ? "Move this note to" : "Move \(moving?.count ?? 0) notes to", isPresented: Binding(get: { moving != nil }, set: { if !$0 { moving = nil } }), titleVisibility: .visible, presenting: moving) { ids in
            ForEach(fleet.spots) { s in Button(s.name) { move(ids, s) } }
        }
        .toolbar {
            if fleet.spots.count > 1 && !isChecklist {
                ToolbarItem(placement: .primaryAction) { Button(picked == nil ? "Select" : "Done") { picked = picked == nil ? [] : nil } }
            }
            ToolbarItem(placement: .primaryAction) {
                Menu("Sort and filter", systemImage: area.isEmpty && agentFilter.isEmpty ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill") {
                    if !isChecklist && scope != .priority {
                        Picker("Sort", selection: $sort) { Text("Newest first").tag("newest"); Text("Oldest first").tag("oldest"); Text("Priority").tag("priority"); Text("My order").tag("manual") }
                    }
                    Picker("Area", selection: $area) { Text("Every area").tag(""); ForEach(areasShown, id: \.self) { Text($0).tag($0) } }.pickerStyle(.menu)
                    Picker("Agent", selection: $agentFilter) { Text("Any or none").tag(""); Text("Has an agent").tag("any"); Text("Agent running").tag("live"); Text("No agent").tag("none") }.pickerStyle(.menu)
                }
            }
        }
        .sheet(item: $seed) { s in NewAgentSheet(seed: s) { fleet.openAgent = $0 } }
        .sheet(isPresented: $sorting) { SortMode(items: Self.sorted(items ?? [], by: "newest"), lists: lists) { i in sorting = false; seed = NewAgentSeed(idea: i) } }
        .refreshable { await load() }
        .task(id: scope) {
            items = nil
            while !Task.isCancelled { await load(); try? await Task.sleep(for: .seconds(4)) }
        }
    }

    /// The areas to filter by: with every project open, only the ones some note here has.
    private var areasShown: [String] {
        let used = Set((items ?? []).compactMap(\.area))
        return Areas.all.map(\.name).filter { !fleet.all || used.contains($0) || $0 == area }
    }
    private func load() async {
        guard let client = fleet.client else { return }
        if let got: [Idea] = try? await client.get("/api/ideas?\(scope.query)", offline: true) { items = got } else if items == nil { items = [] }
        if let l: [IdeaList] = try? await client.get("/api/lists", offline: true) { lists = l }
        waiting = Outbox.load().filter { listName == nil || ($0["list"] ?? "Brain Dump") == listName }.compactMap { $0["text"] }
    }
    private func change(_ work: @escaping (FleetClient) async throws -> Void) {
        guard let client = fleet.client else { return }
        Task { do { try await work(client); await load() } catch { fleet.toast = error.localizedDescription } }
    }
    /// Where a dragged note lands: halfway between its new neighbours' positions (dropOn in the web's ideas.tsx).
    static func position(_ open: [Idea], from: Int, to: Int) -> Double? {
        guard open.indices.contains(from), to != from, to != from + 1 else { return nil }
        func pos(_ i: Idea) -> Double { i.position ?? Double(i.id) }
        let before = to > 0 ? open[to - 1] : nil, after = to < open.count ? open[to] : nil
        if let before, let after { return (pos(before) + pos(after)) / 2 }
        return after.map { pos($0) - 1 } ?? before.map { pos($0) + 1 }
    }
    private func reorder(_ open: [Idea], _ from: IndexSet, _ to: Int) {
        guard let f = from.first, let p = Self.position(open, from: f, to: to) else { return }
        patch(open[f], ["position": p])
    }
    private func move(_ ids: [Int], _ to: Spot) {
        change { client in
            try await client.move(ids, to)
            picked = nil
        }
    }
    private func patch(_ i: Idea, _ body: [String: Any]) { change { try await $0.run("PATCH", "/api/ideas/\(i.id)", body) } }
    private func add() {
        let t = draft.trimmingCharacters(in: .whitespaces)
        guard !t.isEmpty, let listName else { return }
        draft = ""
        var body = ["text": t, "list": listName]
        if !area.isEmpty { body["area"] = area }
        if case .project(let place, _, _) = scope { body["place"] = place }
        change { try await $0.note(body) }
    }
    private func ai(_ kind: String, _ path: String) {
        guard let client = fleet.client, fleet.notesAI.isEmpty else { return }
        fleet.notesAI = kind
        Task {
            struct Ranked: Decodable { let summary: String? }
            do { let r: Ranked = try await client.post(path, timeout: FleetClient.aiTimeout); if kind == "rank" { summary = r.summary ?? "" }; await load() } catch { fleet.toast = error.localizedDescription }
            fleet.notesAI = ""
        }
    }

    @ViewBuilder private func row(_ i: Idea, grouped: Bool = false) -> some View {
        if i.isHeading {
            NavigationLink(value: i.id) { Text(i.text.dropFirst(3)).font(.headline) }.contextMenu { Button("Delete", role: .destructive) { change { try await $0.run("DELETE", "/api/ideas/\(i.id)") } } }
        } else if let now = picked {
            Button { picked = now.symmetricDifference([i.id]) } label: {
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: now.contains(i.id) ? "checkmark.square.fill" : "square").font(.title3).foregroundStyle(now.contains(i.id) ? Color.fleetGreen : .secondary)
                    VStack(alignment: .leading, spacing: 3) { Text(i.text).lineLimit(4).foregroundStyle(i.isDone ? .secondary : .primary); meta(i, grouped: grouped, tappable: false) }
                    Spacer(minLength: 0)
                }.contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityAddTraits(now.contains(i.id) ? .isSelected : [])
        } else {
            HStack(alignment: .top, spacing: 10) {
                Button { patch(i, ["done": !i.isDone]) } label: {
                    Image(systemName: i.isDone ? "checkmark.circle.fill" : "circle").font(.title3).foregroundStyle(i.isDone ? Color.fleetGreen : .secondary)
                }.buttonStyle(.plain).accessibilityLabel(i.isDone ? "Mark not done" : "Mark done")
                NavigationLink(value: i.id) {
                    VStack(alignment: .leading, spacing: 3) {
                        (Text(i.priority > 0 && !i.isDone ? String(repeating: "!", count: i.priority) + " " : "").foregroundStyle(Color.fleetAmber).bold() + Text(i.text))
                            .strikethrough(i.isDone).foregroundStyle(i.isDone ? .secondary : .primary).lineLimit(4)
                        meta(i, grouped: grouped)
                    }
                }
            }
            .swipeActions(edge: .trailing) {
                Button("Delete", systemImage: "trash", role: .destructive) { change { try await $0.run("DELETE", "/api/ideas/\(i.id)") } }
                if !i.isDone { Button("Start", systemImage: "play.fill") { seed = NewAgentSeed(idea: i) }.tint(.fleetGreen) }
            }
            .swipeActions(edge: .leading) {
                if fleet.spots.count > 1 { Button("Move", systemImage: "folder") { moving = [i.id] }.tint(.indigo) }
            }
            .contextMenu {
                Button("Start an agent on this", systemImage: "play") { seed = NewAgentSeed(idea: i) }
                Menu("Send to a running agent") {
                    ForEach(fleet.agents.filter { $0.controllable && $0.pid != nil }) { a in
                        Button(a.name) { change { try await $0.run("POST", "/api/ideas/\(i.id)/send", ["agent": a.name]) } }
                    }
                }
                Menu("Move to") { ForEach(lists.filter { $0.name != i.list && $0.takes(i) }) { l in Button(l.name) { patch(i, ["list": l.name]) } } }
                if fleet.spots.count > 1 {
                    Menu("Move to project") { ForEach(fleet.spots.filter { $0.id != fleet.spot(of: i) }) { s in Button(s.label) { move([i.id], s) } } }
                }
                Menu("Priority") { ForEach(0..<4, id: \.self) { n in Button(["None", "Low", "Medium", "High"][n]) { patch(i, ["priority": n]) } } }
                Divider()
                Button("Delete", systemImage: "trash", role: .destructive) { change { try await $0.run("DELETE", "/api/ideas/\(i.id)") } }
            }
        }
    }

    @ViewBuilder private func meta(_ i: Idea, grouped: Bool, tappable: Bool = true) -> some View {
        let origin = grouped ? nil : i.origin // under its group's heading it would only repeat
        let bits: [String] = [listName == nil ? i.list : nil, i.repeatLabel.isEmpty ? nil : "↻ \(i.repeatLabel)", i.notes.isEmpty ? nil : "✎ note",
                              listName == nil ? i.why : nil].compactMap { $0 }
        let tag = fleet.all && !self.grouped && !inProject ? fleet.spots.first { $0.id == fleet.spot(of: i) }?.name : nil
        if tag != nil || origin != nil || i.area != nil || i.agent != nil || !bits.isEmpty || (i.suggestion != nil && !i.isDone) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 8) {
                    if let tag { ProjectTag(name: tag) }
                    if let origin, tag == nil { Label { Text(origin) } icon: { Circle().fill(Color(light: Origins.color(origin), dark: Origins.color(origin))).frame(width: 7, height: 7) }.labelStyle(.titleAndIcon) }
                    if let area = i.area, tag == nil { Label { Text(area) } icon: { Circle().fill(Color(light: Areas.color(area) ?? 0x8e8e93, dark: Areas.color(area) ?? 0x8e8e93)).frame(width: 7, height: 7) }.labelStyle(.titleAndIcon) }
                    if let agent = i.agent { Text("● \(agent)\(i.agentStatus == "done" && !i.isDone ? " · done?" : "")").foregroundStyle(i.agentStatus == "gone" ? Color.secondary : Color.fleetGreen) }
                    if !bits.isEmpty { Text(bits.joined(separator: " · ")) }
                }.lineLimit(1)
                if let s = i.suggestion, !i.isDone, tappable {
                    Button("Move to \(s)", systemImage: "sparkles") { patch(i, ["list": s]) }.buttonStyle(.bordered).controlSize(.mini).tint(.fleetGreen)
                }
            }.font(.caption).foregroundStyle(.secondary)
        }
    }
}

/// One note: edit it, file it, repeat it, or hand it to an agent.
struct IdeaDetail: View {
    @Environment(Fleet.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    let id: Int
    let lists: [IdeaList]
    @State private var idea: Idea?
    @State private var text = ""
    @State private var notes = ""
    @State private var seed: NewAgentSeed?
    @State private var interview = false
    @FocusState private var editing: Bool

    var body: some View {
        Group {
            if let idea { form(idea) } else { ProgressView() }
        }
        .navigationTitle(idea?.list ?? "Note")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .task(id: id) { await load(fill: true); while !Task.isCancelled { try? await Task.sleep(for: .seconds(4)); await load(fill: false) } }
        .sheet(item: $seed) { s in NewAgentSheet(seed: s, startInterview: interview) { fleet.openAgent = $0 } }
    }

    private func load(fill: Bool) async {
        guard let all: [Idea] = try? await fleet.client?.get("/api/ideas"), let found = all.first(where: { $0.id == id }) else { return }
        idea = found
        if fill { text = found.text; notes = found.notes }
    }
    private func save(_ body: [String: Any]) {
        guard let client = fleet.client else { return }
        Task { do { try await client.run("PATCH", "/api/ideas/\(id)", body); await load(fill: false) } catch { fleet.toast = error.localizedDescription } }
    }
    private func move(_ to: Spot) {
        saveText()
        guard let client = fleet.client else { return }
        Task {
            do {
                try await client.move([id], to)
                if fleet.all || to.project == fleet.project { await load(fill: false) } else { dismiss() } // this page only knows the open project's notes
            } catch { fleet.toast = error.localizedDescription }
        }
    }
    private func saveText() {
        guard let idea else { return }
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        var body: [String: Any] = [:]
        if !t.isEmpty && t != idea.text { body["text"] = t }
        if notes != idea.notes { body["notes"] = notes }
        if !body.isEmpty { save(body) }
    }

    @ViewBuilder private func form(_ idea: Idea) -> some View {
        let lists = self.lists.filter { $0.takes(idea) }.map(\.name)
        let rule = (idea.repeat ?? "").split(separator: ":").map(String.init), kind = rule.first ?? "", arg = rule.count > 1 ? Int(rule[1]) ?? 1 : 1
        Form {
            Section {
                FormField("Note", text: $text, axis: .vertical).lineLimit(1...8).font(.headline).focused($editing)
                FormField("Details, links, anything", text: $notes, axis: .vertical).lineLimit(3...14).focused($editing)
            } footer: { Text("Added \(Date(timeIntervalSince1970: TimeInterval(idea.createdAt)).formatted(date: .abbreviated, time: .omitted))") }
            Section {
                Toggle("Done", isOn: Binding(get: { idea.isDone }, set: { save(["done": $0]) }))
                Picker("List", selection: Binding(get: { idea.list }, set: { save(["list": $0]) })) { ForEach(lists.contains(idea.list) ? lists : [idea.list] + lists, id: \.self) { Text($0).tag($0) } }
                if fleet.spots.count > 1 {
                    Picker("Project", selection: Binding(get: { fleet.spot(of: idea) }, set: { id in if let s = fleet.spots.first(where: { $0.id == id }) { move(s) } })) {
                        ForEach(fleet.spots) { Text($0.label).tag($0.id) }
                    }
                }
                Picker("Area", selection: Binding(get: { idea.area ?? "" }, set: { save(["area": $0.isEmpty ? NSNull() : $0 as Any]) })) {
                    Text("None").tag(""); ForEach(fleet.areas.filter { idea.projectId == nil || $0.projectId == nil || $0.projectId == idea.projectId }) { Text($0.name).tag($0.name) }
                }
                Picker("From", selection: Binding(get: { idea.origin ?? "" }, set: { save(["origin": $0.isEmpty ? NSNull() : $0 as Any]) })) {
                    Text("Not set").tag(""); ForEach(Origins.all, id: \.name) { Text($0.name).tag($0.name) }
                }
                Picker("Priority", selection: Binding(get: { idea.priority }, set: { save(["priority": $0]) })) { ForEach(0..<4, id: \.self) { Text(["None", "Low", "Medium", "High"][$0]).tag($0) } }
                Picker("Repeat", selection: Binding(get: { kind }, set: { k in
                    let cal = Calendar.current
                    save(["repeat": k.isEmpty ? NSNull() : k == "daily" ? "daily" : "\(k):\(k == "weekly" ? cal.component(.weekday, from: .now) - 1 : k == "monthly" ? cal.component(.day, from: .now) : 7)" as Any])
                })) { Text("Never").tag(""); Text("Every day").tag("daily"); Text("Weekly").tag("weekly"); Text("Monthly").tag("monthly"); Text("Every N days").tag("every") }
                if kind == "weekly" {
                    Picker("On", selection: Binding(get: { arg }, set: { save(["repeat": "weekly:\($0)"]) })) { ForEach(0..<7, id: \.self) { Text(Calendar.current.weekdaySymbols[$0]).tag($0) } }
                } else if kind == "monthly" {
                    Stepper("Day \(arg)", value: Binding(get: { arg }, set: { save(["repeat": "monthly:\($0)"]) }), in: 1...31)
                } else if kind == "every" {
                    Stepper("Every \(arg) days", value: Binding(get: { arg }, set: { save(["repeat": "every:\($0)"]) }), in: 1...999)
                }
            } footer: {
                VStack(alignment: .leading) {
                    if let why = idea.why, idea.priority > 0 { Text("Claude: \(why)") }
                    if idea.repeat != nil, idea.isDone, let due = idea.nextDue { Text("Comes back \(Date(timeIntervalSince1970: TimeInterval(due)).formatted(.dateTime.weekday(.wide).month().day())).") }
                }
            }
            if let s = idea.suggestion, !idea.isDone {
                Section {
                    Label("Looks like it belongs in \(s)", systemImage: "sparkles")
                    Button("Move to \(s)") { save(["list": s]) }
                    Button("Keep it here") { save(["clearSuggestion": true]) }
                }
            }
            Section {
                if let agent = idea.agent {
                    Button { if idea.agentStatus != "gone" { fleet.openAgent = agent } } label: {
                        Label("\(agent) · \(idea.agentStatus == "gone" ? "finished" : Status(rawValue: idea.agentStatus ?? "")?.label ?? idea.agentStatus ?? "")", systemImage: "rectangle.stack")
                    }
                    if (idea.agentStatus == "done" || idea.agentStatus == "gone") && !idea.isDone { Button("The agent's done. Mark this done") { save(["done": true]) } }
                }
                Button("Start an agent on this", systemImage: "play.fill") { saveText(); interview = false; seed = NewAgentSeed(idea: idea) }
                Button("Interview me about it", systemImage: "questionmark.bubble") { saveText(); interview = true; seed = NewAgentSeed(idea: idea) }
            }
            Section {
                Button("Delete note", systemImage: "trash", role: .destructive) {
                    fleet.act { try await $0.run("DELETE", "/api/ideas/\(id)") }
                    dismiss()
                }
            }
        }
        .formStyle(.grouped)
        .onChange(of: editing) { if !editing { saveText() } }
        .onDisappear(perform: saveText)
        .toolbar { if editing { ToolbarItem(placement: .confirmationAction) { Button("Done") { editing = false } } } }
    }
}

/// Ideas (or just the checklists): the lists on one side, a list's notes on the other. On iPhone it's a stack.
struct IdeasSection: View {
    var checklistsOnly = false
    @State private var scope: IdeaScope?
    var body: some View {
        ListDetail {
            IdeasHome(selection: $scope, checklistsOnly: checklistsOnly)
        } detail: {
            NavigationStack {
                if let scope { IdeaItems(scope: scope).id(scope) } else { ContentUnavailableView("Pick a list", systemImage: "lightbulb") }
            }
        }
    }
}
