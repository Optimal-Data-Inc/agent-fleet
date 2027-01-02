import SwiftUI
#if os(iOS)
import WidgetKit
#endif

/// The app's frame: tabs on iPhone, a sidebar on the Mac. Same five sections on both.
struct RootView: View {
    @Environment(Fleet.self) private var fleet
    @Environment(\.scenePhase) private var phase
    @State private var selection: String?
    @State private var palette = false
    @State private var section: AppSection = {
        #if DEBUG
        if let t = ProcessInfo.processInfo.environment["FLEET_TAB"].flatMap(AppSection.init) { return t } // sim.sh: open on a tab
        #endif
        return .agents
    }()

    var body: some View {
        @Bindable var fleet = fleet
        Group {
            if fleet.conn == nil || fleet.locked { PairView() } else {
                #if DEBUG
                // sim.sh: FLEET_PAGE opens one of More's screens directly, since nobody is there to tap
                switch ProcessInfo.processInfo.environment["FLEET_PAGE"] {
                case "checklists": NavigationStack { Checklists() }
                case "docs": NavigationStack { DocsSection() }
                case "map": NavigationStack { DocsMap().navigationDestination(for: Doc.self) { NoteView(path: $0.path) } }
                case "history": NavigationStack { HistorySection() }
                case "memory": NavigationStack { OptiSettings() }
                case "settings": NavigationStack { SettingsView() }
                case "reports": NavigationStack { Reports() }
                case "testers": NavigationStack { TestersSection(open: ProcessInfo.processInfo.environment["FLEET_SELECT"] ?? "") } // FLEET_SELECT: a run's folder name, to open it
                #if os(iOS)
                case "widget": WidgetGallery(page: ProcessInfo.processInfo.environment["FLEET_SELECT"] ?? "")
                #endif
                default: shell
                }
                #else
                shell
                #endif
            }
        }
        .tint(.fleetGreen)
        .sheet(isPresented: $palette) { Palette { section = $0 } }
        .sheet(isPresented: $fleet.flow) { FlowView() } // here, not on the agents list: it opens over any tab and over an open agent
        // ⌘K anywhere; on iPhone the magnifier above the agents list
        .background { Button("Search") { palette = true }.keyboardShortcut("k").hidden() }
        // a tap on a widget, Opti on this Mac, or a click on one of its notifications
        .onOpenURL { if let to = Landing($0) { go(to) } }
        .onChange(of: fleet.goTo) { if let s = fleet.goTo { fleet.goTo = nil; if let to = URL(string: "fleet://\(s)").flatMap(Landing.init) { go(to) } } }
        #if os(iOS)
        // keep the widgets and the watch honest while the app is in use; away from it, pushes do (Push.swift)
        .onChange(of: fleet.needsYou) { WidgetCenter.shared.reloadAllTimelines(); WatchBridge.shared.push(fleet.agents) }
        .onChange(of: phase) {
            if phase == .background { WidgetCenter.shared.reloadAllTimelines(); WatchBridge.shared.push(fleet.agents) }
            if phase == .active { takeRoute() }
        }
        // a Control Center button ran while the app was already in front
        .onReceive(NotificationCenter.default.publisher(for: .fleetRoute)) { _ in takeRoute() }
        .task { takeRoute() }
        #endif
        .onChange(of: fleet.search) { if fleet.search { palette = true; fleet.search = false } }
        .onChange(of: phase, initial: true) { if phase == .active { fleet.start() } else if phase == .background { fleet.stop() } }
        .onChange(of: fleet.openAgent, initial: true) {
            if let name = fleet.openAgent { section = .agents; selection = name; fleet.openAgent = nil }
        }
        .onChange(of: fleet.openThread, initial: true) { if fleet.openThread != nil { section = .opti } }
        #if os(iOS)
        .task(id: fleet.conn) { AppDelegate.fleet = fleet; if fleet.conn != nil { await AppDelegate.enable() } }
        #endif
        #if os(macOS) && DEBUG
        .task { if let name = Snapshot.select { selection = name }; await Snapshot.run() }
        #endif
        .alert("Fleet", isPresented: Binding(get: { fleet.toast != nil }, set: { if !$0 { fleet.toast = nil } })) { Button("OK") {} } message: { Text(fleet.toast ?? "") }
    }

