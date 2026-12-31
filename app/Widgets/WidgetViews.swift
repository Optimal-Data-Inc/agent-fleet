import AppIntents
import SwiftUI
import WidgetKit

// Home and lock screen widgets. Four of them: Needs you (answer from the widget), Agents (everything running),
// To-dos (a list you pick, tick things off) and Shortcuts (Opti, a new agent, a new note).
// They read the app's saved pairing through the app's keychain group, as the share extension does.
// This file and WidgetIntents.swift are also in the app, so sim.sh can show the widgets (FLEET_PAGE=widget).

/// Just the fields a widget shows; the app's full Agent model stays out of this target.
struct WidgetAgent: Decodable, Hashable {
    struct Reply: Decodable, Hashable { let key: String; let label: String }
    let name: String; let controllable: Bool; let status: String; let statusSince: Double
    let message: String; let task: String; let lastLine: String; let workingLine: String; let quickReplies: [Reply]; let ageS: Int

    init(name: String, status: String, message: String = "", workingLine: String = "", replies: [Reply] = [], ageS: Int = 0) {
        self.name = name; controllable = true; self.status = status; statusSince = 0; self.message = message; task = ""; lastLine = ""
        self.workingLine = workingLine; quickReplies = replies; self.ageS = ageS
    }

    var needsYou: Bool { controllable && (status == "needs_you" || status == "crashed") }
    var working: Bool { controllable && (status == "working" || status == "waiting") }
    var finished: Bool { controllable && (status == "done" || status == "ready") }
    var line: String {
        if !message.isEmpty { return message }
        if status == "crashed" { return "Crashed" }
        if working, !workingLine.isEmpty { return workingLine }
        let t = task.replacingOccurrences(of: #"^\[[a-z]+\]\s*"#, with: "", options: .regularExpression)
        return t.isEmpty ? lastLine : t
    }
    var color: Color { status == "crashed" ? .red : needsYou ? wAmber : working ? wGreen : finished ? wBlue : .gray }
    var age: String { ageS < 60 ? "" : ageS < 3600 ? "\(ageS / 60)m" : ageS < 86400 ? "\(ageS / 3600)h" : "\(ageS / 86400)d" }
    var url: URL { URL(string: "fleet://agent/\(FleetClient.enc(name))")! }
}

let wGreen = Color(red: 0x22 / 255, green: 0xc5 / 255, blue: 0x5e / 255)
let wAmber = Color(red: 0xf5 / 255, green: 0x9e / 255, blue: 0x0b / 255)
let wBlue = Color(red: 0x60 / 255, green: 0xa5 / 255, blue: 0xfa / 255)

struct FleetEntry: TimelineEntry {
    enum State { case ok, unpaired, unreachable }
    let date: Date
    var state = State.ok
    var agents: [WidgetAgent] = []
    /// The Mac didn't answer, so this is what it said last time.
    var stale = false

    var needs: [WidgetAgent] { agents.filter(\.needsYou) }
    var working: [WidgetAgent] { agents.filter(\.working) }
    var finished: [WidgetAgent] { agents.filter(\.finished) }
    /// Needs you first, then working, then finished: the order every list shows.
    var ordered: [WidgetAgent] { needs + working + finished }
    var problem: String? { state == .unpaired ? "Open Fleet to pair" : state == .unreachable ? "Can't reach your Mac" : nil }
    var summary: String { needs.isEmpty ? "All clear" : needs.count == 1 ? "1 needs you" : "\(needs.count) need you" }
    var workingText: String { working.isEmpty ? "Nothing running" : "\(working.count) working" }

    static let sample = FleetEntry(date: .now, agents: [
        WidgetAgent(name: "shopping-search", status: "needs_you", message: "Run the search migration now?", replies: [.init(key: "1", label: "Yes"), .init(key: "2", label: "No")], ageS: 2400),
        WidgetAgent(name: "meal-plans", status: "needs_you", message: "Which layout do you want for the week view?", ageS: 5400),
        WidgetAgent(name: "watch-app", status: "working", workingLine: "Editing FleetWatchApp.swift", ageS: 900),
        WidgetAgent(name: "nightly-run", status: "waiting", workingLine: "Waiting on: importer run", ageS: 7300),
        WidgetAgent(name: "clerk", status: "done", message: "", ageS: 12000),
    ])
    static let quiet = FleetEntry(date: .now, agents: [WidgetAgent(name: "watch-app", status: "working", workingLine: "Editing FleetWatchApp.swift", ageS: 900)])

