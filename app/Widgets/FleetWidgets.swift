import SwiftUI
import WidgetKit

// The four widgets and three Control Center buttons, as iOS lists them. Views are in WidgetViews.swift.

struct FleetProvider: TimelineProvider {
    func placeholder(in context: Context) -> FleetEntry { .sample }
    func getSnapshot(in context: Context, completion: @escaping (FleetEntry) -> Void) {
        if context.isPreview { completion(.sample) } else { Task { completion(await FleetEntry.load()) } }
    }
    func getTimeline(in context: Context, completion: @escaping (Timeline<FleetEntry>) -> Void) {
        // iOS decides how often this really runs. What keeps the widgets current is the app: it reloads them when a push
        // arrives (a new question, or the Mac's silent "something was answered"), and whenever it is opened or closed.
        Task {
            let e = await FleetEntry.load()
            completion(Timeline(entries: [e], policy: .after(.now.addingTimeInterval(e.needs.isEmpty && e.working.isEmpty ? 15 * 60 : 5 * 60))))
        }
    }
}

struct TodoProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> TodoEntry { .sample }
    func snapshot(for configuration: TodoListIntent, in context: Context) async -> TodoEntry { context.isPreview ? .sample : await TodoEntry.load(list: configuration.list) }
    func timeline(for configuration: TodoListIntent, in context: Context) async -> Timeline<TodoEntry> {
        Timeline(entries: [await TodoEntry.load(list: configuration.list)], policy: .after(.now.addingTimeInterval(30 * 60)))
    }
}

struct ShortcutsEntry: TimelineEntry { let date = Date.now }
struct ShortcutsProvider: TimelineProvider {
    func placeholder(in context: Context) -> ShortcutsEntry { ShortcutsEntry() }
    func getSnapshot(in context: Context, completion: @escaping (ShortcutsEntry) -> Void) { completion(ShortcutsEntry()) }
    func getTimeline(in context: Context, completion: @escaping (Timeline<ShortcutsEntry>) -> Void) { completion(Timeline(entries: [ShortcutsEntry()], policy: .never)) }
}

struct NeedsYouWidget: Widget {
    var body: some WidgetConfiguration {
        // "FleetNeedsYou" is the kind since build 266: changing it would drop the widget from the home screen
        StaticConfiguration(kind: "FleetNeedsYou", provider: FleetProvider()) { FleetWidgetView(entry: $0) }
            .configurationDisplayName("Needs you")
            .description("Agents waiting on you and what they're asking. Answer yes or no right from the widget.")
            .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryInline, .accessoryCircular, .accessoryRectangular])
    }
}

struct AgentsWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "FleetAgents", provider: FleetProvider()) { AgentsWidgetView(entry: $0) }
            .configurationDisplayName("Agents")
            .description("Every agent: what's asking, what's working and what has finished.")
            .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

struct TodosWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "FleetTodos", intent: TodoListIntent.self, provider: TodoProvider()) { TodosWidgetView(entry: $0) }
            .configurationDisplayName("To-dos")
            .description("Your priorities or any list. Tap a circle to tick something off.")
            .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

struct ShortcutsWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "FleetShortcuts", provider: ShortcutsProvider()) { _ in ShortcutsWidgetView() }
            .configurationDisplayName("Shortcuts")
            .description("Talk to Opti, start an agent or jot a note in one tap.")
            .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular])
    }
}

@main
struct FleetWidgets: WidgetBundle {
    var body: some Widget {
        NeedsYouWidget()
        AgentsWidget()
        TodosWidget()
        ShortcutsWidget()
        OptiControl()
        NoteControl()
        AgentControl()
    }
}
