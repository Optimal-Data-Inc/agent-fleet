import SwiftUI
import Charts
import AVFoundation
import Speech

// The server's Opti shapes (dashboard/web/src/turn.ts).
struct OptiCard: Codable, Hashable {
    struct Series: Codable, Hashable { let name: String; let values: [Double] }
    let kind: String; let id: String?; let title: String; let text: String?; let step: String?
    let columns: [String]?; let rows: [[String]]?; let value: String?; let label: String?; let delta: String?
    let chart: String?; let labels: [String]?; let series: [Series]?; let unit: String?
    let gone: Bool? // take the card with this id off the screen
}
struct OptiProposal: Codable, Hashable, Identifiable { let id: Int; var summary: String; var state: String; var result: String? }
struct OptiThread: Codable, Hashable, Identifiable { let id: Int; let title: String; let updatedAt: Int }
struct OptiEvent: Decodable {
    let type: String
    let threadId: Int?; let text: String?; let label: String?; let url: String?; let card: OptiCard?; let proposal: OptiProposal?
    let end: Bool?; let did: [String]?; let undo: Double?; let brain: String?; let message: String?; let screen: String?
}

struct OptiLine: Identifiable {
    let id = UUID()
    let mine: Bool
    var text: String
    var did: [String] = []
    var undo: Double?
    var undone = false
    var proposals: [Int] = []
    var cut = false // you talked over her before the reply was whole
}

/// One conversation with Opti: the stream of a turn, what it says out loud, and listening for the next thing you say.
@MainActor @Observable
final class OptiModel: NSObject, AVAudioPlayerDelegate, AVSpeechSynthesizerDelegate {
    var lines: [OptiLine] = []
    var cards: [(key: String, card: OptiCard)] = []
    var proposals: [Int: OptiProposal] = [:]
    var work: String?
    var busy = false
    var threadId: Int?
    var title = ""
    var muted = UserDefaults.standard.bool(forKey: "opti.muted") { didSet { UserDefaults.standard.set(muted, forKey: "opti.muted"); if muted { stopSpeaking() } } }
    var voice = Voice.off
    /// Keep the mic open while Opti thinks and speaks, so talking over her stops her and takes your words.
    var bargeIn = UserDefaults.standard.object(forKey: "opti.bargeIn") as? Bool ?? true { didSet { UserDefaults.standard.set(bargeIn, forKey: "opti.bargeIn") } }
    var heard = ""
    var voiceNote = ""

    enum Voice { case off, listening, thinking, speaking }

    @ObservationIgnored var client: FleetClient?
    @ObservationIgnored var onChanged: () -> Void = {}
    @ObservationIgnored var onScreen: (String) -> Void = { _ in } // she opens one of the app's screens
    @ObservationIgnored private var turn: Task<Void, Never>?
    @ObservationIgnored private var ended = false
    @ObservationIgnored private var reached = false  // the server has this turn: before that, cancelling it would lose your words
    @ObservationIgnored private var answered = false // her whole reply is here, even if she is still reading it out
    @ObservationIgnored private var cutIn = false    // your next words talked over her
    private(set) var lastId = 0 // the newest message loaded from the server
    /// A helper reported here after what's on screen, and nothing is going on that loading it would cut off.
    func behind(_ reports: [String: Int]) -> Bool { !busy && threadId.map { (reports[String($0)] ?? 0) > lastId } ?? false }
    @ObservationIgnored private var events = 0 // how much of the stream has arrived, to tell a quiet one from a dead one

    // MARK: a turn

    func ask(_ said: String, voiceTurn: Bool = false) {
        let text = said.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, let client else { return }
        turn?.cancel(); stopSpeaking()
        lines = Self.adding(text, to: lines) + [OptiLine(mine: false, text: "")]
        work = "thinking"; busy = true; ended = false; reached = false; answered = false
        let interrupts = voiceTurn && cutIn
        cutIn = false; kept = ""; under = "" // all sent with this message
        if voice != .off { voice = .thinking; spoken = ""; if bargeIn { listen(interrupting: true) } }
        let mute = muted
        turn = Task {
            do {
                var body: [String: Any] = ["text": text, "device": Self.device, "voice": voiceTurn, "interrupts": interrupts, "speak": !mute]
                if let threadId { body["thread_id"] = threadId }
                var req = client.request("POST", "/api/opti/turn", json: body)
                req.timeoutInterval = 300
                let (bytes, res) = try await client.session.bytes(for: req)
                guard (res as? HTTPURLResponse)?.statusCode == 200 else { throw FleetError.server("Opti didn't answer (HTTP \((res as? HTTPURLResponse)?.statusCode ?? 0)).", 0) }
                reached = true; overhear(under)
                for try await line in bytes.lines where !Task.isCancelled && line.hasPrefix("data: ") { // lines already buffered outlive a cancel
                    if let e = try? FleetClient.decoder.decode(OptiEvent.self, from: Data(line.dropFirst(6).utf8)) { handle(e, mute: mute) }
                }
            } catch is CancellationError { return } catch let e as URLError where e.code == .cancelled { return } catch {
                // The stream broke, usually because the app went to the background. The server finishes the turn anyway,
                // so pick the conversation up from there.
                if await rejoin(after: text) { return }
                work = nil
                patchLast { if $0.text.isEmpty { $0.text = "That didn't work: \(error.localizedDescription)" } }
            }
            guard !Task.isCancelled else { return }
            await speakingDone()
            guard !Task.isCancelled else { return } // you talked over her: a new listen() here would drop the words you had begun
            busy = false
            if voice != .off { if ended { endVoice() } else { listen() } }
        }
    }

