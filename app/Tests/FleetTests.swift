import Foundation
import Network
import WebKit
import Testing
import SwiftUI
@testable import Fleet

private func fixture(_ name: String) throws -> Data {
    try Data(contentsOf: #require(Bundle(for: Stub.self).url(forResource: name, withExtension: nil)))
}

@Test func agentsDecodeFromTheServersShape() throws {
    let agents = try FleetClient.decoder.decode([Agent].self, from: fixture("agents.json"))
    let a = try #require(agents.first)
    #expect(a.name == "asker" && a.status == .needsYou && a.pid == nil && a.folderId == nil)
    #expect(a.quickReplies == [QuickReply(key: "1", label: "Yes"), QuickReply(key: "2", label: "No")])
    #expect(a.ask?.questions.first?.options.map(\.label) == ["Old", "New"])
    #expect(a.queued.first?.text == "then push")
    #expect(a.activity == "Apply the meals migration?")
    #expect(a.folderName == "project")
}

@Test func aStatusTheAppDoesNotKnowIsUnknownNotACrash() throws {
    let agents = try FleetClient.decoder.decode([Agent].self, from: fixture("agents.json"))
    #expect(agents[1].status == .unknown)
}

@Test func activityDropsTheTaskTag() throws {
    var raw = try #require(try JSONSerialization.jsonObject(with: fixture("agents.json")) as? [[String: Any]])[0]
    raw["message"] = ""; raw["task"] = "[busy] Fleet Mac and iOS app"
    let a = try FleetClient.decoder.decode(Agent.self, from: JSONSerialization.data(withJSONObject: raw))
    #expect(a.activity == "Fleet Mac and iOS app")
}

@Test func pairingLink() {
    let c = Connection(link: " https://mac.tail1234.ts.net/?key=abc123\n")
    #expect(c?.base.absoluteString == "https://mac.tail1234.ts.net" && c?.key == "abc123")
    #expect(Connection(link: "http://127.0.0.1:7878/?key=k")?.base.absoluteString == "http://127.0.0.1:7878")
    #expect(Connection(link: "https://mac.tail1234.ts.net/") == nil) // no key
    #expect(Connection(link: "https://mac.tail1234.ts.net/?key=") == nil)
    #expect(Connection(link: "fleet") == nil)
    #expect(Connection(link: "ftp://mac/?key=abc") == nil)
}

@Test func requestsCarryTheKeyAndEncodeNames() {
    let client = FleetClient(conn: Connection(base: URL(string: "https://mac.ts.net")!, key: "secret"))
    let r = client.request("POST", "/api/agents/\(FleetClient.enc("a b/c"))/send", json: ["key": "1"])
    #expect(r.value(forHTTPHeaderField: "x-fleet-key") == "secret")
    #expect(r.url?.absoluteString == "https://mac.ts.net/api/agents/a%20b%2Fc/send")
    let ws = client.socket("/ws/pty", ["name": "x"])
    #expect(ws.originalRequest?.url?.scheme == "wss" && ws.originalRequest?.value(forHTTPHeaderField: "x-fleet-key") == "secret")
}

final class Stub: URLProtocol {
    nonisolated(unsafe) static var answer: (Int, String) = (200, "{}")
    nonisolated(unsafe) static var waits: [String: TimeInterval] = [:] // how long each path was given to answer
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.waits[request.url!.path] = request.timeoutInterval
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: Self.answer.0, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(Self.answer.1.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

@Test func serverAnswersBecomeTheRightErrors() async {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [Stub.self]
    let client = FleetClient(conn: Connection(base: URL(string: "https://mac.ts.net")!, key: "k"), session: URLSession(configuration: config))
    Stub.answer = (401, "{}")
    await #expect(throws: FleetError.locked) { try await client.run("GET", "/api/agents") }
    Stub.answer = (409, #"{"error":"already answered"}"#)
    await #expect(throws: FleetError.server("already answered", 409)) { try await client.run("POST", "/api/ask/x/answer") }
    Stub.answer = (502, "<html>bad gateway</html>") // tailscale serve when the dashboard is down
    await #expect(throws: FleetError.unreachable) { try await client.run("GET", "/api/agents") }
    // an AI's answer is waited for longer than the server lets it take (240 s at most); everything else gives up at 20
    Stub.answer = (200, "{}")
    let _: AnyDecodable? = try? await client.post("/api/ideas/rank", timeout: FleetClient.aiTimeout)
    let _: AnyDecodable? = try? await client.post("/api/pair")
    #expect(Stub.waits["/api/ideas/rank"] ?? 0 > 240 && Stub.waits["/api/pair"] == 20)
}

@Test func toolCallsCollapseIntoRuns() {
    let m = [Message(role: "user", text: "hi"), Message(role: "tool", text: "Read · a"), Message(role: "tool", text: "Edit · b"), Message(role: "assistant", text: "done"), Message(role: "tool", text: "Bash · c")]
    let blocks = ChatView.blocks(m)
    #expect(blocks.count == 4)
    if case .tools(_, let run) = blocks[1] { #expect(run.count == 2) } else { Issue.record("second block should be the tool run") }
}

@Test func markdownSplitsCodeListsAndHeadings() {
    let parts = MarkdownText.parts("## Plan\n\nDo this:\n\n- one\n- two\n\n```sh\nnpm test\n```\nAfter.")
    #expect(parts == [.heading("Plan"), .para("Do this:"), .list(["one", "two"]), .code("npm test"), .para("After.")])
    #expect(MarkdownText.parts("**Left**\n- one\n  more\n- two\nEnd") == [.para("**Left**"), .list(["one more", "two"]), .para("End")])
}

@Test func markdownFindsTables() {
    #expect(MarkdownText.parts("Results:\n| Item | Price |\n|:---|---:|\n| Tea | $2 |\n| a \\| b |\nDone.")
        == [.para("Results:"), .table([["Item", "Price"], ["Tea", "$2"], ["a | b", ""]]), .para("Done.")])
    #expect(MarkdownText.parts("a | b\n---") == [.para("a | b\n---")])
}

/// Opens the fixture (a tool that tries every way out, then answers) and counts who reached a server on this Mac.
@MainActor private func escapes(sealed: Bool) async throws -> (hits: Int, answer: String?) {
    final class Hits: @unchecked Sendable { var n = 0 }
    let hits = Hits(), queue = DispatchQueue(label: "hits")
    let server = try NWListener(using: .tcp, on: .any)
    server.newConnectionHandler = { c in hits.n += 1; c.cancel() }
    server.start(queue: queue)
    defer { server.cancel() }
    while server.port == nil || server.port == 0 { try await Task.sleep(for: .milliseconds(20)) }
    var page = String(decoding: try fixture("tool-page.html"), as: UTF8.self).replacingOccurrences(of: "PORT", with: "\(server.port!.rawValue)")
    if !sealed { page = page.replacing(#/<meta http-equiv="Content-Security-Policy"[^>]*>/#, with: "") }
    var answer: String?
    let keeper = ToolWeb.Guard { kind, value in if kind == "answer" { answer = value } }
    let web = ToolWeb.view(page, keeper)
    for _ in 0..<100 where answer == nil { try await Task.sleep(for: .milliseconds(50)) }
    try await Task.sleep(for: .milliseconds(500))
    _ = web
    return (queue.sync { hits.n }, answer)
}

@Test @MainActor func aToolCanAnswerButNotReachTheNetworkOrLeaveItsPage() async throws {
    let sealed = try await escapes(sealed: true)
    #expect(sealed.hits == 0)
    #expect(sealed.answer == #"{"ok":"</b>"}"#)
    #expect(try await escapes(sealed: false).hits > 0) // the same page without its policy does get out, so the check means something
}

@Test func aNotesAreaSaysWhichPartOfTheProjectItIsIn() {
    let subs = [SubProject(id: 7, projectId: 1, name: "Shopping", areas: ["Food"]), SubProject(id: 8, projectId: 2, name: "Other", areas: ["Food"])]
    #expect(Spot.of(area: "Food", project: 1, subs) == "sub:7")
    #expect(Spot.of(area: "Money", project: 1, subs) == "1")
    #expect(Spot.of(area: nil, project: 2, subs) == "2")
}

@Test func aPairingCodeLinkBuysTheKeyOnce() async throws {
    #expect(Connection.pairCode(link: "https://mac.ts.net/?pair=abc123")?.code == "abc123")
    #expect(Connection.pairCode(link: "https://mac.ts.net/?key=abc123") == nil)
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [Stub.self]
    let session = URLSession(configuration: config)
    Stub.answer = (200, #"{"key":"the-key"}"#)
    let conn = try await Connection.from(link: "https://mac.ts.net/?pair=abc123", session: session)
    #expect(conn == Connection(base: URL(string: "https://mac.ts.net")!, key: "the-key"))
    Stub.answer = (403, #"{"error":"that pairing code isn't valid any more; make a new one"}"#)
    await #expect(throws: FleetError.server("that pairing code isn't valid any more; make a new one", 403)) { _ = try await Connection.from(link: "https://mac.ts.net/?pair=abc123", session: session) }
}

@Test func ideasAndListsDecodeFromTheServersShape() throws {
    let ideas = try FleetClient.decoder.decode([Idea].self, from: fixture("ideas.json"))
    #expect(!ideas.isEmpty && ideas.allSatisfy { !$0.text.isEmpty && !$0.list.isEmpty })
    let lists = try FleetClient.decoder.decode([IdeaList].self, from: fixture("lists.json"))
    #expect(lists.contains { $0.name == "Brain Dump" })
}

@Test func notesSplitByWhoTheyCameFromOnlyOnceOneIsTagged() throws {
    func idea(_ id: Int, _ origin: String?) throws -> Idea {
        try FleetClient.decoder.decode(Idea.self, from: JSONSerialization.data(withJSONObject: ["id": id, "list": "L", "text": "t", "notes": "", "done": 0, "created_at": id, "priority": 0, "origin": origin as Any? ?? NSNull()]))
    }
    #expect(Origins.groups([try idea(1, nil)]) == nil)
    let groups = try #require(Origins.groups([try idea(1, "Virtual tester"), try idea(2, nil), try idea(3, "Real tester"), try idea(4, "Stranger")]))
    #expect(groups.map(\.title) == ["From me", "Real testers", "Virtual testers"])
    #expect(groups.map { $0.items.map(\.id) } == [[2, 4], [3], [1]])
}

@Test func reportsFilterByWhoAndSearchNewestFirst() throws {
    func report(_ id: Int, _ origin: String?, _ text: String, notes: String = "") throws -> Idea {
        try FleetClient.decoder.decode(Idea.self, from: JSONSerialization.data(withJSONObject: ["id": id, "list": "L", "text": text, "notes": notes, "done": 0, "created_at": id, "priority": 0, "origin": origin as Any? ?? NSNull()]))
    }
    let all = [try report(1, "Virtual tester", "Eggs show as 12 oz"), try report(2, nil, "Button jumps", notes: "Screen: /eggs"), try report(3, "Virtual tester", "Milk is a half gallon")]
    #expect(ReportItems.shown(all, who: "", query: "").map(\.id) == [3, 2, 1])
    #expect(ReportItems.shown(all, who: "Virtual tester", query: "").map(\.id) == [3, 1])
    #expect(ReportItems.shown(all, who: "Me", query: "").map(\.id) == [2])
    #expect(ReportItems.shown(all, who: "", query: " EGGS ").map(\.id) == [2, 1])
}

@Test func ideaSortsMatchTheWeb() throws {
    func idea(_ id: Int, at: Int, priority: Int = 0, position: Double? = nil) throws -> Idea {
        try FleetClient.decoder.decode(Idea.self, from: JSONSerialization.data(withJSONObject: ["id": id, "list": "L", "text": "t", "notes": "", "done": 0, "created_at": at, "priority": priority, "position": position as Any? ?? NSNull()]))
    }
    let items = [try idea(1, at: 10, position: 3), try idea(2, at: 30, priority: 2, position: 1), try idea(3, at: 20, position: 2)]
    #expect(IdeaItems.sorted(items, by: "newest").map(\.id) == [2, 3, 1])
    #expect(IdeaItems.sorted(items, by: "oldest").map(\.id) == [1, 3, 2])
    #expect(IdeaItems.sorted(items, by: "priority").map(\.id) == [2, 3, 1])
    #expect(IdeaItems.sorted(items, by: "manual").map(\.id) == [2, 3, 1])
}

@Test func repeatLabels() throws {
    func rule(_ r: String) throws -> String {
        try FleetClient.decoder.decode(Idea.self, from: JSONSerialization.data(withJSONObject: ["id": 1, "list": "L", "text": "t", "notes": "", "done": 0, "created_at": 1, "priority": 0, "repeat": r])).repeatLabel
    }
    #expect(try rule("daily") == "Every day")
    #expect(try rule("monthly:3") == "Monthly on the 3rd")
    #expect(try rule("monthly:11") == "Monthly on the 11th")
    #expect(try rule("monthly:22") == "Monthly on the 22nd")
    #expect(try rule("every:7") == "Every 7 days")
}

@Test func usagePace() {
    let w = Usage.Window(label: "Week", pct: 29, resetsAt: nil, pace: 58, today: 29, budget: 26)
    #expect(UsageMeters.paceLine(w) == "Today 29% of 26% budget · 29% under pace")
    #expect(UsageMeters.paceLine(Usage.Window(label: "5 hours", pct: 9, resetsAt: nil, pace: nil, today: nil, budget: nil)) == nil)
}

@Test func planSteps() {
    let p = Plan.of("**Setup:**\n1. Install it\n   run `brew install x`\n2. **Pair** the phone\n\nThat's all.")
    #expect(p.title == "Setup")
    #expect(p.steps == [.init(text: "Install it", notes: "run `brew install x`"), .init(text: "Pair the phone", notes: "")])
    #expect(Plan.of("Just a sentence.").steps.isEmpty)
}

@Test func filePaths() {
    #expect(FilePaths.isPath("app/Shared/Chat.swift:12"))
    #expect(FilePaths.isPath("README.md"))
    #expect(!FilePaths.isPath("2.1.325"))
    #expect(!FilePaths.isPath("git status"))
}

@Test func shellNames() {
    #expect(FullTerminal.next([]) == "terminal")
    #expect(FullTerminal.next(["terminal"]) == "terminal-2")
    #expect(FullTerminal.next(["terminal", "terminal-3"]) == "terminal-2")
    #expect(FullTerminal.shellNo("Fleet-overhaul") == nil)
}

@Test @MainActor func terminalCopyKeepsWrappedLoginLinksWhole() {
    #expect(TermLink.outputText([("Open:", false), ("https://claude.ai/oauth/authorize?", false), ("code=test&state=abc", true), ("", false), ("Code:", false)]) == "Open:\nhttps://claude.ai/oauth/authorize?code=test&state=abc\n\nCode:")
    #expect(TermLink.outputText([]).isEmpty)
    #expect(TermLink.webURL("https://claude.ai/oauth/authorize?code=test") != nil)
    #expect(TermLink.webURL("file:///etc/passwd") == nil)
    #expect(TermLink.webURL("javascript:alert(1)") == nil)
}

@Test @MainActor func terminalCopyReadsTheEmulatedScreen() {
    let link = TermLink()
    let url = "https://claude.ai/oauth/authorize?state=" + String(repeating: "abc123", count: 40)
    let words = String(repeating: "a ", count: 90) + "done"
    link.view.feed(text: url + "\r\n" + words)
    #expect(link.output() == url + "\n" + words)
}

@Test func optiWaitsWhenYouTrailOff() {
    #expect(OptiModel.wait(after: "what is running and", pause: 2, think: 8) == 10)
    #expect(OptiModel.wait(after: "What is running?", pause: 2, think: 8) == 2)
    #expect(OptiModel.wait(after: "set the volume to 50", pause: 2, think: 8) == 2)
}

@Test func optiKnowsWhetherYourMessageGotThere() throws {
    let p = try FleetClient.decoder.decode(OptiModel.Progress.self, from: Data(#"{"messages":[{"who":"you","text":"first"},{"who":"bot","text":"ok"},{"who":"you","text":"call the IRS"}],"working":"thinking"}"#.utf8))
    #expect(p.working == "thinking")
    #expect(p.has("call the IRS"))
    #expect(!p.has("first")) // an older message, already answered
    #expect(!OptiModel.Progress(messages: [], working: nil).has("hi"))
}

@Test func optiTellsYourVoiceFromHers() {
    let hers = "Three agents are running. The shopping one needs you. I’m on it."
    func count(_ heard: String) -> Int { OptiModel.notHers(heard, over: hers).count }
    #expect(count("agents are running") == 0) // her own words coming back through the mic
    #expect(count("the shopping one needs you I'm on it") == 0)
    #expect(count("stop") == 1)
    #expect(count("agents are running wait") == 1)
    #expect(count("agents are running the agents") == 1) // her words, but not in her order
    #expect(count("") == 0)
    #expect(OptiModel.yours("agents are running Wait, the shopping one is done.", over: hers) == "Wait, the shopping one is done.")
    #expect(OptiModel.yours("yeah agents are running no stop", over: hers, past: 1) == "yeah no stop") // "yeah" didn't stop her, and still counts
    #expect(OptiModel.yours("no tell her Friday", over: "", past: 1) == "no tell her Friday")
    #expect(OptiModel.yours("tell her Friday", over: "", kept: "no") == "no tell her Friday") // the recogniser restarted in between
    #expect(OptiModel.yours("no", over: "", past: 2) == "no")            // it took a word back
    #expect(OptiModel.yours("agents are running", over: hers, kept: "no") == "") // nothing new: a stray never goes alone
    #expect(OptiModel.stray("yeah agents are running no", over: hers) == "yeah no")
    #expect(OptiModel.yours("The shopping one.", over: "") == "The shopping one.") // your own turn is never trimmed
}

@Test func optiYieldsToYouAndNotToTheRoom() {
    #expect(OptiModel.yield(to: 0, speaking: true) == .ignore)
    #expect(OptiModel.yield(to: 1, speaking: true) == .pause) // she waits for a second word, then goes on
    #expect(OptiModel.yield(to: 2, speaking: true) == .stop)
    #expect(OptiModel.yield(to: 2, speaking: false) == .ignore) // silently working: the room, not you
    #expect(OptiModel.yield(to: 3, speaking: false) == .stop)
}

@Test func optiShowsAThoughtYouCarriedOnAsOneBubble() {
    let first = OptiLine(mine: true, text: "check the calendar")
    var half = OptiLine(mine: false, text: "You have", cut: true)
    #expect(OptiModel.adding("and the weather", to: [first, half]).map(\.text) == ["check the calendar and the weather"])
    half.proposals = [7] // a card waiting for an OK stays
    #expect(OptiModel.adding("and the weather", to: [first, half]).map(\.text) == ["check the calendar", "You have", "and the weather"])
    #expect(OptiModel.adding("thanks", to: [first, OptiLine(mine: false, text: "Nothing today.")]).count == 3) // a whole answer stays
    #expect(OptiModel.adding("hi", to: []).map(\.text) == ["hi"])
}

@Test func notesWaitWhileTheMacIsOffAndGoWhenItAnswers() async {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [Stub.self]
    let client = FleetClient(conn: Connection(base: URL(string: "https://mac.ts.net")!, key: "k"), session: URLSession(configuration: config))
    Outbox.save([])
    Stub.answer = (502, "") // Mac off
    #expect(await (try? client.note(["text": "one"])) == false)
    #expect(await (try? client.note(["text": "two", "list": "Ideas"])) == false)
    #expect(Outbox.load() == [["text": "one"], ["text": "two", "list": "Ideas"]])
    Stub.answer = (200, "{}") // back
    #expect(await (try? client.note(["text": "three"])) == true)
    #expect(Outbox.load().isEmpty)
}

@Test func flowMovesToTheNextAgentWaiting() {
    #expect(FlowView.pick(waiting: ["a", "b"], skipped: [], current: nil).0 == "a")
    #expect(FlowView.pick(waiting: ["b"], skipped: [], current: "a").0 == "b")              // a was answered
    #expect(FlowView.pick(waiting: ["a", "b"], skipped: ["a"], current: "a").0 == "b")      // skipped
    let lap = FlowView.pick(waiting: ["a", "b"], skipped: ["a", "b"], current: "b")
    #expect(lap.0 == "a" && lap.1.isEmpty)                                                  // all skipped: a new lap
    #expect(FlowView.pick(waiting: ["a"], skipped: ["a"], current: "a").0 == "a")           // the only one stays
    #expect(FlowView.pick(waiting: [], skipped: [], current: "a").0 == nil)                 // nobody needs you
}

@Test func linksLandOnTheirScreen() throws {
    func to(_ s: String) -> Landing? { URL(string: s).flatMap(Landing.init) }
    #expect(to("fleet://agent/ui%20cards") == .agent("ui cards"))
    #expect(to("fleet://flow") == .flow)
    #expect(to("fleet://opti") == .tab(.opti, then: "opti"))  // the widget: starts listening
    #expect(to("fleet://opti/chat") == .tab(.opti))           // she is already listening
    #expect(to("fleet://opti/thread/12") == .thread(12))
    #expect(to("fleet://note") == .tab(.ideas, then: "note"))
    #expect(to("fleet://new") == .tab(.agents, then: "new"))
    #expect(to("fleet://ideas") == .tab(.ideas))
    #expect(to("fleet://team") == .tab(.team))
    #expect(to("fleet://team/clerk") == .tab(.team, then: "team/clerk"))
    #expect(to("fleet://team/shared/4") == .tab(.team, then: "team/shared/4"))
    for page in ["docs", "checklists", "history", "reports", "testers", "tools", "settings"] { #expect(to("fleet://\(page)") == .tab(.more, then: page)) }
    #expect(to("fleet://agents") == .tab(.agents) && to("fleet://nope") == .tab(.agents))
    #expect(to("https://mac.ts.net/#/flow") == nil)
}

@Test func flowTakesQuestionsFirstThenDoneAgents() throws {
    let base = try #require(try JSONSerialization.jsonObject(with: fixture("agents.json")) as? [[String: Any]])[0]
    let rows: [(String, String, Any)] = [("finished", "done", 1), ("busy", "working", 1), ("exited", "done", NSNull()), ("asks", "needs_you", 1), ("broke", "crashed", NSNull())]
    let agents = try rows.map { name, status, pid in
        var raw = base
        raw["name"] = name; raw["status"] = status; raw["pid"] = pid
        return try FleetClient.decoder.decode(Agent.self, from: JSONSerialization.data(withJSONObject: raw))
    }
    #expect(FlowView.waiting(agents) == ["asks", "broke", "finished"])
    #expect(FlowView.round(saved: "busy\ngone", agents) == ["busy"])                      // the last round, without the ones that ended
    #expect(FlowView.round(saved: "gone", agents) == ["asks", "broke", "finished"])        // none left: everyone waiting
}

@Test func allProjectsKeepsEachNoteInItsOwn() {
    let q = IdeaScope.project("sub:3", name: "Kit", list: "To do").query
    #expect(q.hasPrefix("place=sub") && q.contains("list=To%20do"))
    #expect(IdeaScope.project("2", name: "Game", list: nil).query.hasSuffix("open=1"))
    func list(_ p: [Int]?) -> IdeaList { IdeaList(id: 1, name: "a", color: "", kind: "ideas", section: nil, open: 0, done: 0, unsorted: 0, projects: p) }
    let note = Idea(id: 1, list: "a", text: "", notes: "", done: 0, createdAt: 0, position: nil, repeat: nil, nextDue: nil, agent: nil, agentStatus: nil, suggestion: nil, priority: 0, why: nil, area: nil, projectId: 2)
    #expect(list(nil).takes(note) && list([1, 2]).takes(note))
    #expect(!list([1]).takes(note)) // another project's list
}

@Test func agentsGoUnderTheirProjectWhatNeedsYouFirst() throws {
    var raw = try #require(try JSONSerialization.jsonObject(with: fixture("agents.json")) as? [[String: Any]])[0]
    func agent(_ name: String, _ status: String, _ place: String?, _ project: String?) throws -> Agent {
        raw["name"] = name; raw["status"] = status; raw["place"] = place ?? NSNull(); raw["project"] = project ?? NSNull()
        return try FleetClient.decoder.decode(Agent.self, from: JSONSerialization.data(withJSONObject: raw))
    }
    let spots = [Spot(project: 1, sub: nil, name: "shop", color: "#1"), Spot(project: 1, sub: 3, name: "Kit", color: "#3")]
    let agents = [try agent("kit done", "done", "sub:3", "Kit"), try agent("kit busy", "working", "sub:3", "Kit"), try agent("own", "done", "1", nil), try agent("asks", "needs_you", "sub:3", "Kit"), try agent("stray", "done", "", nil)]
    let groups = try #require(AgentGroup.byProject(agents, spots))
    #expect(groups.map(\.title) == ["Needs you", "No project", "shop", "Kit"])
    #expect(groups.last?.agents.map(\.name) == ["kit busy", "kit done"])
    #expect(AgentGroup.byProject([agents[2]], spots) == nil) // only the open project: by status, as before
    #expect(AgentGroup.byProject([try agent("old server", "done", nil, "Kit")], spots) == nil)
}

/// VideoPlayer aborts the app when AVKit itself isn't linked (only _AVKit_SwiftUI). No `import AVKit` here: it would link it for the app.
@MainActor @Test func openingAVideoDoesNotAbort() async throws {
    let view = NSHostingView(rootView: RemoteVideo(path: "/none.mp4", name: "none.mp4").environment(Fleet()))
    let window = NSWindow(contentRect: NSRect(x: -5000, y: -5000, width: 400, height: 600), styleMask: .borderless, backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.contentView = view
    view.layoutSubtreeIfNeeded()
    try await Task.sleep(for: .milliseconds(500))
    window.close()
}

@MainActor @Test func optiCardsReplaceById() throws {
    let model = OptiModel()
    func show(_ title: String) throws {
        model.handle(try FleetClient.decoder.decode(OptiEvent.self, from: Data(#"{"type":"card","card":{"id":"a","kind":"status","title":"\#(title)"}}"#.utf8)), mute: true)
    }
    try show("one"); try show("two")
    #expect(model.cards.map(\.card.title) == ["two"])
    model.fresh()
    #expect(model.cards.isEmpty)
}

/// Borderless, so macOS leaves it off screen, and still able to take a selection.
private final class KeyWindow: NSWindow { override var canBecomeKey: Bool { true } }

/// A card's words can be selected and copied, and its Copy buttons copy exactly the text or the cell, clicked in an off-screen window.
@MainActor @Test func optiCardsCopy() async throws {
    let board = NSPasteboard.withUniqueName()
    Clipboard.board = board
    defer { Clipboard.board = .general; board.releaseGlobally() }

    func open(_ json: String) async throws -> NSWindow {
        let card = try FleetClient.decoder.decode(OptiCard.self, from: Data(json.utf8))
        let window = KeyWindow(contentRect: NSRect(x: -5000, y: -5000, width: 400, height: 220), styleMask: .borderless, backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: OptiCardView(card: card).frame(width: 400, height: 220, alignment: .top))
        window.makeKeyAndOrderFront(nil)
        window.contentView?.layoutSubtreeIfNeeded()
        try await Task.sleep(for: .milliseconds(300))
        return window
    }
    func mouse(_ type: NSEvent.EventType, _ p: NSPoint, _ w: NSWindow) throws -> NSEvent {
        try #require(NSEvent.mouseEvent(with: type, location: p, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: w.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1))
    }
    /// What Edit's Select All and Copy give on each text of the card, read onto the test's board instead of the real one.
    func selected(_ w: NSWindow) throws -> Set<String> {
        func texts(_ v: NSView) -> [NSView] { v.subviews.flatMap { (String(describing: type(of: $0)).contains("TextInteraction") ? [$0] : []) + texts($0) } }
        return try Set(texts(#require(w.contentView)).compactMap { text in
            w.makeFirstResponder(text)
            NSApp.sendAction(#selector(NSText.selectAll(_:)), to: text, from: nil)
            board.clearContents()
            (text.validRequestor(forSendType: .string, returnType: nil) as? NSServicesMenuRequestor)?.writeSelection?(to: board, types: [.string])
            return board.string(forType: .string)
        })
    }
    /// Everything a sweep of clicks over the card puts on the clipboard.
    func clicks(_ w: NSWindow) async throws -> Set<String> {
        var got: Set<String> = []
        for y in stride(from: 4.0, to: 220, by: 8) { for x in stride(from: 4.0, to: 400, by: 8) {
            board.clearContents()
            w.sendEvent(try mouse(.mouseMoved, NSPoint(x: x, y: y), w))
            NSApp.postEvent(try mouse(.leftMouseUp, NSPoint(x: x, y: y), w), atStart: false)
            w.sendEvent(try mouse(.leftMouseDown, NSPoint(x: x, y: y), w))
            await Task.yield()
            if let s = board.string(forType: .string) { got.insert(s) }
        } }
        return got
    }

    let status = try await open(#"{"kind":"status","title":"Heading","text":"first line\n\nthird line"}"#)
    defer { status.close() }
    #expect(try await clicks(status) == ["first line\n\nthird line"])
    #expect(try selected(status) == ["Heading", "first line\n\nthird line"])

    let table = try await open(#"{"kind":"table","title":"Heading","columns":["A","B"],"rows":[["one","two words"],["three",""]]}"#)
    defer { table.close() }
    #expect(try await clicks(table) == ["one", "two words", "three"])
    #expect(try selected(table).isSuperset(of: ["Heading", "one", "two words", "three"]))
}

/// Opti's helpers come on their own list: they open by name although no project shows them, and a report is loaded once.
@MainActor @Test func optiHelpersOpenAndReportsLoadOnce() throws {
    let rows = try #require(try JSONSerialization.jsonObject(with: fixture("agents.json")) as? [[String: Any]])
    var raw = rows[0]; raw["name"] = "opti-task"; raw["helper"] = true
    let live = try FleetClient.decoder.decode(OptiLive.self, from: JSONSerialization.data(withJSONObject: ["helpers": [raw], "reports": ["40": 7]]))
    let fleet = Fleet()
    fleet.helpers = live.helpers
    #expect(fleet.agent("opti-task")?.helper == true && fleet.agent("asker") == nil)
    #expect(fleet.needsYou == 0) // the Agents badge counts yours only

    let model = OptiModel()
    #expect(!model.behind(live.reports)) // no conversation open
    model.threadId = 40
    #expect(model.behind(live.reports))
    model.busy = true
    #expect(!model.behind(live.reports)) // not while she is answering
    model.busy = false; model.threadId = 41
    #expect(!model.behind(live.reports)) // another conversation's report
    #expect(Fleet.thread(in: "/#/opti/thread/12") == 12 && Fleet.thread(in: "/#/agent/12") == nil && Fleet.thread(in: nil) == nil)
}
