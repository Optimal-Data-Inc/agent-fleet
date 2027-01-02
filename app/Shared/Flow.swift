import SwiftUI

/// Flow: answer several agents in a row. Tick the ones in the round; Fleet shows one that is waiting for you, and
/// moves to the next as soon as your reply sets it working. It loops until you close it.
struct FlowView: View {
    @Environment(Fleet.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    @AppStorage("flow.round") private var saved = "" // the last round's names, one per line
    @State private var round: Set<String> = []
    @State private var started = false
    @State private var current: String?
    @State private var skipped: Set<String> = []

    private var agents: [Agent] { fleet.agents.filter(\.controllable) }
    /// In the round and waiting for you.
    private var waiting: [String] { Self.waiting(agents.filter { round.contains($0.name) }) }

    var body: some View {
        NavigationStack {
            Group {
                if !started { picker }
                else if let current { AgentDetail(name: current).id(current) }
                else { ContentUnavailableView("Nobody in the round is waiting for you", systemImage: "checkmark.circle", description: Text("The next one to ask or finish opens here on its own.")) }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
                if started {
                    ToolbarItemGroup(placement: .primaryAction) {
                        if current != nil {
                            Button("Skip", systemImage: "forward") { if let current { skipped.insert(current) }; next() }
                            Button("Remove from the round", systemImage: "minus.circle") { if let current { round.remove(current) }; next() }
                        }
                        Text("\(waiting.count) waiting").font(.footnote).foregroundStyle(.secondary).monospacedDigit()
                    }
                } else {
                    ToolbarItem(placement: .confirmationAction) { Button("Start") { saved = round.sorted().joined(separator: "\n"); started = true; next() }.disabled(round.isEmpty) }
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 900, minHeight: 560) // a Mac sheet fits its content, and a bare List asks for no height
        #endif
        .interactiveDismissDisabled(started)
        .onAppear { round = Self.round(saved: saved, agents) }
        // fleet://flow or Opti: straight into the round, once the agents are here. With nobody to put in it, the picker stays
        .task(id: fleet.route == "flow" && fleet.loaded) {
            guard fleet.route == "flow", fleet.loaded else { return }
            fleet.route = nil
            if round.isEmpty { round = Self.round(saved: saved, agents) } // the app was still starting when this opened
            if !started, !round.isEmpty { started = true; next() }
        }
        // your reply set it working (or it ended): on to the next
        .onChange(of: waiting) { if started, current == nil || !waiting.contains(current!) { next() } }
    }

    private var picker: some View {
        List(agents) { a in
            Button { if round.contains(a.name) { round.remove(a.name) } else { round.insert(a.name) } } label: {
                HStack {
                    Image(systemName: round.contains(a.name) ? "checkmark.circle.fill" : "circle").foregroundStyle(round.contains(a.name) ? Color.accentColor : .secondary)
                    VStack(alignment: .leading) { Text(a.name); Text(a.status == .needsYou ? "Needs you" : a.status.rawValue.capitalized).font(.caption).foregroundStyle(.secondary) }
                }
            }.foregroundStyle(.primary)
        }
        .navigationTitle("Flow: pick the round")
    }

    /// The round to offer: the last one's agents that still run, else everyone waiting.
    static func round(saved: String, _ agents: [Agent]) -> Set<String> {
        let last = Set(saved.split(separator: "\n").map(String.init)).intersection(agents.map(\.name))
        return last.isEmpty ? Set(waiting(agents)) : last
    }

    private func next() { (current, skipped) = Self.pick(waiting: waiting, skipped: skipped, current: current) }

    /// The ones with a question (or a crash) first, then the ones that finished their turn: done usually means the
    /// next message is yours. One that exited can't be answered, so it is left out.
    static func waiting(_ agents: [Agent]) -> [String] {
        (agents.filter { $0.status == .needsYou || $0.status == .crashed } + agents.filter { $0.status == .done && $0.pid != nil }).map(\.name)
    }

    /// The next one waiting that you have not skipped this lap; when every waiting one was skipped, a new lap starts.
    /// With nobody else waiting you stay on the one you are on, if it still is.
    static func pick(waiting: [String], skipped: Set<String>, current: String?) -> (String?, Set<String>) {
        var skipped = skipped, left = waiting.filter { !skipped.contains($0) && $0 != current }
        if left.isEmpty && !skipped.isEmpty { skipped = []; left = waiting.filter { $0 != current } }
        return (left.first ?? current.flatMap { waiting.contains($0) ? $0 : nil }, skipped)
    }
}