    /// What the server has of a conversation: the last thing you said there, and what Opti is doing if she's still on it.
    struct Progress: Decodable {
        struct Row: Decodable { let who: String; let text: String }
        let messages: [Row]; let working: String?
        /// Whether the server got this message (it trims and shortens what it saves).
        func has(_ said: String) -> Bool { messages.last { $0.who == "you" }.map { !$0.text.isEmpty && said.hasPrefix($0.text) } ?? false }
    }

    /// After a broken stream: the conversation as the server has it, followed until she's done. Tries for a minute to reach
    /// the Mac; false when it can't, or when your message never got there.
    private func rejoin(after said: String) async -> Bool {
        guard let threadId else { return false }
        for _ in 0..<30 {
            if Task.isCancelled { return true }
            if let p: Progress = try? await client?.get("/api/opti/threads/\(threadId)") {
                guard p.has(said) else { return false }
                if await open(threadId) { return true }
            }
            try? await Task.sleep(for: .seconds(2))
        }
        return false
    }

    /// She is still answering, but not to this screen: show what she's doing, then the reply once it's saved.
    private func follow(_ id: Int, _ label: String) {
        lines.append(OptiLine(mine: false, text: "")); busy = true; work = label
        turn = Task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(2))
                guard !Task.isCancelled, let p: Progress = try? await client?.get("/api/opti/threads/\(id)"), !Task.isCancelled else { continue }
                if let label = p.working { work = label } else if await open(id) { return }
            }
        }
    }

    /// Back in front after being away: a stream that says nothing for 3 seconds died while the app slept.
    func cameBack() async {
        guard busy, !playing, let threadId else { return }
        let seen = events
        try? await Task.sleep(for: .seconds(3))
        if busy, !playing, events == seen, threadId == self.threadId { await open(threadId) }
    }

    /// Your message on screen. After a reply you cut off it continues your last bubble and the half-answer goes, unless that
    /// holds a card waiting for your OK. Display only: the server has both parts and joins them itself.
    nonisolated static func adding(_ said: String, to lines: [OptiLine]) -> [OptiLine] {
        guard let half = lines.last, half.cut, half.proposals.isEmpty, var mine = lines.dropLast().last, mine.mine else { return lines + [OptiLine(mine: true, text: said)] }
        mine.text += " " + said
        return lines.dropLast(2) + [mine]
    }

    private static var device: String {
        #if os(macOS)
        "mac"
        #else
        "phone"
        #endif
    }
    private func patchLast(_ change: (inout OptiLine) -> Void) { if !lines.isEmpty { change(&lines[lines.count - 1]) } }

    func handle(_ e: OptiEvent, mute: Bool) {
        events += 1
        switch e.type {
        case "start": if let id = e.threadId, id != threadId { threadId = id; UserDefaults.standard.set(id, forKey: "opti.thread"); if title.isEmpty { title = String(lines.first?.text.prefix(70) ?? "") } }; overhear(under)
        case "text": work = nil; patchLast { $0.text += e.text ?? "" }
        case "working": work = e.label
        case "audio": if !mute { if voice == .thinking { strays = Self.notHers(under, over: spoken).count; voice = .speaking }; enqueue(url: e.url ?? "", text: e.text ?? "") }
        case "card":
            work = nil
            if let c = e.card {
                let key = c.id ?? UUID().uuidString // not the count: a dismissed card would free a number still in use
                if c.gone == true { cards.removeAll { $0.key == key } }
                else if let i = cards.firstIndex(where: { $0.key == key }) { cards[i].card = c } else { cards.append((key, c)) }
            }
        case "ask": if let p = e.proposal { proposals[p.id] = p; patchLast { $0.proposals.append(p.id) } }
        case "done":
            work = nil
            patchLast { if let t = e.text, !t.isEmpty { $0.text = t }; $0.did = e.did ?? []; $0.undo = e.undo }
            ended = e.end ?? false; answered = true
            if !(e.did ?? []).isEmpty { onChanged() }
            if let s = e.screen { onScreen(s) }
        case "error": work = nil; answered = true; patchLast { $0.text = "\($0.text) (\(e.message ?? "error"))".trimmingCharacters(in: .whitespaces) }
        default: break
        }
    }

    /// Stop this turn. Anything Opti already asked an agent to do keeps going.
    func cancel() {
        if let threadId, let client { Task { try? await client.run("POST", "/api/opti/stop", ["thread_id": threadId]) } }
        turn?.cancel(); stopSpeaking(); work = nil; busy = false
        patchLast { $0.text = "\($0.text)\nStopped. Anything Opti already asked an agent to do keeps going.".trimmingCharacters(in: .whitespacesAndNewlines) }
        if voice != .off { listen() }
    }

    func decide(_ p: OptiProposal, ok: Bool) {
        guard let client else { return }
        proposals[p.id]?.state = ok ? "approved" : "declined"
        Task {
            struct R: Decodable { let state: String; let result: String? }
            do { let r: R = try await client.post("/api/opti/proposals/\(p.id)/\(ok ? "approve" : "decline")"); proposals[p.id]?.state = r.state; proposals[p.id]?.result = r.result; onChanged() }
            catch { proposals[p.id]?.state = "pending"; proposals[p.id]?.result = error.localizedDescription }
        }
    }

    func undo(_ line: OptiLine) {
        guard let client, let turn = line.undo else { return }
        Task {
            do { try await client.run("POST", "/api/opti/undo", ["turn": turn]); if let i = lines.firstIndex(where: { $0.id == line.id }) { lines[i].undone = true }; onChanged() }
            catch { lines.append(OptiLine(mine: false, text: "Couldn't undo: \(error.localizedDescription)")) }
        }
    }

    // MARK: threads

    func fresh() {
        if let threadId, let client { Task { try? await client.run("POST", "/api/opti/end", ["thread_id": threadId]) } }
        turn?.cancel(); stopSpeaking()
        threadId = nil; lastId = 0; title = ""; lines = []; cards = []; proposals = [:]; busy = false; work = nil
        UserDefaults.standard.removeObject(forKey: "opti.thread")
        kept = ""; under = ""
        if voice != .off { listen() }
    }

    /// `quiet`: a report came in on its own, so a turn that began meanwhile is left alone.
    @discardableResult func open(_ id: Int, quiet: Bool = false) async -> Bool {
        struct Row: Decodable { let id: Int; let who: String; let text: String; let meta: String? }
        struct Meta: Decodable { let did: [String]?; let done: [String]?; let undo: Double?; let proposals: [OptiProposal]? }
        struct Page: Decodable { let thread: OptiThread; let messages: [Row]; let proposals: [OptiProposal]; let cards: [OptiCard]?; let working: String? }
        guard let page: Page = try? await client?.get("/api/opti/threads/\(id)"), !quiet || (!busy && threadId == id) else { return false }
        turn?.cancel(); stopSpeaking()
        lastId = page.messages.last?.id ?? 0
        if page.thread.id != threadId { cards = [] } // catching up on the same conversation keeps them
        for c in page.cards ?? [] where !cards.contains(where: { $0.key == c.id }) { cards.append((c.id ?? "", c)) } // drafts not sent yet
        threadId = page.thread.id; title = page.thread.title; busy = false; work = nil
        if voice == .thinking || voice == .speaking { endVoice() } // the voice turn went with its stream
        UserDefaults.standard.set(id, forKey: "opti.thread")
        lines = page.messages.map { m in
            let meta = try? FleetClient.decoder.decode(Meta.self, from: Data((m.meta ?? "{}").utf8))
            return OptiLine(mine: m.who == "you", text: m.text, did: meta?.did ?? meta?.done ?? [], undo: meta?.undo, proposals: meta?.proposals?.map(\.id) ?? [])
        }
        proposals = Dictionary(page.proposals.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        if let label = page.working { follow(id, label) }
        return true
    }

    /// Pick up the last conversation if it's from the last two hours; otherwise start clean.
    func resume() async {
        guard lines.isEmpty, let id = UserDefaults.standard.object(forKey: "opti.thread") as? Int else { return }
        struct Page: Decodable { let thread: OptiThread }
        if let p: Page = try? await client?.get("/api/opti/threads/\(id)"), Date.now.timeIntervalSince1970 - Double(p.thread.updatedAt) < 2 * 3600 { await open(id) }
    }

    // MARK: speaking: each sentence's audio in order; text with no audio is spoken on the device

    @ObservationIgnored private var queue: [(url: String, text: String)] = []
    @ObservationIgnored private var player: AVAudioPlayer?
    @ObservationIgnored private let synth = AVSpeechSynthesizer()
    @ObservationIgnored private var playing = false
    @ObservationIgnored private var held = false // paused mid-sentence on your first word
    @ObservationIgnored private var waiters: [CheckedContinuation<Void, Never>] = []

    private func enqueue(url: String, text: String) { spoken += " " + text; queue.append((url, text)); if !playing { playNext() } }

    private func playNext() {
        player = nil // finished: resuming after a hold must not play it again
        guard !queue.isEmpty else {
            playing = false
            if voice == .speaking { voice = .thinking } // silent again, perhaps for as long as a tool runs
            waiters.forEach { $0.resume() }; waiters = []
            return
        }
        playing = true
        let item = queue.removeFirst()
        Task {
            Self.audioSession(recording: false)
            var p: AVAudioPlayer?
            if !item.url.isEmpty, let client, let data = try? await client.data(client.request("GET", item.url)) { p = try? AVAudioPlayer(data: data) }
            while held { try? await Task.sleep(for: .seconds(0.05)) }
            guard playing else { return }
            if let p {
                player = p; p.delegate = self; p.play()
            } else if !item.text.isEmpty {
                synth.delegate = self
                synth.speak(AVSpeechUtterance(string: item.text))
            } else { playNext() }
        }
    }
    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) { Task { @MainActor in self.playNext() } }
    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) { Task { @MainActor in self.playNext() } }

    func stopSpeaking() {
        queue = []; playing = false; held = false
        player?.stop(); player = nil
        synth.stopSpeaking(at: .immediate)
        waiters.forEach { $0.resume() }; waiters = []
    }
    private func hold() { held = true; player?.pause(); synth.pauseSpeaking(at: .immediate) }
    private func release() { guard held else { return }; held = false; player?.play(); synth.continueSpeaking() }
    private func speakingDone() async { if playing { await withCheckedContinuation { waiters.append($0) } } }

    private static func audioSession(recording: Bool) {
        #if os(iOS)
        // playAndRecord so Opti speaks on a silenced iPhone and the mic can open right after
        // voiceChat turns on the phone's echo cancelling, which is what lets the mic stay open while she speaks
        let barge = UserDefaults.standard.object(forKey: "opti.bargeIn") as? Bool ?? true
        try? AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: barge ? .voiceChat : .default, options: [.defaultToSpeaker, .allowBluetoothHFP])
        try? AVAudioSession.sharedInstance().setActive(true)
        #endif
    }

    // MARK: listening
    // With bargeIn on, the mic stays open while Opti thinks and speaks (echo cancelled). While she speaks, your first word
    // pauses her and a second within a second stops her and starts your turn; without one she goes on. While she is silent,
    // one or two words leave her working and three are you carrying on. Words that didn't stop her go in front of what you
    // say next. Off: the mic closes until she's done.
    @ObservationIgnored private var interrupting = false
    @ObservationIgnored private var spoken = "" // what she has said this turn, to tell her voice from yours

    @ObservationIgnored private var under = ""  // what this recogniser heard underneath her
    @ObservationIgnored private var strays = 0  // words of yours in it that didn't stop her
    @ObservationIgnored private var kept = ""   // the same from the recognisers before this one
    @ObservationIgnored private var doubt: Task<Void, Never>?

    enum Yield { case ignore, pause, stop }
    nonisolated static let secondWordS = 1.0
    /// What `count` words that aren't hers mean.
    nonisolated static func yield(to count: Int, speaking: Bool) -> Yield {
        if speaking { return count >= 2 ? .stop : count == 1 ? .pause : .ignore }
        return count >= 3 ? .stop : .ignore
    }
    nonisolated private static func words(_ s: String) -> [Substring] { s.split { !$0.isLetter && !$0.isNumber && $0 != "'" && $0 != "’" } }
    /// Which words of `heard` aren't her own voice coming back: her echo keeps her order, so what doesn't line up is you.
    nonisolated static func notHers(_ heard: String, over spoken: String) -> [Int] {
        let norm: (String) -> [String] = { words($0).map { $0.lowercased().replacing("’", with: "'") } }
        return norm(heard).difference(from: norm(spoken)).insertions.map { if case .insert(let at, _, _) = $0 { at } else { 0 } }
    }
    /// The words of `heard` that are yours, without hers in between.
    nonisolated static func stray(_ heard: String, over spoken: String, first: Int = .max) -> String {
        let w = words(heard)
        return notHers(heard, over: spoken).prefix(first).map { String(w[$0]) }.joined(separator: " ")
    }
    /// What you said: the strays from before, then all of `heard` from your first word past them. Empty when it is all her.
    nonisolated static func yours(_ heard: String, over spoken: String, past strays: Int = 0, kept: String = "") -> String {
        let new = notHers(heard, over: spoken)
        guard !new.isEmpty else { return "" }
        let past = min(strays, new.count - 1) // the recogniser took a word back: what is left still goes
        return [kept, stray(heard, over: spoken, first: past), String(heard[words(heard)[new[past]].startIndex...])].filter { !$0.isEmpty }.joined(separator: " ")
    }

    /// The mic heard something while it's her turn.
    private func overhear(_ text: String) {
        guard interrupting, voice == .thinking || voice == .speaking else { return }
        under = text
        let count = Self.notHers(text, over: spoken).count
        strays = min(strays, count) // the recogniser took a word back
        switch Self.yield(to: count - strays, speaking: voice == .speaking) {
        case .stop:
            doubt?.cancel()
            if reached, threadId != nil { barge() } // else the moment it gets there: both call this again
        case .pause: if !held { hold(); settle(after: Self.secondWordS) }
        case .ignore: if voice == .thinking, count > strays { settle(after: pauseS) }
        }
    }
    /// Nothing followed: she goes on, and those words wait for what you say next.
    private func settle(after seconds: Double) {
        doubt?.cancel()
        doubt = Task {
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled else { return }
            strays = Self.notHers(under, over: spoken).count
            release()
        }
    }
    private func barge() {
        interrupting = false; cutIn = true
        turn?.cancel(); stopSpeaking()
        busy = false; work = nil; voice = .listening
        patchLast { $0.cut = !answered; if $0.text.isEmpty { $0.text = "(stopped)" } }
        hear(under)
    }
    private func hear(_ text: String) {
        heard = Self.yours(text, over: spoken, past: strays, kept: kept)
        armPause(seconds: Self.wait(after: heard, pause: pauseS, think: thinkS))
    }

    @ObservationIgnored private let engine = AVAudioEngine()
    @ObservationIgnored private var recognition: SFSpeechRecognitionTask?
    @ObservationIgnored private var request: SFSpeechAudioBufferRecognitionRequest?
    @ObservationIgnored private var pause: Task<Void, Never>?

    func toggleVoice() {
        if voice != .off { endVoice(); return }
        voiceNote = ""
        SFSpeechRecognizer.requestAuthorization { status in
            Task { @MainActor in
                guard status == .authorized else { self.voiceNote = "Allow Speech Recognition for Fleet in Settings to talk to Opti."; return }
                let granted = await AVAudioApplication.requestRecordPermission()
                guard granted else { self.voiceNote = "Allow the microphone for Fleet in Settings to talk to Opti."; return }
                await self.loadPatience()
                self.voice = .listening
                self.listen()
            }
        }
    }

    func endVoice(_ note: String = "") {
        // over for now: a draft you hadn't sent waits, and music she paused comes back
        if voice != .off, let threadId, let client { Task { try? await client.run("POST", "/api/opti/end", ["thread_id": threadId]) } }
        stopListening(); voice = .off; heard = ""; voiceNote = note; cutIn = false; kept = ""; under = ""
    }

    private func stopListening() {
        pause?.cancel(); pause = nil
        doubt?.cancel(); release()
        recognition?.cancel(); recognition = nil
        request?.endAudio(); request = nil
        if engine.isRunning { engine.stop(); engine.inputNode.removeTap(onBus: 0) }
    }

    private func listen(interrupting mode: Bool = false) {
        stopListening()
        interrupting = mode
        guard voice != .off else { return }
        guard let recognizer = SFSpeechRecognizer(), recognizer.isAvailable else { return endVoice("Voice input isn't available right now. Use the keyboard's mic key to dictate instead.") }
        kept = [kept, Self.stray(under, over: spoken)].filter { !$0.isEmpty }.joined(separator: " ")
        if !mode { voice = .listening; spoken = ""; cutIn = false } // she's done: everything from here is you
        heard = ""; under = ""; strays = 0
        Self.audioSession(recording: true)
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        request = req
        let input = engine.inputNode
        try? input.setVoiceProcessingEnabled(bargeIn) // echo cancelling; set while the engine is stopped
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0 else { return endVoice("The microphone isn't available.") }
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in req.append(buffer) }
        do { engine.prepare(); try engine.start() } catch { return endVoice("The microphone wouldn't start: \(error.localizedDescription)") }
        recognition = recognizer.recognitionTask(with: req) { result, error in
            Task { @MainActor in
                // A recogniser that was already replaced still hands over its last words. Under "talk over Opti" those
                // read as you interrupting her, and cancelled the question you had just asked.
                guard self.request === req else { return }
                if self.interrupting {
                    if let result { self.overhear(result.bestTranscription.formattedString) }
                    // a recogniser that gives up, or just ends, is restarted so she never goes deaf to you
                    guard self.interrupting, error != nil || result?.isFinal == true, self.voice == .thinking || self.voice == .speaking else { return }
                    if error != nil { try? await Task.sleep(for: .seconds(0.5)) }
                    if self.interrupting, self.request === req { self.listen(interrupting: true) }
                    return
                }
                if let result { self.hear(result.bestTranscription.formattedString) }
                if error != nil && self.heard.isEmpty && self.voice == .listening { self.armPause(seconds: 0.1, giveUp: true) }
            }
        }
        if !mode { armPause(seconds: 10, giveUp: true) } // nothing said at all: stop listening rather than hold the mic open
    }

    // The same patience as Opti on the Mac (Settings → Opti on Mac): Pause ends your turn, and a sentence left hanging on
    // a word like "and" or "so" gets the Thinking time on top, so a mid-thought breath doesn't send half of it.
    @ObservationIgnored var pauseS = 2.0
    @ObservationIgnored var thinkS = 8.0
    nonisolated static let trailing: Set<String> = ["and", "or", "but", "so", "then", "because", "like", "um", "uh", "if", "when", "that", "which", "with", "to", "the", "a"]
    nonisolated static func wait(after heard: String, pause: Double, think: Double) -> Double {
        let last = heard.lowercased().split(whereSeparator: { !$0.isLetter && !$0.isNumber && $0 != "'" }).last.map(String.init) ?? ""
        return trailing.contains(last) ? pause + think : pause
    }
    func loadPatience() async {
        struct S: Decodable { let macPauseMs: Double?; let macThinkMs: Double? }
        guard let s: S = try? await client?.get("/api/settings") else { return }
        pauseS = max(1, (s.macPauseMs ?? 2000) / 1000); thinkS = max(0, (s.macThinkMs ?? 8000) / 1000)
    }

    /// You're done talking when the words stop changing for a moment.
    private func armPause(seconds: Double, giveUp: Bool = false) {
        pause?.cancel()
        pause = Task {
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled, voice == .listening else { return }
            let said = heard
            if said.isEmpty { if giveUp { endVoice() }; return }
            stopListening()
            ask(said, voiceTurn: true)
        }
    }
}

