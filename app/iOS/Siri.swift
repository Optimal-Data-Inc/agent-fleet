import AppIntents
import Foundation

// Siri, Spotlight and the Shortcuts app. Each of these works by voice with the phone in a pocket: Siri says the answer,
// the app doesn't open. "Opti" is registered as another name for the app (iOS/Info.plist), so "Ask Opti" works as said.

private func client() throws -> FleetClient {
    guard let conn = Pairing.load() else { throw Said("Open Fleet and pair it with your Mac first.") }
    return FleetClient(conn: conn)
}
/// An error Siri reads out as it is.
struct Said: Error, CustomLocalizedStringResourceConvertible {
    let text: String
    init(_ text: String) { self.text = text }
    var localizedStringResource: LocalizedStringResource { "\(text)" }
}
private func agents() async throws -> [WidgetAgent] {
    do { return try await client().get("/api/agents") } catch let e as Said { throw e } catch { throw Said("I couldn't reach your Mac.") }
}

/// "What needs me in Fleet?"
struct FleetStatusIntent: AppIntent {
    static let title: LocalizedStringResource = "What needs me"
    static let description = IntentDescription("Says which agents are waiting on you and how many are working.")

    /// The sentence Siri says. Kept apart so it can be read without Siri.
    static func sentence(_ all: [WidgetAgent]) -> String {
        let needs = all.filter(\.needsYou), working = all.filter(\.working).count
        let rest = working == 0 ? "Nothing else is running." : working == 1 ? "One other agent is working." : "\(working) others are working."
        if needs.isEmpty { return working == 0 ? "Nothing needs you, and nothing is running." : "Nothing needs you. \(working == 1 ? "One agent is" : "\(working) agents are") working." }
        let asks = needs.prefix(3).map { "\($0.name) \($0.status == "crashed" ? "crashed" : "asks: \($0.line)")" }.joined(separator: " ")
        return "\(needs.count == 1 ? "One agent needs" : "\(needs.count) agents need") you. \(asks) \(rest)"
    }
    func perform() async throws -> some IntentResult & ProvidesDialog {
        .result(dialog: "\(Self.sentence(try await agents()))")
    }
}

/// "Ask Opti": Siri asks what, Opti answers, Siri says it.
struct AskOptiIntent: AppIntent {
    static let title: LocalizedStringResource = "Ask Opti"
    static let description = IntentDescription("Asks Opti a question and says her answer.")
    @Parameter(title: "Question", requestValueDialog: "What do you want to ask Opti?") var question: String

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let c = try client()
        // Siri gives an intent about half a minute; a longer answer is still worked out and waits in the app
        do { return .result(dialog: "\(try await WatchBridge.opti(c, question, device: "phone", timeout: 25).reply)") }
        catch let e as FleetError { throw Said(e.localizedDescription) }
        catch { throw Said("Opti is taking longer than Siri waits. Her answer will be in Fleet.") }
    }
}

/// "Add a note in Fleet"
struct AddNoteIntent: AppIntent {
    static let title: LocalizedStringResource = "Add a note"
    static let description = IntentDescription("Saves a note to Brain Dump.")
    @Parameter(title: "Note", requestValueDialog: "What's the note?") var note: String

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let sent: Bool
        do { sent = try await client().note(["text": note]) } catch let e as Said { throw e } catch { throw Said(error.localizedDescription) }
        return .result(dialog: sent ? "Saved to Brain Dump." : "Saved. It goes to Brain Dump when your Mac is back.")
    }
}

/// "Start an agent in Fleet"
struct StartAgentIntent: AppIntent {
    static let title: LocalizedStringResource = "Start an agent"
    static let description = IntentDescription("Starts a new agent with what you say as its job.") // no "Mac" here: Apple refuses the upload (error 90626)
    @Parameter(title: "Job", requestValueDialog: "What should the agent do?") var job: String

    func perform() async throws -> some IntentResult & ProvidesDialog {
        struct Started: Decodable { let name: String }
        do {
            let s: Started = try await client().post("/api/agents", ["prompt": job])
            return .result(dialog: "Started \(s.name).")
        } catch let e as Said { throw e } catch { throw Said("The agent didn't start: \(error.localizedDescription)") }
    }
}

/// "Answer my agent in Fleet": reads the question of the one agent that is asking, and sends its first answer once you
/// say yes. Only with the phone unlocked, like the buttons on a notification.
struct AnswerAgentBySiriIntent: AppIntent {
    static let title: LocalizedStringResource = "Answer my agent"
    static let description = IntentDescription("Reads what an agent is asking and sends its first answer after you confirm.")
    static let authenticationPolicy = IntentAuthenticationPolicy.requiresAuthentication

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let asking = try await agents().filter { $0.status == "needs_you" }
        guard let a = asking.first else { return .result(dialog: "No agent is asking you anything.") }
        guard asking.count == 1 else { return .result(dialog: "\(asking.count) agents are asking: \(asking.map(\.name).joined(separator: ", ")). Open Fleet to answer them.") }
        guard let reply = a.quickReplies.first else { return .result(dialog: "\(a.name) asks: \(a.line) It needs a typed answer, so open Fleet.") }
        try await requestConfirmation(dialog: "\(a.name) asks: \(a.line) Send “\(reply.label)”?")
        if let problem = await FleetAnswer.send(agent: a.name, key: reply.key, since: a.statusSince) { throw Said(problem) }
        return .result(dialog: "Sent.")
    }
}

struct FleetShortcuts: AppShortcutsProvider {
    static let shortcutTileColor = ShortcutTileColor.lime
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: FleetStatusIntent(), phrases: ["What needs me in \(.applicationName)", "\(.applicationName) status", "Check on \(.applicationName)", "How are my agents in \(.applicationName)"], shortTitle: "What needs me", systemImageName: "rectangle.stack")
        AppShortcut(intent: AskOptiIntent(), phrases: ["Ask \(.applicationName)", "Ask \(.applicationName) a question", "Ask Opti in \(.applicationName)"], shortTitle: "Ask Opti", systemImageName: "mic.fill")
        AppShortcut(intent: AddNoteIntent(), phrases: ["Add a note in \(.applicationName)", "Add a note to \(.applicationName)", "Brain dump in \(.applicationName)", "Tell \(.applicationName) to remember something"], shortTitle: "Add a note", systemImageName: "square.and.pencil")
        AppShortcut(intent: StartAgentIntent(), phrases: ["Start an agent in \(.applicationName)", "New agent in \(.applicationName)", "New \(.applicationName) agent"], shortTitle: "Start an agent", systemImageName: "plus.rectangle.on.rectangle")
        AppShortcut(intent: AnswerAgentBySiriIntent(), phrases: ["Answer my agent in \(.applicationName)", "Answer \(.applicationName)"], shortTitle: "Answer my agent", systemImageName: "checkmark.bubble")
    }
}
