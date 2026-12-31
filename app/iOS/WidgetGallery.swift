#if DEBUG
import SwiftUI
import WidgetKit

/// The widgets at their real sizes with sample data, for looking at in the simulator: ./sim.sh <page> more widget
/// (pages: needs, large, agents, todos, lock, live). Nobody can add a widget to a simulator's home screen by script.
struct WidgetGallery: View {
    let page: String
    @State private var live: FleetEntry?
    @State private var todos: TodoEntry?
    private func card(_ size: WidgetFamily, @ViewBuilder _ content: () -> some View) -> some View {
        let dims: CGSize = size == .systemSmall ? CGSize(width: 170, height: 170) : size == .systemLarge ? CGSize(width: 364, height: 382) : size == .systemMedium ? CGSize(width: 364, height: 170)
            : size == .accessoryRectangular ? CGSize(width: 172, height: 76) : size == .accessoryCircular ? CGSize(width: 76, height: 76) : CGSize(width: 260, height: 26)
        let lock = dims.height < 100
        return content().padding(lock ? 4 : 16).frame(width: dims.width, height: dims.height)
            .background(lock ? AnyShapeStyle(Color.gray.opacity(0.25)) : AnyShapeStyle(.background), in: RoundedRectangle(cornerRadius: lock ? 14 : 26, style: .continuous))
    }
    var body: some View {
        ScrollView {
            VStack(spacing: 18) {
                switch page {
                case "live": // the real thing: what the widgets would load from the Mac right now
                    if let live, let todos {
                        Text(FleetStatusIntent.sentence(live.agents)).font(.footnote).padding(.horizontal) // what Siri would say
                        card(.systemMedium) { FleetWidgetView(entry: live, family: .systemMedium) }
                        card(.systemMedium) { AgentsWidgetView(entry: live, family: .systemMedium) }
                        card(.systemMedium) { TodosWidgetView(entry: todos, family: .systemMedium) }
                    } else { ProgressView().task { live = await FleetEntry.load(); todos = await TodoEntry.load(list: nil) } }
                case "large":
                    card(.systemLarge) { FleetWidgetView(entry: .sample, family: .systemLarge) }
                    card(.systemLarge) { AgentsWidgetView(entry: .sample, family: .systemLarge) }
                case "agents":
                    HStack(spacing: 18) { card(.systemSmall) { AgentsWidgetView(entry: .sample, family: .systemSmall) }; card(.systemSmall) { ShortcutsWidgetView(family: .systemSmall) } }
                    card(.systemMedium) { AgentsWidgetView(entry: .sample, family: .systemMedium) }
                    card(.systemMedium) { ShortcutsWidgetView(family: .systemMedium) }
                case "todos":
                    HStack(spacing: 18) { card(.systemSmall) { TodosWidgetView(entry: .sample, family: .systemSmall) }; card(.systemSmall) { FleetWidgetView(entry: FleetEntry(date: .now, state: .unreachable), family: .systemSmall) } }
                    card(.systemMedium) { TodosWidgetView(entry: .sample, family: .systemMedium) }
                    card(.systemLarge) { TodosWidgetView(entry: .sample, family: .systemLarge) }
                case "lock":
                    card(.accessoryInline) { FleetWidgetView(entry: .sample, family: .accessoryInline) }
                    HStack(spacing: 18) { card(.accessoryCircular) { FleetWidgetView(entry: .sample, family: .accessoryCircular) }; card(.accessoryCircular) { ShortcutsWidgetView(family: .accessoryCircular) }; card(.accessoryRectangular) { FleetWidgetView(entry: .sample, family: .accessoryRectangular) } }
                    card(.accessoryRectangular) { FleetWidgetView(entry: .quiet, family: .accessoryRectangular) }
                default:
                    HStack(spacing: 18) { card(.systemSmall) { FleetWidgetView(entry: FleetEntry(date: .now, agents: Array(FleetEntry.sample.agents.prefix(1))), family: .systemSmall) }; card(.systemSmall) { FleetWidgetView(entry: .sample, family: .systemSmall) } }
                    HStack(spacing: 18) { card(.systemSmall) { FleetWidgetView(entry: .quiet, family: .systemSmall) }; card(.systemSmall) { FleetWidgetView(entry: FleetEntry(date: .now.addingTimeInterval(-1800), agents: FleetEntry.quiet.agents, stale: true), family: .systemSmall) } }
                    card(.systemMedium) { FleetWidgetView(entry: .sample, family: .systemMedium) }
                    card(.systemMedium) { FleetWidgetView(entry: FleetEntry(date: .now, agents: [FleetEntry.sample.agents[0]] + FleetEntry.sample.agents.dropFirst(2)), family: .systemMedium) }
                    card(.systemMedium) { FleetWidgetView(entry: .quiet, family: .systemMedium) }
                }
            }.padding(.vertical, 20).frame(maxWidth: .infinity)
        }.background(Color.fleetBack)
    }
}
#endif