    /// Where a link, a widget or a button asked to land. Search or Flow on top of it would hide it.
    private func go(_ to: Landing) {
        palette = false; fleet.flow = to == .flow
        switch to {
        case .agent(let name): fleet.openAgent = name
        case .thread(let id): fleet.openThread = id
        case .flow: fleet.route = "flow"
        case .tab(let tab, let then):
            section = tab; fleet.route = then
            #if os(iOS)
            if tab == .agents { selection = nil } // the list, not the agent still open on top of it
            #endif
        }
    }
    /// A Control Center button leaves its route here before the app comes forward (OpenFleetIntent).
    private func takeRoute() {
        guard let r = UserDefaults.standard.string(forKey: "fleet.route") else { return }
        UserDefaults.standard.removeObject(forKey: "fleet.route")
        if let to = URL(string: "fleet://\(r)").flatMap(Landing.init) { go(to) }
    }

    private var agents: some View {
        #if os(iOS)
        // ponytail: a plain stack on iPhone. A collapsed split view re-hosts the open agent whenever its row moves
        // between sections (Finished → Working on send), which cancelled the chat's loading and left a spinner.
        NavigationStack {
            AgentsList(selection: $selection)
                .navigationDestination(item: $selection) { AgentDetail(name: $0).id($0) }
        }
        #else
        ListDetail {
            AgentsList(selection: $selection)
        } detail: {
            if let selection { AgentDetail(name: selection).id(selection) } else { ContentUnavailableView("Pick an agent", systemImage: "rectangle.stack") }
        }
        #endif
    }

    /// Tabs along the bottom on iPhone, the same five as a sidebar on the Mac.
    private var shell: some View {
        TabView(selection: $section) {
            Tab("Agents", systemImage: "rectangle.stack", value: AppSection.agents) { agents }.badge(fleet.needsYou)
            Tab("Ideas", systemImage: "lightbulb", value: AppSection.ideas) { IdeasSection() }
            Tab("Opti", systemImage: "mic.fill", value: AppSection.opti) { OptiSection() }
            Tab("Team", systemImage: "person.2", value: AppSection.team) { TeamSection() }
            Tab("More", systemImage: "ellipsis", value: AppSection.more) { MoreSection() }
        }
        #if os(macOS)
        .tabViewStyle(.sidebarAdaptable)
        #endif
    }
}

/// Checklists inside More: pick one, its steps push on.
struct Checklists: View {
    @State private var scope: IdeaScope?
    var body: some View {
        IdeasHome(selection: $scope, checklistsOnly: true)
            .navigationDestination(item: $scope) { IdeaItems(scope: $0) }
    }
}

/// Everything that isn't a daily tab.
struct MoreSection: View {
    @State private var terminal = false
    @State private var path = NavigationPath()
    @Environment(Fleet.self) private var fleet
    @Environment(\.openURL) private var openURL
    var body: some View {
        NavigationStack(path: $path) {
            List {
                // by value, like the links inside these pages: a view link here put the page back on top of whatever
                // value link it then pushed (tap a tester run, see the Testers list again, Back to reach the run)
                NavigationLink(value: MorePage.checklists) { Label("Checklists", systemImage: "checklist") }
                NavigationLink(value: MorePage.docs) { Label("Docs", systemImage: "doc.text") }
                NavigationLink(value: MorePage.history) { Label("History", systemImage: "clock") }
                NavigationLink(value: MorePage.reports) { Label("Reports", systemImage: "exclamationmark.bubble") }
                NavigationLink(value: MorePage.testers) { Label("Testers", systemImage: "iphone") }
                NavigationLink(value: MorePage.tools) { Label("Tools", systemImage: "hand.tap") }
                NavigationLink(value: MorePage.opti) { Label("Opti's memory and routines", systemImage: "brain") }
                NavigationLink(value: MorePage.settings) { Label("Settings", systemImage: "gearshape") }
                Button { terminal = true } label: { Label("Terminal", systemImage: "terminal") } // a plain shell on the Mac; the server makes the "terminal" session
                Button { // the old web dashboard, for anything the app lacks; a one-time code signs the browser in
                    Task {
                        struct Code: Decodable { let code: String }
                        guard let base = fleet.conn?.base, let c: Code = try? await fleet.client?.post("/api/pair") else { return }
                        openURL(base.appending(queryItems: [URLQueryItem(name: "pair", value: c.code)]))
                    }
                } label: { Label("Open the web version", systemImage: "safari") }
            }
            .navigationTitle("More")
            .navigationDestination(for: MorePage.self) { $0.page }
            .onChange(of: fleet.route, initial: true) { if let page = fleet.route.flatMap(MorePage.init) { fleet.route = nil; path = NavigationPath([page]) } }
            #if os(iOS)
            .fullScreenCover(isPresented: $terminal) { FullTerminal(name: "terminal") }
            #else
            .sheet(isPresented: $terminal) { FullTerminal(name: "terminal").frame(minWidth: 900, minHeight: 560) }
            #endif
        }
    }
}

