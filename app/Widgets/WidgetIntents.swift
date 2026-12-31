import AppIntents
import SwiftUI
import WidgetKit

// What a tap on a widget or a Control Center button does. In the app as well as the widget extension: a button that
// opens the app runs there.

/// A reply button on the Needs you widget. Only while the phone is unlocked: a Yes can approve what an agent is about to do.
struct AnswerAgentIntent: AppIntent {
    static let title: LocalizedStringResource = "Answer an agent"
    static let isDiscoverable = false
    static let authenticationPolicy = IntentAuthenticationPolicy.requiresAuthentication
    @Parameter(title: "Agent") var agent: String
    @Parameter(title: "Key") var key: String
    @Parameter(title: "Asked at") var since: Double
    init() {}
    init(agent: String, key: String, since: Double) { self.agent = agent; self.key = key; self.since = since }

    func perform() async throws -> some IntentResult {
        // a question that has moved on gets nothing sent; either way the widget reloads and shows where things are
        if await FleetAnswer.send(agent: agent, key: key, since: since == 0 ? nil : since) == nil { try? await Task.sleep(for: .seconds(2)) } // the Mac looks at its agents every 2 s
        WidgetCenter.shared.reloadAllTimelines()
        return .result()
    }
}

/// The circle in front of a to-do.
struct CompleteTodoIntent: AppIntent {
    static let title: LocalizedStringResource = "Tick off a to-do"
    static let isDiscoverable = false
    @Parameter(title: "To-do") var id: Int
    init() {}
    init(id: Int) { self.id = id }

    func perform() async throws -> some IntentResult {
        if let conn = Pairing.load() { try? await FleetClient(conn: conn).run("PATCH", "/api/ideas/\(id)", ["done": true]) }
        return .result()
    }
}

/// Which list the To-dos widget shows (press and hold the widget, Edit Widget).
struct TodoListIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "To-dos"
    static let description = IntentDescription("Pick the list this widget shows.")
    @Parameter(title: "List", optionsProvider: Lists()) var list: String?

    struct Lists: DynamicOptionsProvider {
        struct Row: Decodable { let name: String }
        func results() async throws -> [String] {
            guard let conn = Pairing.load() else { return ["Priority"] }
            let rows: [Row] = (try? await FleetClient(conn: conn).get("/api/lists")) ?? []
            return ["Priority"] + rows.map(\.name)
        }
    }
}

/// Open the app on one thing: "opti" starts listening, "new" is a new agent, "note" a new note. The app reads the
/// route when it comes forward (Root.swift).
struct OpenFleetIntent: AppIntent {
    static let title: LocalizedStringResource = "Open Fleet"
    static let isDiscoverable = false
    static let openAppWhenRun = true
    @Parameter(title: "Where") var route: String
    init() {}
    init(route: String) { self.route = route }

    @MainActor func perform() async throws -> some IntentResult {
        UserDefaults.standard.set(route, forKey: "fleet.route")
        NotificationCenter.default.post(name: .fleetRoute, object: nil)
        return .result()
    }
}
extension Notification.Name { static let fleetRoute = Notification.Name("fleet.route") }

// Control Center, the lock screen's corner buttons and the Action button.

struct OptiControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "org.optimaldata.fleet.control.opti") {
            ControlWidgetButton(action: OpenFleetIntent(route: "opti")) { Label("Talk to Opti", systemImage: "mic.fill") }
        }.displayName("Talk to Opti").description("Opens Fleet with Opti listening.")
    }
}
struct NoteControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "org.optimaldata.fleet.control.note") {
            ControlWidgetButton(action: OpenFleetIntent(route: "note")) { Label("New note", systemImage: "square.and.pencil") }
        }.displayName("New note").description("Opens Fleet on a blank note.")
    }
}
struct AgentControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "org.optimaldata.fleet.control.agent") {
            ControlWidgetButton(action: OpenFleetIntent(route: "new")) { Label("New agent", systemImage: "plus.rectangle.on.rectangle") }
        }.displayName("New agent").description("Opens Fleet ready to start an agent.")
    }
}
