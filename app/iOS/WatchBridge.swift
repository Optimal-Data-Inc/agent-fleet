import Foundation
import WatchConnectivity

/// The iPhone's side of the Watch app. The watch has no way to the Mac of its own, so it asks and this answers, using
/// the saved pairing directly: it works when the watch wakes the app in the background. It also pushes the agents list
/// to the watch whenever the phone learns something new, which is what keeps the watch face current.
final class WatchBridge: NSObject, WCSessionDelegate {
    static let shared = WatchBridge()
    func start() {
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }
    func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {}
    func sessionDidBecomeInactive(_ session: WCSession) {}
    func sessionDidDeactivate(_ session: WCSession) { session.activate() }

    func session(_ session: WCSession, didReceiveMessage message: [String: Any], replyHandler: @escaping ([String: Any]) -> Void) {
        Task {
            do { replyHandler(try await Self.handle(message)) } catch { replyHandler(["error": error.localizedDescription]) }
        }
    }

    // MARK: What the watch is told

    static func line(_ a: Agent) -> String { a.status == .working && !a.workingLine.isEmpty && a.message.isEmpty ? a.workingLine : a.activity }

    /// Only what the watch shows, and short: a watch message has a size limit.
    static func payload(_ agents: [Agent]) -> [String: Any] {
        ["at": Date.now.timeIntervalSince1970, "agents": agents.filter(\.controllable).prefix(30).map { a in
            ["name": a.name, "status": a.status.rawValue, "line": String(line(a).prefix(240)), "since": a.statusSince, "age": a.age, "tool": a.toolLabel,
             "replies": a.quickReplies.prefix(4).map { [$0.key, String($0.label.prefix(40))] }] as [String: Any]
        }]
    }
    /// Which questions are open: when this changes, the watch face is worth one of its 50 immediate updates a day.
    static func asking(_ agents: [Agent]) -> String {
        agents.filter { $0.controllable && ($0.status == .needsYou || $0.status == .crashed) }.map { "\($0.name):\(Int($0.statusSince))" }.sorted().joined(separator: ",")
    }

    /// Hand the watch the current list. It arrives when the watch next has a moment, or at once for a watch-face complication.
    func push(_ agents: [Agent]) {
        guard WCSession.isSupported() else { return }
        let s = WCSession.default
        guard s.activationState == .activated, s.isPaired, s.isWatchAppInstalled else { return }
        let payload = Self.payload(agents), asking = Self.asking(agents)
        try? s.updateApplicationContext(payload)
        if asking != UserDefaults.standard.string(forKey: "watch.asking") {
            UserDefaults.standard.set(asking, forKey: "watch.asking")
            if s.isComplicationEnabled { s.transferCurrentComplicationUserInfo(payload) }
        }
    }

    /// Ask the Mac and pass it on: what a push in the background does. False when the Mac didn't answer.
    func sync() async -> Bool {
        guard let conn = Pairing.load(), let agents: [Agent] = try? await FleetClient(conn: conn).get("/api/agents") else { return false }
        push(agents)
        return true
    }

    // MARK: What the watch asks

    static func handle(_ m: [String: Any]) async throws -> [String: Any] {
        guard let conn = Pairing.load() else { throw FleetError.server("Open Fleet on your iPhone and pair it with your Mac first.", 0) }
        let client = FleetClient(conn: conn)
        let name = m["name"] as? String ?? "", text = (m["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let agent = "/api/agents/\(FleetClient.enc(name))"
        switch m["cmd"] as? String {
        case "agents":
            let agents: [Agent] = try await client.get("/api/agents")
            return payload(agents)
        case "send": // a one-tap answer, only while the agent is still asking that question
            guard !name.isEmpty, let key = m["key"] as? String else { throw FleetError.server("Nothing to send.", 0) }
            if let problem = await FleetAnswer.send(agent: name, key: key, since: m["since"] as? Double) { throw FleetError.server(problem, 0) }
            return ["ok": true]
        case "text": // something you dictated to an agent
            guard !name.isEmpty, !text.isEmpty else { throw FleetError.server("Nothing to send.", 0) }
            try await client.run("POST", "\(agent)/send", ["text": text])
            return ["ok": true]
        case "stop": // Escape: interrupts what the agent is doing, as the Interrupt chip does
            try await client.run("POST", "\(agent)/send", ["key": "Escape"])
            return ["ok": true]
        case "peek":
            let peek: Peek = try await client.get("\(agent)/peek")
            return ["lines": peek.lines.suffix(14).map { String($0.trimmingCharacters(in: .whitespaces).prefix(160)) }]
        case "note":
            guard !text.isEmpty else { throw FleetError.server("Nothing to save.", 0) }
            try await client.note(["text": text]) // queued on the iPhone if the Mac is off
            return ["ok": true]
        case "start":
            guard !text.isEmpty else { throw FleetError.server("Say what the agent should do.", 0) }
            let started: Started = try await client.post("/api/agents", ["prompt": text])
            return ["name": started.name]
        case "opti":
            let (reply, thread) = try await opti(client, text, thread: m["thread"] as? Int, device: "watch")
            return ["reply": String(reply.prefix(4000)), "thread": thread as Any? ?? NSNull()]
        default: throw FleetError.server("The watch asked for something this iPhone app doesn't know. Update Fleet on the iPhone.", 0)
        }
    }

    /// One typed turn with Opti, answer as text: for the watch and for Siri, which both show or say it themselves.
    static func opti(_ client: FleetClient, _ text: String, thread: Int? = nil, device: String, timeout: TimeInterval = 120) async throws -> (reply: String, thread: Int?) {
        var body: [String: Any] = ["text": text, "device": device, "voice": false, "speak": false]
        if let thread { body["thread_id"] = thread }
        var req = client.request("POST", "/api/opti/turn", json: body)
        req.timeoutInterval = timeout
        let (bytes, _) = try await client.session.bytes(for: req)
        struct Event: Decodable { let type: String; let text: String?; let message: String?; let threadId: Int? }
        var reply = "", thread = thread
        for try await line in bytes.lines where line.hasPrefix("data: ") {
            guard let e = try? FleetClient.decoder.decode(Event.self, from: Data(line.dropFirst(6).utf8)) else { continue }
            if e.type == "start" { thread = e.threadId ?? thread }
            if e.type == "text" { reply += e.text ?? "" } else if e.type == "error" { throw FleetError.server(e.message ?? "Opti couldn't answer.", 0) }
        }
        return (reply, thread)
    }
}
