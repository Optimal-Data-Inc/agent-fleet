import SwiftUI

/// The Agents home: what needs you first, then what's working, with finished agents folded away.
struct AgentsList: View {
    @Environment(Fleet.self) private var fleet
    @Binding var selection: String?
    @AppStorage("agents.folder") private var folder = 0 // 0: every folder
    @AppStorage("agents.finished") private var showFinished = false
    @AppStorage("agents.paused") private var showPaused = false
    @State private var dialog: Dialog?
    @State private var newAgent: NewAgentSeed?
    @State private var text = ""
    @State private var flow = false
    @State private var editAreas = false
    @State private var moving = false

    enum Dialog: Identifiable {
        case rename(Agent), kill(Agent), pauseUntil(Agent), newFolder, renameFolder(Folder), newProject
        var id: String {
            switch self {
            case .rename(let a): "rename-\(a.name)"; case .kill(let a): "kill-\(a.name)"; case .pauseUntil(let a): "until-\(a.name)"
            case .newFolder: "new-folder"; case .renameFolder(let f): "folder-\(f.id)"; case .newProject: "new-project"
            }
        }
    }

    private var shown: [Agent] { fleet.agents.filter { folder == 0 || $0.folderId == folder } }
    private func group(_ statuses: Status...) -> [Agent] { statuses.flatMap { s in shown.filter { $0.controllable && $0.status == s } } }

