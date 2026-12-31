import Foundation

// The server's shapes, field for field from dashboard/web/src/api.ts. Decoded with convertFromSnakeCase.

enum Status: String, Codable, CaseIterable {
    case needsYou = "needs_you", working, waiting, ready, done, crashed, unknown
    init(from decoder: Decoder) throws { self = Status(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .unknown }
}

struct QuickReply: Codable, Hashable { let key: String; let label: String }
struct AskOption: Codable, Hashable { let label: String; let description: String? }
struct Question: Codable, Hashable { let question: String; let header: String?; let multiSelect: Bool?; let options: [AskOption] }
struct Ask: Codable, Hashable { let id: String; let kind: String; let questions: [Question]; let plan: String }
struct Queued: Codable, Hashable, Identifiable { let id: Int; let text: String }
/// A key the agent asked for (fleet secret ask): pasted into a box on its page, saved on the Mac, never shown in the chat.
struct KeyAsk: Codable, Hashable { let name: String; let why: String }

/// A command that needs the Mac password (fleet sudo): shown on the agent's page with a password box.
struct SudoAsk: Codable, Hashable { let id: String; let why: String; let command: String }

/// A small screen the agent opened for you (fleet tool open). Answered: it only offers Keep.
struct ToolAsk: Codable, Hashable { let id: String; let name: String; let why: String; let count: Int; let started: Bool; let answered: Bool; let kept: Bool }

/// Opti's helpers at work, and each conversation's newest report from one (a message id).
struct OptiLive: Decodable { let helpers: [Agent]; let reports: [String: Int] }

struct Agent: Codable, Hashable, Identifiable {
    var id: String { name }
    let name: String
    let controllable: Bool
    let tool: String
    let pid: Int?
    let cwd: String
    let task: String
    let ageS: Int
    let sessionId: String
    let status: Status
    /// When it entered this status (ms): tells one question from the next.
    let statusSince: Double
    let quickReplies: [QuickReply]
    let lastLine: String
    let message: String
    let exit: String
    let mode: String
    let workingLine: String
    let ask: Ask?
    let key: String
    let folderId: Int?
    let queued: [Queued]
    var subagents: [Subagent]? = nil // older servers leave it out
    var keyAsk: KeyAsk? = nil
    var sudoAsk: SudoAsk? = nil
    var toolAsk: ToolAsk? = nil
    var project: String? = nil // a label: the sub-project it is in, or the project when that isn't the open one
    var place: String? = nil // where it is, always (Spot.id); "" for no project, nil from an older server
    var helper: Bool? = nil // one of Opti's own