/// Talk or type to Opti.
struct OptiSection: View {
    @Environment(Fleet.self) private var fleet
    @Environment(\.scenePhase) private var phase
    @State private var model = OptiModel()
    @State private var draft = ""
    @State private var threads: [OptiThread]?
    @FocusState private var typing: Bool
    @ScaledMetric(relativeTo: .footnote) private var helperRow: CGFloat = 40

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 10) {
                        if model.lines.isEmpty {
                            ContentUnavailableView("Ask Opti", systemImage: "mic.fill", description: Text("Tap the mic and talk, or type. Opti can check on agents, add notes, read your calendar and more.")).padding(.top, 60)
                        }
                        ForEach(model.lines) { line in
                            if !line.text.isEmpty || line.mine { Bubble(m: Message(role: line.mine ? "user" : "assistant", text: line.text)) }
                            ForEach(line.proposals, id: \.self) { id in if let p = model.proposals[id] { proposal(p) } }
                            if !line.did.isEmpty || line.undo != nil {
                                HStack {
                                    if !line.did.isEmpty { Text(line.did.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary) }
                                    if line.undo != nil { if line.undone { Text("Undone").font(.caption).foregroundStyle(.secondary) } else { Button("Undo") { model.undo(line) }.font(.caption) } }
                                }
                            }
                        }
                        ForEach(model.cards, id: \.key) { item in
                            OptiCardView(card: item.card).overlay(alignment: .topTrailing) {
                                Button("Dismiss card", systemImage: "xmark.circle.fill") { model.cards.removeAll { $0.key == item.key } }
                                    .labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(.secondary).padding(8)
                            }
                        }
                        if let work = model.work {
                            HStack {
                                Label(work, systemImage: "ellipsis").symbolEffect(.variableColor.iterative, options: .repeating).font(.footnote).foregroundStyle(.secondary)
                                Button("Cancel") { model.cancel() }.font(.footnote)
                            }.padding(.horizontal, 12).padding(.vertical, 8).background(Color.fleetChip, in: Capsule())
                        }
                    }.padding()
                }
                .defaultScrollAnchor(.bottom)
                .scrollDismissesKeyboard(.interactively)
                if !fleet.helpers.isEmpty { helpers }
                bar
            }
            .background(Color.fleetBack)
            // the Shortcuts widget, the Control Center button and the Action button land here already listening
            .onChange(of: fleet.route, initial: true) { if fleet.route == "opti" { fleet.route = nil; if model.voice == .off { model.toggleVoice() } } }
            .navigationTitle(model.title.isEmpty ? "Opti" : model.title)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItemGroup(placement: .primaryAction) {
                    Toggle("Let me talk over Opti", isOn: Binding(get: { model.bargeIn }, set: { model.bargeIn = $0 }))
                    Button(model.muted ? "Unmute Opti" : "Mute Opti", systemImage: model.muted ? "speaker.slash" : "speaker.wave.2") { model.muted.toggle() }
                    Menu("Conversations", systemImage: "clock.arrow.circlepath") {
                        Button("New conversation", systemImage: "plus") { model.fresh() }
                        Divider()
                        ForEach((threads ?? []).prefix(20)) { t in Button(t.title.isEmpty ? "Untitled" : t.title) { Task { await model.open(t.id) } } }
                    }
                }
            }
        }
        .task {
            model.client = fleet.client
            model.onChanged = { Task { await fleet.refresh() } }
            model.onScreen = { fleet.goTo = $0 }
            if fleet.openThread != nil { await openAsked() } else { await model.resume() }
            threads = try? await fleet.client?.get("/api/opti/threads")
        }
        .onChange(of: fleet.openThread) { Task { await openAsked() } }
        .task(id: model.behind(fleet.reports)) {
            while !Task.isCancelled, let id = model.threadId, model.behind(fleet.reports) { await model.open(id, quiet: true); try? await Task.sleep(for: .seconds(2)) }
        }
        .onChange(of: model.threadId) { Task { threads = try? await fleet.client?.get("/api/opti/threads") } }
        #if os(iOS)
        .onChange(of: phase) { if phase == .active { Task { await model.cameBack() } } }
        #endif
        .onDisappear { if model.voice != .off { model.endVoice() } }
    }

    /// The conversation a notification asked for.
    private func openAsked() async {
        guard let id = fleet.openThread, model.client != nil else { return }
        fleet.openThread = nil
        await model.open(id)
    }

    /// Opti's helpers while they run: name, what each is doing, its state. Tap one to open it.
    private var helpers: some View {
        ScrollView {
            VStack(spacing: 0) {
                ForEach(fleet.helpers) { a in
                    Button { fleet.openAgent = a.name } label: {
                        HStack(spacing: 8) {
                            Circle().fill(a.status.color).frame(width: 8, height: 8).accessibilityHidden(true)
                            Text(a.name).fontWeight(.semibold).lineLimit(1).layoutPriority(1)
                            Text(a.activity).foregroundStyle(.secondary).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                            Text(a.status.label).font(.caption).foregroundStyle(.secondary).fixedSize()
                        }
                        .font(.footnote).frame(minHeight: helperRow).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).accessibilityHint("Opens this helper's chat")
                }
            }.padding(.horizontal)
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(height: helperRow * min(CGFloat(fleet.helpers.count), 3.5)) // a cut-off fourth row shows there are more
        .background(.bar)
    }

    private var bar: some View {
        VStack(spacing: 6) {
            if model.voice != .off {
                Text(model.voice == .listening ? (model.heard.isEmpty ? "Listening…" : model.heard) : model.voice == .thinking ? "Thinking…" : "Speaking…")
                    .font(.subheadline).foregroundStyle(model.voice == .listening && !model.heard.isEmpty ? .primary : .secondary).lineLimit(3).frame(maxWidth: .infinity, alignment: .leading)
            }
            if !model.voiceNote.isEmpty { Text(model.voiceNote).font(.footnote).foregroundStyle(Color.fleetAmber).frame(maxWidth: .infinity, alignment: .leading) }
            HStack(alignment: .bottom, spacing: 8) {
                Button(model.voice == .off ? "Talk to Opti" : "Stop listening", systemImage: model.voice == .off ? "mic.fill" : "stop.fill") { model.toggleVoice() }
                    .labelStyle(.iconOnly).font(.title3).buttonStyle(.borderedProminent).buttonBorderShape(.circle).tint(model.voice == .off ? .fleetNavy : .red)
                TextField("Message Opti", text: $draft, axis: .vertical).lineLimit(1...6).textFieldStyle(.plain).focused($typing)
                    .padding(.horizontal, 12).padding(.vertical, 8).background(Color.fleetCard, in: RoundedRectangle(cornerRadius: 18))
                    #if os(macOS)
                    .onSubmit(send)
                    #endif
                Button("Send", systemImage: "arrow.up", action: send).labelStyle(.iconOnly).buttonStyle(.borderedProminent).buttonBorderShape(.circle).tint(.fleetGreen)
                    .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .padding(.horizontal).padding(.vertical, 10).background(.bar)
    }

    private func send() { let t = draft; draft = ""; model.ask(t) }

    private func proposal(_ p: OptiProposal) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(p.summary)
            if p.state == "pending" {
                HStack { Button("Approve") { model.decide(p, ok: true) }.buttonStyle(.borderedProminent).tint(.fleetGreen); Button("Decline") { model.decide(p, ok: false) }.buttonStyle(.bordered) }
            } else { Text(p.state == "approved" ? "Approved" : "Declined").font(.caption).foregroundStyle(.secondary) }
            if let r = p.result, !r.isEmpty { Text(r).font(.footnote).foregroundStyle(.secondary) }
        }
        .padding(12).frame(maxWidth: .infinity, alignment: .leading).background(Color.fleetAmber.opacity(0.14), in: RoundedRectangle(cornerRadius: 14))
    }
}