    var body: some View {
        List(selection: $selection) {
            if fleet.stale {
                Label("Can't reach your Mac. Showing the last known state.", systemImage: "wifi.slash")
                    .font(.footnote).foregroundStyle(.secondary).listRowBackground(Color.fleetAmber.opacity(0.15))
            }
            if !fleet.left.isEmpty {
                Section("Never sent · their agent ended") { ForEach(fleet.left) { leftRow($0) } }
            }
            let needs = group(.needsYou, .crashed), working = group(.working), waiting = group(.waiting), finished = group(.ready, .done)
            // by project only with every project open: inside one, who is working matters more, and rows from elsewhere carry a tag
            if fleet.all, let groups = AgentGroup.byProject(shown, fleet.spots) {
                ForEach(groups) { g in
                    Section { ForEach(g.agents) { row($0, tag: g.id == "needs") } } header: {
                        HStack(spacing: 6) { if !g.color.isEmpty { Circle().fill(Color(hex: g.color)).frame(width: 8, height: 8) }; Text(g.title) }
                    }
                }
            } else {
            if !needs.isEmpty { Section("Needs you") { ForEach(needs) { row($0) } } }
            if !working.isEmpty { Section("Working") { ForEach(working) { row($0) } } }
            if !waiting.isEmpty { Section("Waiting on a job") { ForEach(waiting) { row($0) } } }
            if !finished.isEmpty {
                Section {
                    fold("Finished", finished.count, $showFinished)
                    if showFinished { ForEach(finished) { row($0) } }
                }
            }
            }
            if folder == 0 && !fleet.paused.isEmpty {
                Section {
                    fold("Paused", fleet.paused.count, $showPaused)
                    if showPaused { ForEach(fleet.paused) { pausedRow($0) } }
                }
            }
            let outside = shown.filter { !$0.controllable }
            if !outside.isEmpty {
                Section { ForEach(outside) { row($0) } } header: { Text("Outside Fleet") } footer: { Text("Running in plain terminal windows. Add one to Fleet to answer it from here.") }
            }
            if fleet.loaded && shown.isEmpty && (folder != 0 || fleet.paused.isEmpty) {
                ContentUnavailableView(folder == 0 ? "No agents running" : "Nothing in this folder", systemImage: "moon.zzz", description: Text("Start one with the + button."))
                    .listRowBackground(Color.clear)
            }
            UsageSection(compact: true).selectionDisabled()
        }
        #if os(iOS)
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(Color.fleetBack)
        #endif
        .overlay { if !fleet.loaded && !fleet.stale { ProgressView() } }
        .refreshable { await fleet.refresh() }
        .navigationTitle(fleet.folders.first { $0.id == folder }?.name ?? "Agents")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("New agent", systemImage: "plus") { newAgent = NewAgentSeed(folderId: folder == 0 ? nil : folder) }.keyboardShortcut("n")
            }
            if !fleet.projects.isEmpty { ToolbarItem(placement: .navigation) { projectMenu } }
            ToolbarItem(placement: .automatic) { Button("Flow", systemImage: "arrow.triangle.2.circlepath") { flow = true } }
            ToolbarItem(placement: .automatic) { folderMenu }
            ToolbarItem(placement: .automatic) { Button("Search", systemImage: "magnifyingglass") { fleet.search = true } }
        }
        .sheet(item: $newAgent) { seed in NewAgentSheet(seed: seed) { selection = $0 } }
        .sheet(isPresented: $flow) { FlowView() }
        .sheet(isPresented: $editAreas) { AreasSheet() }
        .sheet(isPresented: $moving) { MoveAgentsSheet() }
        .onChange(of: fleet.route, initial: true) { if fleet.route == "new" { fleet.route = nil; newAgent = NewAgentSeed(folderId: folder == 0 ? nil : folder) } }
        .sheet(item: Binding(get: { if case .pauseUntil = dialog { dialog } else { nil } }, set: { dialog = $0 })) { d in
            if case .pauseUntil(let a) = d { PauseUntilSheet(agent: a) }
        }
        .alert(alertTitle, isPresented: Binding(get: { alertTitle != "" }, set: { if !$0 { dialog = nil } })) {
            if case .kill(let a) = dialog {
                Button(a.controllable ? (a.pid == nil ? "Close session" : "Kill") : "Stop", role: .destructive) {
                    fleet.act { try await $0.run("DELETE", "/api/agents/\(FleetClient.enc(a.name))") }
                    if selection == a.name { selection = nil }
                }
            } else {
                TextField(dialog?.id == "new-project" ? "/Users/you/code/project" : "Name", text: $text).autocorrectionDisabled()
                Button("Save") { submitName() }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            if case .kill(let a) = dialog {
                Text(a.controllable ? "This stops the agent and closes its session. Pause instead if you want to come back to the conversation."
                     : "This stops the agent running in your terminal window. Its conversation is saved, so you can resume it later from History.")
            } else if case .rename = dialog { Text("Letters, digits, . _ - (up to 40)") }
            else if case .newProject = dialog { Text("Its name, or the full path of its folder on the Mac. It starts empty: its own lists, folders and team.") }
        }
    }

    private var alertTitle: String {
        switch dialog {
        case .rename(let a): "Rename \(a.name)"; case .kill(let a): "\(a.controllable ? "Kill" : "Stop") \(a.name)?"
        case .newFolder: "New folder"; case .renameFolder(let f): "Rename \(f.name)"; case .newProject: "New project"; default: ""
        }
    }

    private func submitName() {
        let name = text.trimmingCharacters(in: .whitespaces)
        guard !name.isEmpty else { return }
        switch dialog {
        case .rename(let a):
            let was = selection
            fleet.act {
                let r: Started = try await $0.post("/api/agents/\(FleetClient.enc(a.name))/rename", ["to": name])
                if was == a.name { selection = r.name }
            }
        case .newFolder: fleet.act { try await $0.run("POST", "/api/folders", ["name": name]) }
        case .renameFolder(let f): fleet.act { try await $0.run("PATCH", "/api/folders/\(f.id)", ["name": name]) }
        case .newProject:
            folder = 0
            fleet.act {
                struct Made: Decodable { let id: Int }
                let made: Made = try await $0.post("/api/projects", ["folder": name])
                try await $0.run("POST", "/api/projects/current", ["id": made.id])
            }
        default: break
        }
    }

    private func fold(_ title: String, _ count: Int, _ open: Binding<Bool>) -> some View {
        Button { withAnimation { open.wrappedValue.toggle() } } label: {
            HStack {
                Text(title).foregroundStyle(.secondary)
                Spacer()
                Text("\(count)").foregroundStyle(.secondary).monospacedDigit()
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary).rotationEffect(.degrees(open.wrappedValue ? 90 : 0))
            }.contentShape(Rectangle())
        }.buttonStyle(.plain).selectionDisabled()
    }

    /// tag: say its project, which a project's own heading already does
    private func row(_ a: Agent, tag: Bool = true) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                AgentTile(tool: a.tool, status: a.status)
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 6) {
                        Text(a.name).font(.body.weight(.semibold)).lineLimit(1)
                        if tag, let p = a.project { ProjectTag(name: p) }
                    }
                    Text(a.activity).font(.subheadline).foregroundStyle(.secondary).lineLimit(a.status == .needsYou ? 2 : 1)
                    if !a.subagentLine.isEmpty { Text(a.subagentLine).font(.caption).foregroundStyle(.secondary).lineLimit(2) }
                }
                Spacer(minLength: 4)
                // its folder's color, when you're looking at every folder
                if folder == 0, let f = fleet.folders.first(where: { $0.id == a.folderId }) { Circle().fill(Color(hex: f.color)).frame(width: 8, height: 8).accessibilityLabel(f.name) }
                Text(a.age).font(.caption).foregroundStyle(.secondary).monospacedDigit()
            }
            // one-tap answers, only where there is a question to answer
            if a.controllable && a.status == .needsYou && !a.quickReplies.isEmpty && a.ask == nil {
                HStack(spacing: 8) {
                    ForEach(Array(a.quickReplies.prefix(4).enumerated()), id: \.element) { i, q in
                        Button(q.label) { fleet.send(a.name, key: q.key) }
                            .buttonStyle(.borderedProminent).buttonBorderShape(.capsule).controlSize(.small)
                            .tint(i == 0 ? .fleetGreen : .fleetChip).foregroundStyle(i == 0 ? .white : .primary).lineLimit(1)
                    }
                }.padding(.leading, 42)
            }
        }
        .tag(a.name)
        .contextMenu { menu(a) }
        #if os(iOS)
        .swipeActions(edge: .trailing) {
            if a.controllable { Button("Kill", systemImage: "xmark", role: .destructive) { dialog = .kill(a) } }
            if a.canPause { Button("Pause", systemImage: "pause") { pause(a) }.tint(.fleetNavy) }
        }
        #endif
    }

    @ViewBuilder private func menu(_ a: Agent) -> some View {
        if a.controllable && a.pid != nil { Button("Rename…", systemImage: "pencil") { text = a.name; dialog = .rename(a) } }
        if !a.controllable && a.pid != nil && !a.sessionId.isEmpty {
            Button("Add to Fleet", systemImage: "tray.and.arrow.down") {
                fleet.act { let r: Started = try await $0.post("/api/agents/\(FleetClient.enc(a.name))/adopt"); selection = r.name }
            }
        }
        if fleet.spots.count > 1 {
            Menu("Move to project", systemImage: "square.stack") {
                ForEach(fleet.spots) { s in
                    Button { fleet.move([a.key], to: s) } label: { if a.place == s.id { Label(s.label, systemImage: "checkmark") } else { Text(s.label) } }
                }
            }
        }
        Menu("Move to folder", systemImage: "folder") {
            ForEach(fleet.folders) { f in
                Button { fleet.move(a.key, to: f.id) } label: { if a.folderId == f.id { Label(f.name, systemImage: "checkmark") } else { Text(f.name) } }
            }
            if a.folderId != nil { Divider(); Button("No folder") { fleet.move(a.key, to: nil) } }
        }
        if a.canPause {
            Button("Pause", systemImage: "pause") { pause(a) }
            Button("Pause until…", systemImage: "clock") { dialog = .pauseUntil(a) }
        }
        if a.pid != nil || a.controllable {
            Divider()
            Button(a.controllable ? (a.pid == nil ? "Close session" : "Kill…") : "Stop…", systemImage: "xmark.circle", role: .destructive) { dialog = .kill(a) }
        }
    }

    private func pause(_ a: Agent) {
        fleet.act { try await $0.run("POST", "/api/agents/\(FleetClient.enc(a.name))/pause") }
        if selection == a.name { selection = nil }
    }

    private func pausedRow(_ p: Paused) -> some View {
        HStack(spacing: 10) {
            AgentTile(tool: p.tool)
            VStack(alignment: .leading, spacing: 1) {
                Text(p.name).font(.body.weight(.semibold)).lineLimit(1)
                Text(p.resumeAt.map { "Back \(Date(timeIntervalSince1970: TimeInterval($0)).formatted(.dateTime.weekday().hour().minute()))" } ?? p.cwd.split(separator: "/").suffix(2).joined(separator: "/"))
                    .font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer()
            Button("Resume") { fleet.act { try await $0.run("POST", "/api/paused/\(p.id)/resume") } }
                .buttonStyle(.borderedProminent).buttonBorderShape(.capsule).controlSize(.small).tint(.fleetGreen)
        }
        .selectionDisabled()
        .contextMenu { Button("Forget", systemImage: "trash", role: .destructive) { fleet.act { try await $0.run("DELETE", "/api/paused/\(p.id)") } } }
        #if os(iOS)
        .swipeActions { Button("Forget", systemImage: "trash", role: .destructive) { fleet.act { try await $0.run("DELETE", "/api/paused/\(p.id)") } } }
        #endif
    }

    private func leftRow(_ q: LeftMessage) -> some View {
        HStack {
            VStack(alignment: .leading) {
                Text(q.agent).font(.subheadline.weight(.semibold))
                Text(q.text).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
            }
            Spacer()
            Menu("Send to") {
                ForEach(fleet.agents.filter(\.controllable)) { a in
                    Button(a.name) { fleet.act { try await $0.run("POST", "/api/queued/\(q.id)/send", ["to": a.name]) } }
                }
                Button("New agent with this…") { newAgent = NewAgentSeed(prompt: q.text) }
                Divider()
                Button("Delete", role: .destructive) { fleet.act { try await $0.run("DELETE", "/api/queued/\(q.id)") } }
            }.buttonStyle(.bordered).controlSize(.small).fixedSize()
        }.selectionDisabled()
    }

    /// The project the Mac is working in. Picking another switches the Mac, so every screen follows.
    private var projectMenu: some View {
        ProjectMenu(onPick: { folder = 0 }) { // the folder you were in belongs to the old project
            Divider()
            if fleet.spots.count > 1 && !fleet.agents.isEmpty { Button("Move agents…", systemImage: "arrow.right.square") { moving = true } }
            Button("New project…", systemImage: "plus") { text = ""; dialog = .newProject }
            if !fleet.all { Button("Areas…", systemImage: "tag") { editAreas = true } }
        }
    }

    private var folderMenu: some View {
        Menu("Folders", systemImage: folder == 0 ? "folder" : "folder.fill") {
            Picker("Folder", selection: $folder) {
                Text("All agents").tag(0)
                ForEach(fleet.folders) { Text($0.name).tag($0.id) }
            }.pickerStyle(.inline)
            Divider()
            Button("New folder…", systemImage: "folder.badge.plus") { text = ""; dialog = .newFolder }
            if let f = fleet.folders.first(where: { $0.id == folder }) {
                Button("Rename \(f.name)…", systemImage: "pencil") { text = f.name; dialog = .renameFolder(f) }
                Menu("Color of \(f.name)", systemImage: "paintpalette") {
                    ForEach(IdeasHome.colors, id: \.1) { name, hex in
                        Button { fleet.act { try await $0.run("PATCH", "/api/folders/\(f.id)", ["color": hex]) } } label: { Label(name, systemImage: f.color.lowercased() == hex ? "checkmark.circle.fill" : "circle.fill") }
                    }
                }
                Button("Delete \(f.name)", systemImage: "trash", role: .destructive) { folder = 0; fleet.act { try await $0.run("DELETE", "/api/folders/\(f.id)") } }
            }
        }
    }
}