    /// "↳ 1 running: Fix search · 2 done", or "" without subagents (subagentLine() in the web's components.tsx).
    var subagentLine: String {
        let subs = subagents ?? [], on = subs.filter(\.running), done = subs.count - on.count
        if subs.isEmpty { return "" }
        let running = on.isEmpty ? "" : "\(on.count) running: " + on.map { $0.description.isEmpty ? $0.type : $0.description }.joined(separator: " · ")
        return "↳ " + [running, done > 0 ? "\(done) done" : ""].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// One line saying what it's doing or asking (activity() in the web's components.tsx).
    var activity: String {
        if let s = sudoAsk { return "Needs your Mac password: \(s.why)" }
        if let t = toolAsk, !t.answered { return "\(t.count > 0 ? "\(t.count) to answer" : "Needs your answers"): \(t.why)" }
        if !message.isEmpty { return message }
        if status == .crashed { return "Crashed · \(exit)" }
        if status == .waiting { return workingLine.isEmpty ? "Waiting on a background job" : workingLine }
        let t = task.replacingOccurrences(of: #"^\[[a-z]+\]\s*"#, with: "", options: .regularExpression)
        return t.isEmpty ? lastLine : t
    }
    var age: String { ageS == 0 ? "" : ageS < 60 ? "now" : ageS < 3600 ? "\(ageS / 60)m" : ageS < 86400 ? "\(ageS / 3600)h" : "\(ageS / 86400)d" }
    var hasChat: Bool { (tool == "claude" || tool == "codex") && !sessionId.isEmpty }
    var canPause: Bool { controllable && pid != nil && !sessionId.isEmpty }
    var folderName: String { cwd.split(separator: "/").last.map(String.init) ?? "~" }
    var toolLabel: String { ["claude": "Claude", "codex": "Codex", "cursor": "Cursor", "copilot": "Copilot", "agy": "Antigravity"][tool] ?? tool }
}

struct Subagent: Codable, Hashable, Identifiable {
    var id: String? = nil // older servers leave it out; then there's no conversation to open
    let description: String; let type: String; let running: Bool; let updated: Double
    var title: String { description.isEmpty ? type : description }
}

struct Project: Codable, Hashable, Identifiable { let id: Int; let name: String; let folder: String; var color: String? = nil }
/// Part of a project, open on its own: its notes and agents only.
struct SubProject: Codable, Hashable, Identifiable { let id: Int; let projectId: Int; let name: String; var areas: [String]? = nil; var color: String? = nil }
/// Somewhere a note can live: a whole project, or one part of it.
struct Spot: Identifiable, Hashable {
    let project: Int, sub: Int?, name: String
    var color = ""
    var id: String { sub.map { "sub:\($0)" } ?? "\(project)" }
    var label: String { sub == nil ? name : "      \(name)" }
    static func all(_ projects: [Project], _ subs: [SubProject]) -> [Spot] {
        projects.flatMap { p in [Spot(project: p.id, sub: nil, name: p.name, color: p.color ?? "")] + subs.filter { $0.projectId == p.id }.map { Spot(project: p.id, sub: $0.id, name: $0.name, color: $0.color ?? "") } }
    }
    /// Where a note of the open project is: its area decides the part.
    static func of(area: String?, project: Int?, _ subs: [SubProject]) -> String {
        subs.first { $0.projectId == project && ($0.areas ?? []).contains(area ?? "") }.map { "sub:\($0.id)" } ?? "\(project ?? 0)"
    }
}
/// The agent list by project: what needs you first, then a heading per project or part (projectGroups() in the web's groups.ts).
struct AgentGroup: Identifiable {
    let id: String, title: String, color: String, agents: [Agent]
    /// Nil when there is nothing to tell apart: the list then goes by status.
    static func byProject(_ agents: [Agent], _ spots: [Spot]) -> [AgentGroup]? {
        let needs: [Status] = [.needsYou, .crashed], mine = agents.filter(\.controllable), rest = mine.filter { !needs.contains($0.status) }
        guard rest.contains(where: { $0.project != nil && $0.place != nil }) else { return nil }
        func sorted(_ xs: [Agent]) -> [Agent] { Status.allCases.flatMap { s in xs.filter { $0.status == s } } }
        let known = Set(spots.map(\.id))
        let groups = [AgentGroup(id: "needs", title: "Needs you", color: "", agents: sorted(mine.filter { needs.contains($0.status) })),
                      AgentGroup(id: "", title: "No project", color: "", agents: sorted(rest.filter { !known.contains($0.place ?? "") }))]
            + spots.map { s in AgentGroup(id: s.id, title: s.name, color: s.color, agents: sorted(rest.filter { $0.place == s.id })) }
        return groups.filter { !$0.agents.isEmpty }
    }
}
struct Projects: Codable { let projects: [Project]; let current: Int?; var subs: [SubProject]? = nil; var sub: Int? = nil; var all: Bool? = nil } // older servers have no subs
struct Folder: Codable, Hashable, Identifiable { let id: Int; let name: String; let color: String; let position: Int }
struct Paused: Codable, Hashable, Identifiable { let id: Int; let name: String; let tool: String; let sessionId: String; let cwd: String; let pausedAt: Int; let resumeAt: Int? }
struct LeftMessage: Codable, Hashable, Identifiable { let id: Int; let agent: String; let text: String; let at: Int }
struct Profile: Codable, Hashable, Identifiable {
    var id: String { name }
    let name: String; let tool: String; let model: String?; let effort: String?; let args: String?; let cwd: String?; let isDefault: Int
}
struct Message: Codable, Hashable { let role: String; let text: String }
struct ChatStatus: Codable, Hashable { let model: String; let effort: String; let context: Int; let window: Int }
struct Transcript: Codable { let version: String; let same: Bool?; let messages: [Message]?; let status: ChatStatus? }
struct RepoChanges: Codable, Hashable {
    struct File: Codable, Hashable { let status: String; let path: String }
    struct Commit: Codable, Hashable { let hash: String; let subject: String; let pushed: Bool }
    let repo: String; let branch: String; let files: [File]; let commits: [Commit]; let unpushed: Int
}
struct Route: Codable {
    struct Alt: Codable { let tool: String; let model: String; let why: String }
    let tool: String; let model: String; let effort: String; let why: String; let alternative: Alt?
}
struct Improved: Codable { let prompt: String; let changes: [String]; let questions: [String] }
struct Started: Codable { let name: String }
struct Peek: Codable { let lines: [String] }

// MARK: Ideas

struct IdeaList: Codable, Hashable, Identifiable {
    let id: Int; let name: String; let color: String; let kind: String; let section: String?
    let open: Int; let done: Int; let unsorted: Int
    var projects: [Int]? = nil // whose it is, when every project is open: a name can be in several
    /// Whether a note can go in it: a note stays in its own project.
    func takes(_ i: Idea) -> Bool { projects.map { ps in i.projectId.map(ps.contains) ?? true } ?? true }
}

struct Idea: Codable, Hashable, Identifiable {
    let id: Int; let list: String; let text: String; let notes: String; let done: Int; let createdAt: Int
    let position: Double?; let `repeat`: String?; let nextDue: Int?; let agent: String?; let agentStatus: String?
    let suggestion: String?; let priority: Int; let why: String?; let area: String?
    var projectId: Int? = nil
    var place: String? = nil // the project or part it is in (Spot.id)
    var origin: String? = nil // who it came from (Origins); nil is a note of yours
    var isHeading: Bool { text.hasPrefix("## ") }
    var isDone: Bool { done != 0 }
    /// "Every Monday", "Monthly on the 3rd" (repeatLabel in the web's ideas.tsx).
    var repeatLabel: String {
        guard let rule = `repeat`, !rule.isEmpty else { return "" }
        let parts = rule.split(separator: ":"), n = parts.count > 1 ? Int(parts[1]) ?? 0 : 0
        switch parts[0] {
        case "daily": return "Every day"
        case "weekly": return "Every \(Calendar.current.weekdaySymbols[min(max(n, 0), 6)])"
        case "monthly": return "Monthly on the \(n)\((n % 10 > 3 || (11...13).contains(n)) ? "th" : ["th", "st", "nd", "rd"][n % 10])"
        default: return "Every \(n) days"
        }
    }
}

struct Area: Codable, Hashable, Identifiable { let id: Int; let name: String; let color: String; var projectId: Int? = nil }
/// Which part of the work a note belongs to: the open project's areas, set by the store each time it reads them.
enum Areas {
    static var all: [(name: String, color: UInt32)] = []
    static func color(_ name: String?) -> UInt32? { all.first { $0.name == name }?.color }
}

/// Who a note came from (ORIGINS in the web's areas.ts).
enum Origins {
    static let all: [(name: String, title: String, color: UInt32)] = [
        ("Me", "From me", 0xffd60a), ("Real tester", "Real testers", 0x30d158), ("Virtual tester", "Virtual testers", 0xbf5af2), ("Agent", "Agents", 0x8e8e93),
    ]
    static func color(_ name: String?) -> UInt32 { all.first { $0.name == name }?.color ?? 0x8e8e93 }
    /// Who a note is from: its tag, or you when it has none.
    static func of(_ i: Idea) -> String { all.contains { $0.name == i.origin } ? i.origin! : "Me" }
    /// Notes split by who they came from, in that order; nil when none is tagged, so an ordinary list stays flat.
    static func groups(_ items: [Idea]) -> [(name: String, title: String, color: UInt32, items: [Idea])]? {
        guard items.contains(where: { $0.origin != nil }) else { return nil }
        return all.map { o in (o.name, o.title, o.color, items.filter { of($0) == o.name }) }.filter { !$0.items.isEmpty }
    }
}

// MARK: Team

struct RoleRun: Codable, Hashable, Identifiable { let id: Int; let startedAt: Int; let finishedAt: Int?; let status: String; let brief: String; let error: String; let cost: Double }
struct Role: Codable, Hashable, Identifiable {
    var id: String { name }
    var name: String; var title: String; var prompt: String; var schedule: String; var at: String; var model: String; var budget: Double
    var see: String; var areas: String; var tools: String; var cwd: String; var writeDir: String; var gitCommit: Int; var memory: String; var enabled: Int
    var nextRun: Int?; var kind: String; var board: String
    var questions: Int = 0; var tasks: Int = 0; var cards: Int = 0; var running: Bool = false; var last: RoleRun?

    /// "Every Monday at 07:00", in words (scheduleText in the web's team.tsx).
    var scheduleText: String {
        if enabled == 0 { return "Paused" }
        let parts = schedule.split(separator: ":").map(String.init), kind = parts.first ?? "", n = parts.count > 1 ? Int(parts[1]) ?? 0 : 0
        if kind.isEmpty { return "Only when you run it" }
        if kind == "hours" { return "Every \(n == 1 ? "hour" : "\(n) hours")" }
        let day = kind == "daily" ? "Every day" : kind == "weekly" ? "Every \(Calendar.current.weekdaySymbols[min(max(n, 0), 6)])"
            : kind == "monthly" ? "Monthly on the \(n)\((n % 10 > 3 || n / 10 == 1) ? "th" : ["th", "st", "nd", "rd"][n % 10])" : "Every \(n) days"
        return "\(day) at \(at)"
    }
    static let blank = Role(name: "", title: "", prompt: "", schedule: "daily", at: "07:00", model: "sonnet", budget: 1, see: "ideas,agents", areas: "", tools: "", cwd: "", writeDir: "", gitCommit: 0, memory: "", enabled: 1, nextRun: nil, kind: "custom", board: "")
}
struct RoleItem: Codable, Hashable, Identifiable {
    let id: Int; let role: String; let kind: String; let text: String; let detail: String; let answer: String; let data: String
    let status: String; let seen: Int; let createdAt: Int; let closedAt: Int?
    var proposal: Proposal { (try? FleetClient.decoder.decode(Proposal.self, from: Data(data.utf8))) ?? Proposal(type: "", ids: [], keep: nil, text: nil, prompt: nil, agent: nil) }
}
struct Proposal: Codable, Hashable { let type: String; let ids: [Int]; let keep: Int?; let text: String?; let prompt: String?; let agent: String? }
struct RoleNote: Codable, Hashable { let id: Int; let text: String; let list: String; let area: String?; let done: Int }
struct RolePage: Codable { let role: Role; let items: [RoleItem]; let runs: [RoleRun]; let notes: [String: RoleNote] }
struct ClerkBoard: Codable {
    struct Deadline: Codable, Hashable { let title: String; let due: String?; let form: String?; let source: String?; let status: String; let note: String? }
    struct InFlight: Codable, Hashable { let title: String; let nextStep: String?; let waitingOn: String? }
    struct Cpa: Codable, Hashable { let question: String; let why: String?; let answer: String? }
    struct Fact: Codable, Hashable { let fact: String; let value: String }
    var deadlines: [Deadline]?; var inflight: [InFlight]?; var cpa: [Cpa]?; var facts: [Fact]?
}
struct Share: Codable, Hashable, Identifiable {
    let id: Int; let url: String; let status: String; let error: String; let title: String; let verdict: String; let createdAt: Int; let done: Int?; let video: Bool?
    var state: String {
        status == "watching" ? "Watching…" : status == "thinking" ? "Thinking…" : status == "error" ? "Didn't finish: \(error)"
            : "\(["worth doing": "✅", "maybe": "🤔", "skip": "⛔", "just a note": "📝"][verdict] ?? "") \(verdict)"
    }
}
struct ShareMessage: Codable, Hashable, Identifiable { let id: Int; let who: String; let text: String; let at: Int }
struct SharePage: Codable { let share: Share; let messages: [ShareMessage] }
struct TextFile: Codable { let path: String; let rel: String; let text: String; let mtime: Double }

func when(_ s: Int) -> String { Date(timeIntervalSince1970: TimeInterval(s)).formatted(.dateTime.weekday().month().day().hour().minute()) }
