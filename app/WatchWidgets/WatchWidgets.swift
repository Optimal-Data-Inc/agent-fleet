import SwiftUI
import WidgetKit

// Watch-face complications and the Smart Stack: how many agents need you, and who. They can't ask anyone anything; they
// draw the list the Watch app last saved (WatchStore), and the app redraws them whenever the iPhone sends a new one.

struct ComplicationEntry: TimelineEntry {
    let date: Date
    /// nil until the Watch app has heard from the iPhone once, or when what it heard is too old to trust.
    let snap: WatchSnapshot?
}

struct ComplicationProvider: TimelineProvider {
    private func load() -> ComplicationEntry {
        let s = WatchStore.load()
        return ComplicationEntry(date: .now, snap: s.flatMap { Date.now.timeIntervalSince($0.at) < 12 * 3600 ? $0 : nil })
    }
    func placeholder(in context: Context) -> ComplicationEntry { ComplicationEntry(date: .now, snap: .sample) }
    func getSnapshot(in context: Context, completion: @escaping (ComplicationEntry) -> Void) { completion(context.isPreview ? ComplicationEntry(date: .now, snap: .sample) : load()) }
    func getTimeline(in context: Context, completion: @escaping (Timeline<ComplicationEntry>) -> Void) {
        completion(Timeline(entries: [load()], policy: .after(.now.addingTimeInterval(30 * 60)))) // and whenever the app reloads it
    }
}

struct ComplicationView: View {
    @Environment(\.widgetFamily) private var family
    let entry: ComplicationEntry

    var body: some View {
        let snap = entry.snap, needs = snap?.needs ?? [], count = snap == nil ? "–" : "\(needs.count)"
        Group {
            switch family {
            case .accessoryInline: Label(snap == nil ? "Open Fleet" : needs.count == 1 ? "\(needs[0].name) needs you" : needs.isEmpty ? snap!.workingText : snap!.summary, systemImage: "rectangle.stack")
            case .accessoryCorner:
                Text(count).font(.title2.weight(.bold)).foregroundStyle(needs.isEmpty ? Color.fleetGreen : Color.fleetAmber).widgetCurvesContent()
                    .widgetLabel(snap == nil ? "Open Fleet" : needs.isEmpty ? snap!.workingText : needs.count == 1 ? needs[0].name : "need you")
            case .accessoryRectangular:
                VStack(alignment: .leading, spacing: 1) {
                    Label(snap?.summary ?? "Open Fleet", systemImage: "rectangle.stack.fill").font(.headline).foregroundStyle(needs.isEmpty ? Color.fleetGreen : Color.fleetAmber).widgetAccentable()
                    if let a = needs.first { Text(a.name).font(.caption.weight(.semibold)).lineLimit(1); Text(a.line).font(.caption).lineLimit(1) }
                    else if let snap { Text(snap.workingText).font(.caption); if let w = snap.working.first { Text(w.name).font(.caption).foregroundStyle(.secondary).lineLimit(1) } }
                    else { Text("on the watch once").font(.caption).foregroundStyle(.secondary) }
                }.frame(maxWidth: .infinity, alignment: .leading)
            default: // circular: the ring fills as agents wait on you
                Gauge(value: Double(min(needs.count, 4)), in: 0...4) { Image(systemName: "rectangle.stack.fill") } currentValueLabel: { Text(count).font(.title3.weight(.bold)) }
                    .gaugeStyle(.accessoryCircular).tint(needs.isEmpty ? Color.fleetGreen : Color.fleetAmber)
            }
        }
        .widgetURL(needs.count == 1 ? needs[0].url : URL(string: "fleet://agents"))
        .containerBackground(.background, for: .widget)
    }
}

@main
struct FleetComplication: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "FleetWatchNeedsYou", provider: ComplicationProvider()) { ComplicationView(entry: $0) }
            .configurationDisplayName("Needs you")
            .description("How many agents are waiting on you, and who.")
            .supportedFamilies([.accessoryCircular, .accessoryCorner, .accessoryRectangular, .accessoryInline])
    }
}