/// What Opti shows instead of saying: a number, a table, a chart, or a status line.
struct OptiCardView: View {
    let card: OptiCard
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if card.kind == "stat" {
                Text(card.title).font(.caption).foregroundStyle(.secondary)
                Text(card.value ?? "").font(.system(size: 30, weight: .bold)).monospacedDigit()
                HStack(spacing: 4) {
                    if let l = card.label { Text(l) }
                    if let d = card.delta { Text(d).foregroundStyle(d.hasPrefix("-") ? .red : Color.fleetGreen) }
                }.font(.footnote).foregroundStyle(.secondary)
            } else {
                Text(card.title).fontWeight(.semibold) + Text(card.step.map { " · \($0)" } ?? "").foregroundStyle(.secondary)
            }
            if let t = card.text, !t.isEmpty {
                Text(t).font(.subheadline)
                if card.kind == "status" { CopyButton(text: t).labelStyle(.titleAndIcon).buttonStyle(.bordered).controlSize(.mini).frame(maxWidth: .infinity, alignment: .trailing) }
            }
            if card.kind == "table", let rows = card.rows {
                ScrollView(.horizontal) {
                    Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 5) {
                        if let cols = card.columns { GridRow { ForEach(Array(cols.enumerated()), id: \.offset) { Text($1).font(.caption.bold()).foregroundStyle(.secondary) } } }
                        ForEach(Array(rows.enumerated()), id: \.offset) { _, r in GridRow { ForEach(Array(r.enumerated()), id: \.offset) { _, cell in
                            HStack(spacing: 4) {
                                Text(cell).font(.footnote)
                                if !cell.isEmpty { CopyButton(text: cell, label: "Copy \(cell)").labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(.secondary) }
                            }
                        } } }
                    }
                }
            }
            if card.kind == "chart", let series = card.series, let labels = card.labels {
                Chart {
                    ForEach(series, id: \.name) { s in
                        ForEach(Array(zip(labels, s.values).enumerated()), id: \.offset) { _, point in
                            if card.chart == "bar" { BarMark(x: .value("x", point.0), y: .value(card.unit ?? "y", point.1)).foregroundStyle(by: .value("Series", s.name)).position(by: .value("Series", s.name)) }
                            else { LineMark(x: .value("x", point.0), y: .value(card.unit ?? "y", point.1)).foregroundStyle(by: .value("Series", s.name)) }
                        }
                    }
                }
                .chartLegend(series.count > 1 ? .visible : .hidden).frame(height: 150)
            }
        }
        .padding(12).frame(maxWidth: .infinity, alignment: .leading).background(Color.fleetCard, in: RoundedRectangle(cornerRadius: 14))
        .textSelection(.enabled) // off by default for a Text: without it nothing on a card can be selected
    }
}