/// Where a fleet:// link lands. `then` is left in Fleet.route for that tab's screen to act on.
enum Landing: Equatable {
    case agent(String), thread(Int), flow, tab(AppSection, then: String? = nil)

    init?(_ url: URL) {
        guard url.scheme == "fleet" else { return nil }
        let host = url.host() ?? "", rest = Array(url.pathComponents.dropFirst())
        switch (host, rest.first) {
        case ("agent", let name?): self = .agent(name)
        case ("flow", _): self = .flow
        case ("opti", "thread"?): self = rest.dropFirst().first.flatMap { Int($0) }.map { .thread($0) } ?? .tab(.opti)
        case ("opti", nil): self = .tab(.opti, then: "opti") // starts listening; opti/chat only opens the tab
        case ("note", _): self = .tab(.ideas, then: "note")
        case ("new", _): self = .tab(.agents, then: "new")
        case ("team", _?): self = .tab(.team, then: ([host] + rest).joined(separator: "/"))
        default: self = MorePage(rawValue: host) != nil ? .tab(.more, then: host) : .tab(AppSection(rawValue: host) ?? .agents)
        }
    }
}

/// The raw values are also their fleet:// links.
enum MorePage: String {
    case checklists, docs, map, history, reports, testers, tools, opti = "memory", settings
    @ViewBuilder var page: some View {
        switch self {
        case .checklists: Checklists()
        case .docs: DocsSection()
        case .map: DocsMap()
        case .history: HistorySection()
        case .reports: Reports()
        case .testers: TestersSection()
        case .tools: ToolsPage()
        case .opti: OptiSettings()
        case .settings: SettingsView()
        }
    }
}

enum AppSection: String, CaseIterable, Identifiable {
    case agents, ideas, opti, team, more
    var id: String { rawValue }
    var title: String { self == .more ? "More" : rawValue.capitalized }
    var icon: String { switch self { case .agents: "rectangle.stack"; case .ideas: "lightbulb"; case .opti: "mic.fill"; case .team: "person.2"; case .more: "ellipsis" } }
}

/// Sections the native app doesn't have yet. They still work in the web version.
struct Soon: View {
    let section: AppSection
    var body: some View {
        ContentUnavailableView("\(section.title) is coming to the app", systemImage: section.icon, description: Text("Until then it's in Fleet on the web, same as before."))
    }
}

struct SettingsView: View {
    @Environment(Fleet.self) private var fleet
    @State private var s: Remote?
    @State private var cwd = ""
    @State private var homePlace = ""
    @State private var docsFolders = ""
    @State private var docsSkip = ""
    @State private var updates: Updates?
    @State private var busy = ""
    @State private var note = ""