    /// Ask the Mac. When it doesn't answer, the last list it gave (up to six hours old), marked stale.
    static func load() async -> FleetEntry {
        guard let conn = Pairing.load() else { return FleetEntry(date: .now, state: .unpaired) }
        let client = FleetClient(conn: conn), store = UserDefaults.standard
        if let data = try? await client.data(client.request("GET", "/api/agents")), let agents = try? FleetClient.decoder.decode([WidgetAgent].self, from: data) {
            store.set(data, forKey: "widget.agents"); store.set(Date.now.timeIntervalSince1970, forKey: "widget.agents.at")
            return FleetEntry(date: .now, agents: agents)
        }
        let at = store.double(forKey: "widget.agents.at")
        guard Date.now.timeIntervalSince1970 - at < 6 * 3600, let data = store.data(forKey: "widget.agents"),
              let agents = try? FleetClient.decoder.decode([WidgetAgent].self, from: data) else { return FleetEntry(date: .now, state: .unreachable) }
        return FleetEntry(date: Date(timeIntervalSince1970: at), agents: agents, stale: true)
    }
}

/// Sending a one-tap answer from outside the app: a notification, a widget, the watch.
enum FleetAnswer {
    /// Send the key only if the agent is still asking the question that was on screen. nil when it went through.
    static func send(agent: String, key: String, since: Double?) async -> String? {
        guard let conn = Pairing.load() else { return "This iPhone isn't paired any more. Open Fleet to pair it." }
        let client = FleetClient(conn: conn)
        do {
            let agents: [WidgetAgent] = try await client.get("/api/agents")
            guard let a = agents.first(where: { $0.name == agent }), a.status == "needs_you", since == nil || a.statusSince == since else {
                return "That question has moved on, so nothing was sent. Open Fleet to see where it is."
            }
            try await client.run("POST", "/api/agents/\(FleetClient.enc(agent))/send", ["key": key])
            return nil
        } catch { return "Your answer didn't reach the Mac: \(error.localizedDescription) Open Fleet to answer." }
    }
}

// MARK: Pieces

private struct Header: View {
    let entry: FleetEntry
    var title: String?
    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "rectangle.stack.fill").foregroundStyle(wGreen).widgetAccentable()
            Text(entry.problem ?? title ?? entry.summary).font(.subheadline.weight(.semibold)).foregroundStyle(entry.needs.isEmpty || title != nil ? Color.primary : wAmber).lineLimit(1)
            Spacer(minLength: 4)
            if entry.problem == nil {
                if entry.stale { Image(systemName: "wifi.slash").font(.caption2).foregroundStyle(.secondary); Text(entry.date, style: .time).font(.caption2).foregroundStyle(.secondary) }
                else if title == nil { Text(entry.workingText).font(.caption).foregroundStyle(.secondary) }
            }
        }
    }
}

/// One agent on one or two lines: a dot for its status, its name, what it's doing or asking.
private struct AgentRow: View {
    let a: WidgetAgent
    var lines = 1
    var body: some View {
        Link(destination: a.url) {
            HStack(alignment: .firstTextBaseline, spacing: 7) {
                Circle().fill(a.color).frame(width: 7, height: 7).alignmentGuide(.firstTextBaseline) { $0[.bottom] + 2 }
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 4) {
                        Text(a.name).font(.footnote.weight(.semibold)).foregroundStyle(Color.primary).lineLimit(1)
                        Spacer(minLength: 2)
                        Text(a.age).font(.caption2).foregroundStyle(Color.secondary.opacity(0.7))
                    }
                    Text(a.line.isEmpty ? (a.finished ? "Finished" : "Running") : a.line).font(.caption).foregroundStyle(Color.secondary).lineLimit(lines) // Color.secondary: inside a Link, plain .secondary is a faded tint
                }
            }.frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// The agent's own answers as buttons. A tap sends the key without opening the app.
private struct ReplyButtons: View {
    let a: WidgetAgent
    var max = 2
    var body: some View {
        HStack(spacing: 6) {
            ForEach(Array(a.quickReplies.prefix(max).enumerated()), id: \.offset) { i, r in
                Button(intent: AnswerAgentIntent(agent: a.name, key: r.key, since: a.statusSince)) {
                    Text(r.label).font(.caption.weight(.semibold)).lineLimit(1).frame(maxWidth: 96).foregroundStyle(i == 0 ? Color.white : Color.primary)
                }
                .buttonStyle(.borderedProminent).buttonBorderShape(.capsule).controlSize(.small)
                .tint(i == 0 ? wGreen : Color.gray.opacity(0.28))
            }
        }
    }
}

// MARK: Needs you

struct FleetWidgetView: View {
    @Environment(\.widgetFamily) private var envFamily
    let entry: FleetEntry
    /// Set only by the app's preview page; a real widget takes the family it was placed as.
    var family: WidgetFamily?