/// Move several agents at once: tick them, then pick where they go.
struct MoveAgentsSheet: View {
    @Environment(Fleet.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    @State private var picked: Set<String> = []
    var body: some View {
        let keys = fleet.agents.map(\.key).filter(picked.contains) // one that ended meanwhile drops out
        NavigationStack {
            List(fleet.agents) { a in
                let on = picked.contains(a.key)
                Button { if on { picked.remove(a.key) } else { picked.insert(a.key) } } label: {
                    HStack(spacing: 10) {
                        Image(systemName: on ? "checkmark.circle.fill" : "circle").foregroundStyle(on ? Color.fleetGreen : .secondary)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(a.name).font(.body.weight(.semibold)).lineLimit(1)
                            Text(a.activity).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                        }
                        Spacer(minLength: 4)
                        if let p = a.project { ProjectTag(name: p) }
                    }.contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
            }
            .navigationTitle(keys.isEmpty ? "Move agents" : "\(keys.count) selected")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Menu("Move to…") { ForEach(fleet.spots) { s in Button(s.label) { fleet.move(keys, to: s); picked = [] } } }.disabled(keys.isEmpty)
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 460, minHeight: 480)
        #endif
    }
}

/// Stop an agent now and bring it back at a time you pick.
struct PauseUntilSheet: View {
    @Environment(Fleet.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    let agent: Agent
    @State private var until = Calendar.current.date(byAdding: .hour, value: 1, to: .now)!
    var body: some View {
        NavigationStack {
            Form { DatePicker("Come back at", selection: $until, in: Date.now...) }
                .formStyle(.grouped)
                .navigationTitle("Pause \(agent.name)")
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Pause") {
                            fleet.act { try await $0.run("POST", "/api/agents/\(FleetClient.enc(agent.name))/pause", ["until": Int(until.timeIntervalSince1970)]) }
                            dismiss()
                        }
                    }
                }
        }
        .presentationDetents([.medium])
        #if os(macOS)
        .frame(minWidth: 360, minHeight: 180)
        #endif
    }
}

/// The open project's area tags: add one, or remove one (its notes stay and lose the tag). Renaming and colors are on the web, under More.
struct AreasSheet: View {
    @Environment(Fleet.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""

    var body: some View {
        NavigationStack {
            List {
                ForEach(fleet.areas) { a in
                    HStack {
                        Circle().fill(Color(hex: a.color)).frame(width: 10, height: 10)
                        Text(a.name)
                        Spacer()
                        Button("Remove \(a.name)", systemImage: "trash", role: .destructive) { change { try await $0.run("DELETE", "/api/areas/\(a.id)") } }
                            .labelStyle(.iconOnly).buttonStyle(.borderless)
                    }
                }
                HStack {
                    TextField("New area", text: $name).onSubmit(add)
                    Button("Add", action: add).disabled(name.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
            .navigationTitle("Areas")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }

    private func add() {
        let n = name.trimmingCharacters(in: .whitespaces)
        guard !n.isEmpty else { return }
        name = ""
        change { try await $0.run("POST", "/api/areas", ["name": n]) }
    }
    /// act reads everything again afterwards, the areas with it.
    private func change(_ work: @escaping (FleetClient) async throws -> Void) { fleet.act(work) }
}