    struct Out: Decodable { let until: Double; let reason: String? }
    struct Remote: Decodable {
        var cwd: String; var aiModel: String; let docsFolders: [String]; let docsSkip: [String]; let docsMissing: [String]
        let aiOrder: [String]?; let aiOut: [String: Out?]?
        let macTapMs: Double?; let macPauseMs: Double?; let macThinkMs: Double?; let macSilenceMs: Double?; let macFollowupMs: Double?; let macWake: Bool?; let macRead: Bool?
        let homePlace: String?
    }
    static let providers = [("claude", "Claude"), ("codex", "Codex"), ("cursor", "Cursor")]
    static let abilities = [("calendar", "Calendar", "“What’s on tomorrow?”, and events you approve"), ("reminders", "Reminders", "“What reminders do I have?”, and ones you approve"),
                            ("music", "Spotify", "Play, pause, skip, what’s playing, volume"), ("apps", "Apps and windows", "Open apps, snap windows (also needs Accessibility)"), ("screen", "Your screen", "“What’s on my screen?” (Screen Recording)")]
    @State private var access: [String: String] = [:] // ability → "busy", "✓ Working" or what went wrong
    private func check(_ what: String) async {
        struct R: Decodable { let ok: Bool; let detail: String }
        access[what] = "busy"
        do { let r: R = try await fleet.client!.post("/api/mac/check", ["what": what]); access[what] = r.ok ? "✓ Working" : r.detail } catch { access[what] = error.localizedDescription }
    }
    struct Updates: Decodable {
        struct Tool: Decodable, Identifiable { var id: String { tool }; let tool: String; let current: String; let latest: String }
        let at: Double; let tools: [Tool]
    }
    /// A version counts as newer when its numbers compare higher (behind() in server/updates.ts).
    static func newer(_ t: Updates.Tool) -> Bool { t.latest.compare(t.current, options: .numeric) == .orderedDescending }

