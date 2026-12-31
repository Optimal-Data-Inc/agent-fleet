import SwiftUI

// Every project at once (the project menu's "All projects"): each has its own color, and everything says whose it is.

/// A project's name in its color: on an agent or a note, when more than one project is on screen.
struct ProjectTag: View {
    @Environment(Fleet.self) private var fleet
    let name: String
    var body: some View {
        let color = Color(hex: fleet.spots.first { $0.name == name }?.color ?? "")
        HStack(spacing: 4) { Circle().fill(color).frame(width: 7, height: 7); Text(name).lineLimit(1) }
            .font(.caption.weight(.medium)).foregroundStyle(.primary)
            .padding(.horizontal, 7).padding(.vertical, 2).background(color.opacity(0.18), in: Capsule())
            .fixedSize()
    }
}

/// Which project is open. Picking another switches the Mac, so every screen follows.
struct ProjectMenu<Extra: View>: View {
    @Environment(Fleet.self) private var fleet
    var onPick: () -> Void = {}
    @ViewBuilder var extra: Extra
    var body: some View {
        Menu(fleet.all ? "All projects" : fleet.openSpot?.name ?? "Project") {
            Picker("Project", selection: Binding(get: { fleet.all ? "all" : fleet.openSpot?.id ?? "" }, set: pick)) {
                if fleet.spots.count > 1 { Text("All projects").tag("all") }
                ForEach(fleet.spots) { s in
                    Text(s.label).tag(s.id).accessibilityLabel(s.sub == nil ? s.name : "\(s.name), in \(fleet.projects.first { $0.id == s.project }?.name ?? "")")
                }
            }.pickerStyle(.inline)
            extra
        }
    }
    private func pick(_ id: String) {
        guard let body: [String: Any] = id == "all" ? ["all": true] : fleet.spots.first(where: { $0.id == id }).map({ $0.sub == nil ? ["id": $0.project] : ["sub": $0.sub!] }) else { return }
        onPick()
        fleet.act { try await $0.run("POST", "/api/projects/current", body) }
    }
}

/// One project's lists with their counts (GET /api/overview).
struct ProjectOverview: Codable, Identifiable { var id: String { place }; let place: String; let name: String; let color: String; let open: Int; let lists: [IdeaList] }

/// Ideas (or Checklists) with every project open: a card per project, opened to its lists with a tap.
struct ProjectCards: View {
    @Environment(Fleet.self) private var fleet
    let projects: [ProjectOverview]
    var checklistsOnly = false
    @AppStorage("ideas.cards.open") private var openCards = "" // places, comma-separated

    var body: some View {
        ForEach(projects) { p in
            let lists = p.lists.filter { $0.kind != "reports" && (!checklistsOnly || $0.kind == "checklist") }
            let isOpen = checklistsOnly || openCards.split(separator: ",").contains(Substring(p.place))
            if !lists.isEmpty || !checklistsOnly {
                Section {
                    Button { if !checklistsOnly { withAnimation { toggle(p.place) } } } label: { header(p, lists, isOpen) }.buttonStyle(.plain).selectionDisabled()
                        .accessibilityHint(isOpen ? "Closes its lists" : "Opens its lists")
                    if isOpen {
                        if !checklistsOnly && p.open > 0 { Label("All \(p.name) notes", systemImage: "tray.full").tag(IdeaScope.project(p.place, name: p.name, list: nil)) }
                        ForEach(lists) { l in
                            HStack {
                                if l.kind == "checklist" { Image(systemName: "checklist").font(.caption).foregroundStyle(.secondary) } else { Circle().fill(Color(hex: l.color)).frame(width: 10, height: 10) }
                                Text(l.name)
                                Spacer()
                                Text(l.kind == "checklist" ? "\(l.done)/\(l.open + l.done)" : "\(l.open)").foregroundStyle(.secondary).monospacedDigit()
                            }.tag(IdeaScope.project(p.place, name: p.name, list: l.name))
                        }
                    }
                }
            }
        }
    }

    private func toggle(_ place: String) {
        var on = openCards.split(separator: ",").map(String.init)
        if let i = on.firstIndex(of: place) { on.remove(at: i) } else { on.append(place) }
        openCards = on.joined(separator: ",")
    }
    private func header(_ p: ProjectOverview, _ lists: [IdeaList], _ isOpen: Bool) -> some View {
        let agents = fleet.agents.filter { $0.project == p.name }.count
        let top = lists.filter { $0.kind == "ideas" }.sorted { $0.open > $1.open }.prefix(3).map { "\($0.name) \($0.open)" }
        return HStack(spacing: 12) {
            RoundedRectangle(cornerRadius: 2).fill(Color(hex: p.color)).frame(width: 5, height: 38)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(p.name).font(.headline)
                    if agents > 0 { Text("\(agents) agent\(agents == 1 ? "" : "s")").font(.caption).foregroundStyle(Color.fleetGreen) }
                }
                if !checklistsOnly { Text(top.isEmpty ? "Nothing open" : top.joined(separator: " · ")).font(.footnote).foregroundStyle(.secondary).lineLimit(1) }
            }
            Spacer()
            if !checklistsOnly {
                Text("\(p.open)").font(.title3.weight(.semibold)).monospacedDigit()
                Image(systemName: "chevron.right").font(.footnote).foregroundStyle(.tertiary).rotationEffect(.degrees(isOpen ? 90 : 0))
            }
        }.contentShape(Rectangle())
    }
}