    var body: some View {
        let needs = entry.needs
        Group {
            switch family ?? envFamily {
            case .accessoryInline: Label(entry.problem ?? (needs.count == 1 ? "\(needs[0].name) needs you" : entry.needs.isEmpty ? entry.workingText : entry.summary), systemImage: "rectangle.stack")
            case .accessoryCircular:
                // the ring fills as agents wait on you; the number is how many
                Gauge(value: Double(min(needs.count, 4)), in: 0...4) { Image(systemName: "rectangle.stack.fill") } currentValueLabel: {
                    Text(entry.problem == nil ? "\(needs.count)" : "–").font(.title2.weight(.bold))
                }.gaugeStyle(.accessoryCircular)
            case .accessoryRectangular:
                VStack(alignment: .leading, spacing: 1) {
                    Label(entry.problem ?? entry.summary, systemImage: "rectangle.stack.fill").font(.headline).widgetAccentable()
                    if let a = needs.first { Text(a.name).font(.caption.weight(.semibold)); Text(a.line).font(.caption).lineLimit(1) }
                    else if entry.problem == nil { Text(entry.workingText).font(.caption); if let w = entry.working.first { Text(w.name).font(.caption).foregroundStyle(.secondary) } }
                }.frame(maxWidth: .infinity, alignment: .leading)
            case .systemSmall:
                VStack(alignment: .leading, spacing: 3) {
                    HStack { Image(systemName: "rectangle.stack.fill").foregroundStyle(wGreen).widgetAccentable(); Spacer(); if entry.stale { Image(systemName: "wifi.slash").font(.caption2).foregroundStyle(.secondary) } }
                    Spacer(minLength: 0)
                    if let problem = entry.problem { Text(problem).font(.subheadline.weight(.semibold)).foregroundStyle(.secondary) }
                    else if needs.count == 1 {
                        Text(needs[0].name).font(.subheadline.weight(.bold)).foregroundStyle(wAmber).lineLimit(1)
                        Text(needs[0].line).font(.caption).lineLimit(3)
                        if !needs[0].quickReplies.isEmpty { ReplyButtons(a: needs[0]).padding(.top, 2) }
                    } else if needs.isEmpty {
                        Image(systemName: "checkmark.circle.fill").font(.title).foregroundStyle(wGreen)
                        Text("All clear").font(.headline)
                        Text(entry.workingText).font(.caption).foregroundStyle(.secondary)
                    } else {
                        Text("\(needs.count)").font(.system(size: 44, weight: .bold, design: .rounded)).foregroundStyle(wAmber)
                        Text("need you").font(.subheadline.weight(.semibold))
                        Text(needs.map(\.name).joined(separator: ", ")).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
            default:
                let large = (family ?? envFamily) == .systemLarge
                let asking = Array(needs.prefix(large ? 3 : 2))
                VStack(alignment: .leading, spacing: large ? 9 : 6) {
                    Header(entry: entry)
                    ForEach(asking, id: \.name) { a in
                        if large {
                            VStack(alignment: .leading, spacing: 4) { AgentRow(a: a, lines: 3); if !a.quickReplies.isEmpty { ReplyButtons(a: a, max: 3).padding(.leading, 14) } }
                        } else {
                            HStack(spacing: 8) { AgentRow(a: a, lines: asking.count == 1 ? 3 : 1); if !a.quickReplies.isEmpty { ReplyButtons(a: a) } }
                        }
                    }
                    if entry.problem == nil {
                        // room left over goes to what's running, so the widget is never an empty box
                        let room = large ? 7 - asking.count * 2 : (asking.isEmpty ? 3 : asking.count == 1 ? 1 : 0)
                        if needs.count > asking.count { Text("+ \(needs.count - asking.count) more waiting on you").font(.caption).foregroundStyle(wAmber) }
                        else { ForEach(Array((entry.working + entry.finished).prefix(max(room, 0))), id: \.name) { AgentRow(a: $0) } }
                        if entry.agents.filter(\.controllable).isEmpty { Text("Agents that ask you something show up here.").font(.caption).foregroundStyle(.secondary) }
                    }
                    Spacer(minLength: 0)
                }
            }
        }
        .widgetURL(needs.count == 1 ? needs[0].url : URL(string: "fleet://agents"))
        .containerBackground(.background, for: .widget)
    }
}

// MARK: Agents

/// Everything running, not only what's asking: the dashboard at a glance.
struct AgentsWidgetView: View {
    @Environment(\.widgetFamily) private var envFamily
    let entry: FleetEntry
    var family: WidgetFamily?

    private func stat(_ n: Int, _ label: String, _ color: Color) -> some View {
        HStack(spacing: 6) {
            Text("\(n)").font(.system(.title3, design: .rounded).weight(.bold)).foregroundStyle(n == 0 ? Color.secondary : color).frame(minWidth: 22, alignment: .leading)
            Text(label).font(.caption.weight(.medium)).foregroundStyle(n == 0 ? .secondary : .primary)
        }
    }

    var body: some View {
        Group {
            if (family ?? envFamily) == .systemSmall {
                VStack(alignment: .leading, spacing: 4) {
                    HStack { Image(systemName: "rectangle.stack.fill").foregroundStyle(wGreen).widgetAccentable(); Text("Fleet").font(.subheadline.weight(.semibold)); Spacer(); if entry.stale { Image(systemName: "wifi.slash").font(.caption2).foregroundStyle(.secondary) } }
                    Spacer(minLength: 0)
                    if let problem = entry.problem { Text(problem).font(.subheadline.weight(.semibold)).foregroundStyle(.secondary) } else {
                        stat(entry.needs.count, entry.needs.count == 1 ? "needs you" : "need you", wAmber)
                        stat(entry.working.count, "working", wGreen)
                        stat(entry.finished.count, "finished", wBlue)
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
            } else {
                let large = (family ?? envFamily) == .systemLarge
                let rows = Array(entry.ordered.prefix(large ? 8 : 3))
                VStack(alignment: .leading, spacing: 6) {
                    Header(entry: entry, title: entry.problem == nil ? "\(entry.needs.count) need you · \(entry.working.count) working · \(entry.finished.count) finished" : nil)
                    ForEach(rows, id: \.name) { AgentRow(a: $0, lines: large && rows.count <= 5 ? 2 : 1) }
                    if rows.isEmpty && entry.problem == nil { Text("No agents are running. Start one from the Shortcuts widget or the app.").font(.caption).foregroundStyle(.secondary) }
                    if entry.ordered.count > rows.count { Text("+ \(entry.ordered.count - rows.count) more").font(.caption2).foregroundStyle(.secondary) }
                    Spacer(minLength: 0)
                }
            }
        }
        .widgetURL(URL(string: "fleet://agents"))
        .containerBackground(.background, for: .widget)
    }
}

// MARK: To-dos

struct WidgetTodo: Decodable, Hashable { let id: Int; let text: String; let done: Int }

struct TodoEntry: TimelineEntry {
    let date: Date
    var title = "Priority"
    var items: [WidgetTodo] = []
    var problem: String?
    static let sample = TodoEntry(date: .now, title: "Priority", items: [
        WidgetTodo(id: 1, text: "Invite the first five pilot testers", done: 0), WidgetTodo(id: 2, text: "Pick a Fleet logo", done: 0),
        WidgetTodo(id: 3, text: "Reply to the accountant about the filing", done: 0), WidgetTodo(id: 4, text: "Check the import after tonight's run", done: 0),
        WidgetTodo(id: 5, text: "Record the meal planning demo", done: 0),
    ])

    /// The open items of one list, or the prioritized ones when no list is picked. Headings in a checklist are skipped.
    static func load(list: String?) async -> TodoEntry {
        let title = list.flatMap { $0.isEmpty || $0 == "Priority" ? nil : $0 } ?? "Priority"
        guard let conn = Pairing.load() else { return TodoEntry(date: .now, title: title, problem: "Open Fleet to pair") }
        let client = FleetClient(conn: conn)
        func fetch(_ query: String) async -> [WidgetTodo]? { try? await client.get("/api/ideas?\(query)") }
        guard var items = await fetch(title == "Priority" ? "priority=1" : "list=\(FleetClient.enc(title))&open=1") else { return TodoEntry(date: .now, title: title, problem: "Can't reach your Mac") }
        // nothing ranked yet: every open note, rather than an empty widget
        if title == "Priority", items.isEmpty, let all = await fetch("open=1") { items = all; return TodoEntry(date: .now, title: "Open notes", items: items.filter { $0.done == 0 && !$0.text.hasPrefix("## ") }) }
        return TodoEntry(date: .now, title: title, items: items.filter { $0.done == 0 && !$0.text.hasPrefix("## ") })
    }
}

struct TodosWidgetView: View {
    @Environment(\.widgetFamily) private var envFamily
    let entry: TodoEntry
    var family: WidgetFamily?

    var body: some View {
        let f = family ?? envFamily, rows = Array(entry.items.prefix(f == .systemLarge ? 9 : f == .systemSmall ? 3 : 4))
        VStack(alignment: .leading, spacing: f == .systemSmall ? 5 : 6) {
            HStack(spacing: 6) {
                Image(systemName: "checklist").foregroundStyle(wGreen).widgetAccentable()
                Text(entry.title).font(.subheadline.weight(.semibold)).lineLimit(1)
                Spacer(minLength: 4)
                if entry.problem == nil { Text("\(entry.items.count)").font(.caption.weight(.semibold)).foregroundStyle(.secondary) }
            }
            if let problem = entry.problem { Text(problem).font(.caption).foregroundStyle(.secondary) }
            else if rows.isEmpty { Text("Nothing open here.").font(.caption).foregroundStyle(.secondary) }
            ForEach(rows, id: \.id) { t in
                HStack(alignment: .firstTextBaseline, spacing: 7) {
                    // tick it off right here; the widget reloads without it
                    Button(intent: CompleteTodoIntent(id: t.id)) { Image(systemName: "circle").font(.footnote.weight(.semibold)).foregroundStyle(wGreen) }.buttonStyle(.plain)
                    Text(t.text).font(.caption).lineLimit(f == .systemSmall ? 2 : 1)
                }
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .widgetURL(URL(string: "fleet://ideas"))
        .containerBackground(.background, for: .widget)
    }
}

// MARK: Shortcuts

/// Nothing to load: three ways into the app that skip the tapping around.
struct ShortcutsWidgetView: View {
    @Environment(\.widgetFamily) private var envFamily
    var family: WidgetFamily?

    private func tile(_ title: String, _ icon: String, _ route: String, _ color: Color) -> some View {
        Link(destination: URL(string: "fleet://\(route)")!) {
            VStack(spacing: 6) {
                Image(systemName: icon).font(.title2.weight(.semibold)).foregroundStyle(color).widgetAccentable()
                Text(title).font(.caption.weight(.semibold)).foregroundStyle(Color.primary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(color.opacity(0.14), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        }
    }

    var body: some View {
        Group {
            switch family ?? envFamily {
            case .accessoryCircular: ZStack { AccessoryWidgetBackground(); Image(systemName: "mic.fill").font(.title2) }
            case .systemSmall:
                VStack(spacing: 8) {
                    Image(systemName: "mic.fill").font(.system(size: 40, weight: .semibold)).foregroundStyle(wGreen).widgetAccentable()
                    Text("Talk to Opti").font(.subheadline.weight(.semibold))
                }.frame(maxWidth: .infinity, maxHeight: .infinity)
            default:
                HStack(spacing: 10) {
                    tile("Opti", "mic.fill", "opti", wGreen)
                    tile("New agent", "plus.rectangle.on.rectangle", "new", wBlue)
                    tile("New note", "square.and.pencil", "note", wAmber)
                }
            }
        }
        .widgetURL(URL(string: "fleet://opti"))
        .containerBackground(.background, for: .widget)
    }
}