    private func save(_ patch: [String: Any], _ what: String) {
        guard let client = fleet.client else { return }
        Task {
            do { try await client.run("PATCH", "/api/settings", patch); note = "\(what) saved"; await load(); try? await Task.sleep(for: .seconds(1.5)); note = "" } catch { fleet.toast = error.localizedDescription }
        }
    }
    private func load() async {
        guard let client = fleet.client else { return }
        if let r: Remote = try? await client.get("/api/settings") { s = r; cwd = r.cwd; homePlace = r.homePlace ?? ""; docsFolders = r.docsFolders.joined(separator: "\n"); docsSkip = r.docsSkip.joined(separator: "\n") }
        updates = try? await client.get("/api/updates")
    }
    private func lines(_ t: String) -> [String] { t.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty } }

    var body: some View {
        Form {
            UsageSection()
            Section("This device") {
                LabeledContent("Mac", value: fleet.conn?.base.host() ?? "Not paired")
                LabeledContent("Status", value: fleet.stale ? "Can't reach your Mac" : "Connected")
                #if os(iOS)
                Button("Send a test notification") { fleet.act { try await $0.run("POST", "/api/push/test") } }
                Button("Unpair this iPhone", role: .destructive) { fleet.unpair() }
                #endif
            }
            #if os(macOS)
            PhonePairing()
            #endif
            if let s {
                Section {
                    FormField("Folder new agents start in", text: $cwd).autocorrectionDisabled().onSubmit { save(["cwd": cwd], "Folder") }
                    Picker("Model for the smart features", selection: Binding(get: { s.aiModel }, set: { save(["ai_model": $0], "Model") })) { Text("Haiku").tag("haiku"); Text("Sonnet").tag("sonnet"); Text("Opus").tag("opus") }
                } header: { Text("Agents") } footer: { Text("Improve prompt, Suggest model, sorting and ranking use this model.") }
                Section {
                    FormField("One folder per line", text: $docsFolders, axis: .vertical).lineLimit(2...8).font(.footnote.monospaced()).autocorrectionDisabled()
                    FormField("Subfolders to leave out, one per line", text: $docsSkip, axis: .vertical).lineLimit(1...8).font(.footnote.monospaced()).autocorrectionDisabled()
                    Button("Save docs folders") { save(["docs_folders": lines(docsFolders), "docs_skip": lines(docsSkip)], "Docs folders") }
                    if !s.docsMissing.isEmpty { Text("Missing: \(s.docsMissing.joined(separator: ", "))").font(.footnote).foregroundStyle(Color.fleetAmber) }
                } header: { Text("Docs folders") }
            }
            if s?.homePlace != nil {
                Section { FormField("Home place", text: $homePlace).onSubmit { save(["home_place": homePlace], "Home place") } } footer: { Text("The city Opti gives the weather for when you don’t name one, such as “Columbus, Ohio”. Only the city and its rough coordinates go to the weather service, open-meteo.com.") }
            }
            if let s, let order = s.aiOrder {
                Section {
                    ForEach(Array(order.enumerated()), id: \.element) { i, p in
                        HStack {
                            Text("\(i + 1). \(Self.providers.first { $0.0 == p }?.1 ?? p)")
                            if let out = s.aiOut?[p] ?? nil { Text("out until \(Date(timeIntervalSince1970: out.until / 1000).formatted(date: .omitted, time: .shortened))").font(.caption).foregroundStyle(Color.fleetAmber) }
                            Spacer()
                            Button("Up", systemImage: "arrow.up") { var o = order; o.swapAt(i, i - 1); save(["ai_order": o], "AI order") }.disabled(i == 0)
                            Button("Down", systemImage: "arrow.down") { var o = order; o.swapAt(i, i + 1); save(["ai_order": o], "AI order") }.disabled(i == order.count - 1)
                            Button("Turn off", systemImage: "minus.circle") { save(["ai_order": order.filter { $0 != p }], "AI order") }.disabled(order.count == 1)
                        }.labelStyle(.iconOnly).buttonStyle(.borderless)
                    }
                    ForEach(Self.providers.filter { !order.contains($0.0) }, id: \.0) { p in
                        Button("Use \(p.1) too") { save(["ai_order": order + [p.0]], "AI order") }
                    }
                } header: { Text("AI order") } footer: { Text("Who answers Opti, Team, shared links and the other smart features, top first. When one is out of usage, logged out or not installed, the next one answers.") }
                if let tap = s.macTapMs, let pause = s.macPauseMs, let think = s.macThinkMs, let silence = s.macSilenceMs {
                    Section {
                        if let wake = s.macWake { Toggle("Listen for “Hey Opti”", isOn: Binding(get: { wake }, set: { save(["mac_wake": $0], "Hey Opti") })) }
                        if let read = s.macRead { Toggle("Read drafts and waiting agents out loud", isOn: Binding(get: { read }, set: { save(["mac_read": $0], "Reading out loud") })) }
                        Stepper("Tap: \(Int(tap)) ms", value: Binding(get: { tap }, set: { save(["mac_tap_ms": $0], "Tap") }), in: 100...1000, step: 50)
                        Stepper("Pause: \(pause / 1000, specifier: "%.1f") s", value: Binding(get: { pause }, set: { save(["mac_pause_ms": $0], "Pause") }), in: 500...10000, step: 500)
                        Stepper("Thinking: \(Int(think / 1000)) s", value: Binding(get: { think }, set: { save(["mac_think_ms": $0], "Thinking") }), in: 0...30000, step: 1000)
                        Stepper("Ceiling: \(Int(silence / 1000)) s", value: Binding(get: { silence }, set: { save(["mac_silence_ms": $0], "Ceiling") }), in: 2000...60000, step: 1000)
                        if let follow = s.macFollowupMs { Stepper("Follow-up: \(Int(follow / 1000)) s", value: Binding(get: { follow }, set: { save(["mac_followup_ms": $0], "Follow-up") }), in: 2000...60000, step: 1000) }
                    } header: { Text("Opti on Mac") } footer: { Text("Hold ⌃⌥Space to talk, tap it or say “Hey Opti” for a conversation. Your Mac listens for the phrase and sends nothing until it hears it; mute it from the menu bar. Pause: silence that ends your turn. Thinking: extra wait when you trail off on a word like “and”. Ceiling: send anyway after this long. Follow-up: after “Hey Opti” and after each answer, how long you have to start talking without saying it again; she answers only if it is for her. Reading out loud, on any device: your message to an agent before you say “send”, and what each agent in Flow needs; off, they are only on screen and “read it” reads one.") }
                }
            }
            Section {
                ForEach(Self.abilities, id: \.0) { what, label, desc in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(label).fontWeight(.semibold)
                            Text(desc).font(.caption).foregroundStyle(.secondary)
                            if let st = access[what], st != "busy" { Text(st).font(.caption).foregroundStyle(st.hasPrefix("✓") ? Color.fleetGreen : .red) }
                        }
                        Spacer()
                        Button(access[what] == "busy" ? "Checking…" : "Check") { Task { await check(what) } }.disabled(access[what] == "busy").buttonStyle(.bordered).controlSize(.small)
                    }
                }
                Button("Set up all") { Task { for a in Self.abilities { await check(a.0) } } }
            } header: { Text("Mac access") } footer: { Text("Opti can use these on your Mac, from your phone too. Run the checks while you're at the Mac: each one asks macOS once, and you click Allow.") }
            Section {
                if let updates {
                    ForEach(updates.tools) { t in
                        HStack {
                            Text(["claude": "Claude Code", "codex": "Codex", "copilot": "Copilot", "cursor": "Cursor"][t.tool] ?? t.tool).fontWeight(.semibold)
                            Text(Self.newer(t) ? "\(t.current) → \(t.latest)" : "\(t.current) · up to date").font(.footnote).foregroundStyle(.secondary)
                            Spacer()
                            if Self.newer(t) { Button(busy == t.tool ? "Updating…" : "Update") { tools(post: "/api/updates/\(t.tool)", mark: t.tool) }.disabled(!busy.isEmpty) }
                        }
                    }
                    if updates.tools.isEmpty { Text(updates.at == 0 ? "Not checked yet." : "Nothing installed with Homebrew or npm to keep current.").font(.footnote).foregroundStyle(.secondary) }
                }
                Button(busy == "check" ? "Checking…" : "Check now") { tools(post: nil, mark: "check") }.disabled(!busy.isEmpty)
            } header: { Text("Agent tools") } footer: { Text("Agents already running keep their version until you start new ones.") }
            if !note.isEmpty { Section { Text(note).foregroundStyle(Color.fleetGreen) } }
        }
        .formStyle(.grouped)
        .navigationTitle("Settings")
        .task { await load() }
    }

    private func tools(post: String?, mark: String) {
        guard let client = fleet.client else { return }
        busy = mark
        Task {
            do {
                if let post { updates = try await client.post(post) as Updates } else { updates = try await client.get("/api/updates?check=1") as Updates }
            } catch { fleet.toast = error.localizedDescription }
            busy = ""
        }
    }
}