/// Copies `text` and shows a tick for a moment. The caller picks the style.
struct CopyButton: View {
    let text: String
    var label = "Copy"
    @State private var copied = false
    var body: some View {
        Button(label, systemImage: copied ? "checkmark" : "doc.on.doc") {
            Clipboard.copy(text); copied = true
            Task { try? await Task.sleep(for: .seconds(1.2)); copied = false }
        }.font(.caption2).help("Copy")
    }
}

/// What Opti keeps between conversations, and the routines it runs. Under More.
struct OptiSettings: View {
    @Environment(Fleet.self) private var fleet
    @State private var memory: String?
    @State private var saved = ""
    @State private var note = ""
    @State private var routines: [Routine] = []
    struct Routine: Codable, Identifiable, Hashable { var id: String { name }; let name: String; let prompt: String; let at: String; let nextRun: Int? }

    var body: some View {
        Form {
            Section {
                if memory != nil {
                    FormField("Nothing yet.", text: Binding(get: { memory ?? "" }, set: { memory = $0 }), axis: .vertical).lineLimit(6...24).font(.footnote.monospaced()).autocorrectionDisabled()
                    Button(note.isEmpty ? "Save" : note) {
                        guard let client = fleet.client, let text = memory else { return }
                        Task {
                            do { try await client.run("PUT", "/api/opti/memory", ["text": text, "base": saved]); saved = text; note = "Saved"; try? await Task.sleep(for: .seconds(1.5)); note = "" }
                            catch { fleet.toast = error.localizedDescription } // the server refuses a stale edit; your text stays here
                        }
                    }.disabled(memory == saved)
                } else { Text("Loading…").foregroundStyle(.secondary) }
            } header: { Text("Opti's memory") } footer: { Text("What Opti keeps between conversations. Say \u{201C}remember…\u{201D} or \u{201C}forget…\u{201D} to it, or edit here.") }
            Section {
                ForEach(routines) { r in
                    VStack(alignment: .leading, spacing: 2) {
                        HStack { Text(r.name).fontWeight(.semibold); Spacer(); Text(r.at.isEmpty ? "When you ask" : "Daily at \(r.at)").font(.caption).foregroundStyle(.secondary) }
                        Text(r.prompt).font(.footnote).foregroundStyle(.secondary).lineLimit(3)
                    }
                    .swipeActions { Button("Delete", role: .destructive) { remove(r) } }
                    .contextMenu { Button("Delete", role: .destructive) { remove(r) } }
                }
                if routines.isEmpty { Text("No routines. Ask Opti to make one, like \u{201C}every morning at 8, give me a brief\u{201D}.").font(.footnote).foregroundStyle(.secondary) }
            } header: { Text("Routines") }
        }
        .formStyle(.grouped)
        .navigationTitle("Opti")
        .task {
            struct Mem: Decodable { let text: String }
            if let m: Mem = try? await fleet.client?.get("/api/opti/memory") { memory = m.text; saved = m.text }
            routines = (try? await fleet.client?.get("/api/opti/routines")) ?? []
        }
    }
    private func remove(_ r: Routine) {
        guard let client = fleet.client else { return }
        Task { do { try await client.run("DELETE", "/api/opti/routines/\(FleetClient.enc(r.name))"); routines.removeAll { $0.name == r.name } } catch { fleet.toast = error.localizedDescription } }
    }
}