#if os(macOS)
import CoreImage.CIFilterBuiltins

/// The code an iPhone scans to pair: this Mac's tailnet address and the access key.
struct PhonePairing: View {
    @Environment(Fleet.self) private var fleet
    @State private var link: String?
    @State private var shown = false
    var body: some View {
        Section {
            if shown, let link, let image = Self.qr(link) {
                Image(nsImage: image).interpolation(.none).resizable().frame(width: 200, height: 200).frame(maxWidth: .infinity)
                Text("Scan it with the Fleet app on your iPhone. It works once, for 10 minutes.").font(.footnote).foregroundStyle(.secondary)
                Button("Hide") { shown = false }
            } else if shown {
                Text("Tailscale isn't running on this Mac, so there's no address for the phone to use. Start Tailscale, then run fleet dash install.").font(.footnote)
            } else {
                Button("Show the pairing code for an iPhone") {
                    Task {
                        struct Code: Decodable { let code: String }
                        link = nil
                        if let host = Pairing.tailnetHost(), let c: Code = try? await fleet.client?.post("/api/pair") { link = "https://\(host)/?pair=\(c.code)" }
                        shown = true
                    }
                }
            }
        } header: { Text("Pair an iPhone") }
    }
    static func qr(_ text: String) -> NSImage? {
        let f = CIFilter.qrCodeGenerator()
        f.message = Data(text.utf8)
        guard let out = f.outputImage?.transformed(by: .init(scaleX: 8, y: 8)) else { return nil }
        let rep = NSCIImageRep(ciImage: out)
        let image = NSImage(size: rep.size)
        image.addRepresentation(rep)
        return image
    }
}

/// On the Mac there is nothing to pair: Fleet's own config has the key. This shows only when Fleet isn't set up.
struct PairView: View {
    var body: some View {
        ContentUnavailableView("Fleet isn't set up on this Mac", systemImage: "desktopcomputer", description: Text("Run fleet dash install in a terminal, then open this app again."))
    }
}
#endif
