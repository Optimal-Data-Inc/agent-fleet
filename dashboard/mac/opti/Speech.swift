// The mic and Apple's on-device speech recognizer for Opti.app, plus the hands-free pause rule.
// Spec: docs/specs/2026-11-08-opti-mac-design.md §1.
import AVFoundation
import Speech

struct PauseSettings {
    var tapMs = 300       // press→release within this is a tap, longer is a hold
    var pauseMs = 2000    // hands-free: silence that ends your turn
    var thinkMs = 8000    // extra wait when you trailed off on a connector or filler
    var silenceMs = 10000 // ceiling: send what we have after this much silence
    var followupMs = 8000 // after "Hey Opti" or her reply: time to start talking before she goes back to waiting for the phrase
}

let trailingWords: Set<String> = ["and", "or", "but", "so", "then", "because", "like", "um", "uh", "if", "when", "that", "which", "with", "to", "the", "a"]
let sendWords = ["go ahead"] // ponytail: only after a 400 ms pause (never on a streaming partial), and only at the very end

/// Hands-free: does `silenceMs` of quiet after `text` end the turn?
func turnEnds(_ text: String, silenceMs: Int, _ s: PauseSettings) -> Bool {
    let last = text.lowercased().split(whereSeparator: { !$0.isLetter && !$0.isNumber && $0 != "'" }).last.map(String.init) ?? ""
    let wait = trailingWords.contains(last) ? s.pauseMs + s.thinkMs : s.pauseMs
    return silenceMs >= min(wait, s.silenceMs)
}

/// How long a conversation stays open with nobody talking. Once you have started, and in one you tapped for, it is two minutes: the turn rules above end your turn long before that.
func openMs(woke: Bool, talking: Bool, _ s: PauseSettings) -> Int { woke && !talking ? s.followupMs : 120_000 }

/// A web page hash ("#/agent/importer") as the native app's own link. Plain fleet://opti also starts its mic, and that one is for widgets.
func fleetLink(_ hash: String) -> String {
    let path = hash.drop { $0 == "#" || $0 == "/" }
    return "fleet://" + (path.isEmpty ? "agents" : path == "opti" ? "opti/chat" : String(path))
}

/// "… go ahead" at the end means send now. Returns the text without it, or nil.
func sendNow(_ text: String) -> String? {
    let drop = CharacterSet.whitespacesAndNewlines.union(.punctuationCharacters)
    let t = text.trimmingCharacters(in: drop)
    let lower = t.lowercased()
    for w in sendWords where lower.hasSuffix(w) {
        let before = lower.index(lower.endIndex, offsetBy: -w.count)
        if before != lower.startIndex, lower[lower.index(before: before)].isLetter { continue } // "…ago ahead" inside a word
        let cut = t.index(t.endIndex, offsetBy: -w.count)
        return String(t[..<cut]).trimmingCharacters(in: drop)
    }
    return nil
}

// Talking over her, the same rules and cases as app/Shared/Opti.swift and dashboard/web/src/speech.ts.
enum Yield { case ignore, pause, stop }
let secondWordMs = 1000
/// What `count` words that aren't hers mean: while she speaks the first pauses her and a second stops her; silent, it takes three.
func yield(to count: Int, speaking: Bool) -> Yield {
    if speaking { return count >= 2 ? .stop : count == 1 ? .pause : .ignore }
    return count >= 3 ? .stop : .ignore
}
func words(_ s: String) -> [Substring] { s.split { !$0.isLetter && !$0.isNumber && $0 != "'" && $0 != "’" } }
/// Which words of `heard` aren't her own voice coming back: her echo keeps her order, so what doesn't line up is you.
func notHers(_ heard: String, over spoken: String) -> [Int] {
    let norm: (String) -> [String] = { words($0).map { $0.lowercased().replacing("’", with: "'") } }
    return norm(heard).difference(from: norm(spoken)).insertions.map { if case .insert(let at, _, _) = $0 { at } else { 0 } }
}
/// The words of `heard` that are yours, without hers in between.
func stray(_ heard: String, over spoken: String, first: Int = .max) -> String {
    let w = words(heard)
    return notHers(heard, over: spoken).prefix(first).map { String(w[$0]) }.joined(separator: " ")
}
/// What you said: the strays from before, then all of `heard` from your first word past them. Empty when it is all her.
func yours(_ heard: String, over spoken: String, past strays: Int = 0, kept: String = "") -> String {
    let new = notHers(heard, over: spoken)
    guard !new.isEmpty else { return "" }
    let past = min(strays, new.count - 1) // the recogniser took a word back: what is left still goes
    return [kept, stray(heard, over: spoken, first: past), String(heard[words(heard)[new[past]].startIndex...])].filter { !$0.isEmpty }.joined(separator: " ")
}

// "Hey Opti". Each name is one dictation wrote for "Opti" ("auntie", "apti", "OT", "Aunt TT") or another way to spell it.
// Every entry is a way to wake her by accident: no ordinary words ("he often" is a common miss, and far too common a phrase).
let optiNames = ["opti", "opty", "optie", "optee", "apti", "auntie", "aunty", "aunt tt", "ot"]
private let named = "(?:\(optiNames.joined(separator: "|")))"
private let wakePhrase = try! Regex("(?:^|[.!?…\\n])[\\s\\p{P}]*(?:hey|hay)[\\s\\p{P}]*\(named)(?![\\p{L}\\p{N}'’])[\\s\\p{P}]*").ignoresCase()
/// What followed "Hey Opti" ("" when nothing did yet), or nil without it. Only at the start of `text` or of a sentence in it.
func wakeMatch(_ text: String) -> String? {
    (try? wakePhrase.firstMatch(in: text)).map { String(text[$0.range.upperBound...]) }
}
private let stopPhrase = try! Regex("(?:(?:hey |hay )?\(named) )?(?:please |can you |could you |okay |ok )*(?:stop listening|quit listening|don't listen|do not listen|mute yourself)(?: to me| now| for now| anymore| please| \(named))*")
/// "Opti, stop listening" and nothing else. Her name is optional: dictation often drops it at the start of a sentence.
func stopsListening(_ text: String) -> Bool {
    (try? stopPhrase.wholeMatch(in: words(text.lowercased().replacing("’", with: "'")).joined(separator: " "))) != nil
}
private let cameraPhrase: Regex<AnyRegexOutput> = {
    let it = "(?:the |my )?(?:camera|hand gestures?|gestures?)"
    return try! Regex("((?:hey |hay )?\(named) )?(?:please |can you |could you |okay |ok )*(?:(?:turn |switch )?\(it) (on|off)|(?:turn|switch) (on|off) \(it))(?: please| now| for me| \(named))*")
}()
/// "Opti, camera on" (true) or "camera off" (false) and nothing else. `byName`: overheard outside a conversation, where turning it on needs her name.
func cameraSwitch(_ text: String, byName: Bool = false) -> Bool? {
    let said = words(text.lowercased().replacing("’", with: "'")).joined(separator: " ")
    guard let m = try? cameraPhrase.wholeMatch(in: said), let way = m[2].substring ?? m[3].substring else { return nil }
    if way == "off" { return false }
    return byName && m[1].substring == nil && !optiNames.contains { said.hasSuffix(" " + $0) } ? nil : true
}

/// The loudest sample a microphone has delivered, for telling a silent mic from a quiet room. Written on the audio thread.
final class Level {
    var peak: Float = 0
    func hear(_ buf: AVAudioPCMBuffer) {
        guard let d = buf.floatChannelData?[0] else { return }
        var i = 0
        while i < Int(buf.frameLength) { let v = abs(d[i]); if v > peak { peak = v }; i += 8 }
    }
}

final class Speech {
    enum Turn { case yours, thinking, speaking }
    var onPartial: (String) -> Void = { _ in }
    var onTurnEnd: (String) -> Void = { _ in }   // hands-free only: the pause rule or "go ahead" decided you're done
    var onHold: () -> Void = {}                  // hands-free, her turn: your first word, she waits for a second
    var onRelease: () -> Void = {}               // no second word came: she goes on
    var onInterrupt: (Bool) -> Void = { _ in }   // you talked over her; true: while she was reading out her reply
    var onError: (String) -> Void = { _ in }     // recognizer errors, and the one-time "no on-device speech" notice
    var settings = PauseSettings()
    private(set) var handsFree = false

    private let engine = AVAudioEngine()
    private let recognizer = SFSpeechRecognizer(locale: Locale.current) ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US"))!
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var heard = ""
    private var lastWordsAt = Date()
    private var timer: Timer?
    private var turn = Turn.yours
    private var reached = false // the server has her turn: before that, stopping it would lose your words
    private var spoken = ""     // what she has said this turn, to tell her voice from yours
    private var strays = 0      // words of yours in `heard` that didn't stop her
    private var kept = ""       // the same from the recognisers before this one
    private var held = false
    private var doubt: DispatchWorkItem?
    private var said: String { yours(heard, over: spoken, past: strays, kept: kept) }
    private var warnedOnDevice = false
    private var plainMic = false // echo cancelling gave silence here: the plain mic and the word filter do the job until the app restarts
    private var level: Level?
    private var noted = false // one "hearing words" log line per recogniser
    private var feeder: (() -> Void)? // set while the wake listener's mic supplies the words; calling it closes that mic
    var fed: Bool { feeder != nil }
    private var pending: (() -> Void)? // set while waiting for the final transcript; calling it delivers it

    /// Microphone and Speech Recognition, asked the first time. Calls back on the main thread.
    static func authorized(_ done: @escaping (Bool) -> Void) {
        SFSpeechRecognizer.requestAuthorization { s in
            guard s == .authorized else { return DispatchQueue.main.async { done(false) } }
            AVCaptureDevice.requestAccess(for: .audio) { ok in DispatchQueue.main.async { done(ok) } }
        }
    }

    func start(handsFree: Bool) throws {
        stopAll()
        if !recognizer.supportsOnDeviceRecognition {
            if !warnedOnDevice { warnedOnDevice = true; onError("On-device speech isn't available for this language") }
            throw NSError(domain: "Opti.Speech", code: 1, userInfo: [NSLocalizedDescriptionKey: "On-device speech isn't available for this language"])
        }
        self.handsFree = handsFree
        let input = engine.inputNode
        // echo cancellation (what FaceTime uses): hands-free, the mic must not hear Opti's own voice from the speakers
        let cancelling = handsFree && !plainMic
        try input.setVoiceProcessingEnabled(cancelling)
        if cancelling { // voice processing ducks other audio by default: leave the music and Opti's voice at full volume
            input.voiceProcessingOtherAudioDuckingConfiguration = AVAudioVoiceProcessingOtherAudioDuckingConfiguration(enableAdvancedDucking: false, duckingLevel: .min)
            _ = engine.mainMixerNode // echo cancelling is one unit for in and out: with no output side the input can stay silent
        }
        let level = Level()
        self.level = level
        do {
            try beginTask()
            engine.prepare()
            try engine.start()
        } catch { stopAll(); throw error }
        let f = input.outputFormat(forBus: 0)
        note("open, hands-free \(handsFree), echo cancelling \(cancelling), \(Int(f.sampleRate)) Hz, \(f.channelCount) ch")
        if cancelling { // this Mac's echo-cancelled mic has given pure silence: find out early and fall back to the plain one
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { [weak self] in
                guard let self, self.level === level, self.handsFree else { return }
                self.note("loudest sample in 2.5 s: \(level.peak)")
                guard level.peak < 0.0005 else { return }
                self.plainMic = true
                self.note("echo-cancelled mic is silent: using the plain mic")
                let (t, sp, k) = (self.turn, self.spoken, self.kept) // reopening must not forget whose turn it is or what she has said
                do { try self.start(handsFree: true); self.turn = t; self.spoken = sp; self.kept = k } catch { self.onError(error.localizedDescription) }
            }
        }
        if handsFree { startTicking() }
    }
    private func startTicking() {
        let t = Timer(timeInterval: 0.25, repeats: true) { [weak self] _ in self?.tick() }
        RunLoop.main.add(t, forMode: .common) // keeps ticking while a menu or drag holds the run loop
        timer = t
    }

    /// "Hey Opti": the mic that heard it goes on hearing you until this turn ends, so no word falls between two mics.
    func adopt(close: @escaping () -> Void) {
        stopAll()
        handsFree = true
        heard = ""
        lastWordsAt = Date()
        feeder = close
        startTicking()
    }
    func feed(_ text: String) { if fed { gotWords(text) } }
    /// That mic died: open our own. Words already heard go at the pause first.
    func feedLost() {
        guard fed, pending == nil, said.isEmpty else { return }
        listenAgain()
    }
    /// A fresh transcript for the next turn; after "Hey Opti" that is where our own, echo-cancelled mic takes over. A mic that failed is tried again.
    private func listenAgain(tries: Int = 3) {
        do { if fed || !engine.isRunning { try start(handsFree: true) } else { try beginTask() } } catch {
            // right after the "Hey Opti" mic closes, the echo-cancelled one can refuse to open for a moment: without another try she is deaf for the follow-up
            note("reopen failed (\(error.localizedDescription)), \(tries - 1) more tries")
            guard tries > 1 else { return onError(error.localizedDescription) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in if let self, self.handsFree, self.task == nil { self.listenAgain(tries: tries - 1) } }
        }
    }
    /// To ~/.fleet/opti-app.log: what the conversation's mic is doing, never what it heard.
    private func note(_ s: String) { FileHandle.standardError.write(Data("\(Date()) mic: \(s)\n".utf8)) }

    /// Hold released: close the mic, wait (up to 600 ms) for the final transcript, hand it over on main.
    func stop(_ done: @escaping (String) -> Void) {
        doubt?.cancel(); turn = .yours // nothing heard from here on may talk over her
        guard task != nil else { stopAll(); return DispatchQueue.main.async { done("") } }
        awaitFinal(closeMic: true) { [self] text in
            done(text)
            heard = ""
            stopAll()
        }
    }

    /// Held during a hands-free conversation, released: the turn ends now with the final transcript, then listening resumes.
    func forceTurnEnd() {
        guard handsFree else { return }
        awaitFinal(closeMic: false) { [self] text in
            listenAgain()
            if !text.isEmpty { onTurnEnd(text) }
        }
    }

    /// Ends the audio and waits for the recognizer's final result (or 600 ms); `done` runs once, on main.
    private func awaitFinal(closeMic: Bool, _ done: @escaping (String) -> Void) {
        let old = pending; pending = nil; old?() // a superseded waiter gets its own session's text now
        request?.endAudio()
        if closeMic {
            engine.inputNode.removeTap(onBus: 0)
            if engine.isRunning { engine.stop() }
        }
        var fired = false
        let finish = { [weak self] in
            guard !fired, let self else { return }
            fired = true
            pending = nil
            done(said)
        }
        pending = finish
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { finish() }
    }

    private func beginTask() throws {
        task?.cancel()
        request?.endAudio()
        if turn != .yours { kept = [kept, stray(heard, over: spoken)].filter { !$0.isEmpty }.joined(separator: " ") }
        else { spoken = "" } // a fresh recogniser in your turn hears only you
        heard = ""; strays = 0
        lastWordsAt = Date()
        noted = false
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        req.requiresOnDeviceRecognition = true
        request = req
        let input = engine.inputNode
        input.removeTap(onBus: 0)
        // echo cancelling hands over several channels on this Mac (7), and the recogniser hears nothing in those: give it the first, which is the cleaned-up voice
        let format = input.outputFormat(forBus: 0)
        let mono = format.channelCount > 1 ? AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: format.sampleRate, channels: 1, interleaved: false) : nil
        try input.__installTap(onBus: 0, bufferSize: 1024, format: format, error: ()) { [level] buf, _ in // macOS 27 throwing tap (Swift-refined name)
            level?.hear(buf)
            guard let mono, let from = buf.floatChannelData?[0], let one = AVAudioPCMBuffer(pcmFormat: mono, frameCapacity: buf.frameLength), let to = one.floatChannelData?[0] else { return req.append(buf) }
            to.update(from: from, count: Int(buf.frameLength))
            one.frameLength = buf.frameLength
            req.append(one)
        }
        task = recognizer.recognitionTask(with: req) { [weak self] result, error in
            let text = result?.bestTranscription.formattedString
            let final = result?.isFinal ?? false
            let failure = error?.localizedDescription
            DispatchQueue.main.async {
                // a stale callback (finished request, or our own cancel) must not touch state
                guard let self, self.request === req else { return }
                if let text { if !self.noted { self.noted = true; self.note("hearing words") }; self.gotWords(text) }
                if final, let p = self.pending { return p() }
                // the recognizer ended on its own: send what it heard (if anything) and listen again, so hands-free never goes deaf
                if final, self.handsFree { return self.endTurn(self.turn == .yours ? self.said : "") }
                guard let failure else { return }
                if let p = self.pending { return p() } // ended on purpose: deliver what we have
                self.onError(failure)
                if self.handsFree { // retry at most twice a second, only if this request is still the current one
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                        guard self.request === req, self.handsFree, self.pending == nil, self.turn != .yours || self.said.isEmpty else { return } // words of yours go at the pause first
                        do { try self.beginTask() } catch { self.onError(error.localizedDescription) }
                    }
                }
            }
        }
    }

    private func gotWords(_ text: String) {
        guard text != heard, !text.isEmpty else { return }
        heard = text
        lastWordsAt = Date()
        if turn == .yours { if !said.isEmpty { onPartial(said) } } else { overhear() }
    }

    // ---------- her turn (set by the shell from the page's messages) ----------
    /// Your words went off: everything kept so far went with them.
    func sent() { spoken = ""; kept = ""; heard = ""; strays = 0; reached = false; turn = .thinking }
    func started() { reached = true; overhear() }
    func speaking(_ text: String) {
        guard turn != .yours else { return } // a late message from the reply you cut off
        if turn == .thinking { strays = notHers(heard, over: spoken).count; turn = .speaking }
        spoken += " " + text
    }
    func quiet() { if turn == .speaking { turn = .thinking } } // perhaps for as long as a tool runs
    /// She's done. Words of yours that didn't stop her wait for what you say next.
    func finished() {
        guard handsFree, turn != .yours else { return }
        release()
        listenAgain()
        turn = .yours; spoken = ""
    }
    func interrupt() {
        doubt?.cancel(); held = false // the page drops her audio, so there is nothing to let go
        let speaking = turn == .speaking
        turn = .yours
        lastWordsAt = Date()
        onInterrupt(speaking)
        if !said.isEmpty { onPartial(said) }
    }

    private func overhear() {
        guard turn != .yours else { return }
        let count = notHers(heard, over: spoken).count
        strays = min(strays, count) // the recogniser took a word back
        switch yield(to: count - strays, speaking: turn == .speaking) {
        case .stop:
            doubt?.cancel()
            if reached { interrupt() } // else the moment it gets there: started() calls this again
        case .pause: if !held { held = true; onHold(); settle(afterMs: secondWordMs) }
        case .ignore: if turn == .thinking, count > strays { settle(afterMs: settings.pauseMs) }
        }
    }
    /// Nothing followed: she goes on, and those words wait for what you say next.
    private func settle(afterMs ms: Int) {
        doubt?.cancel()
        let d = DispatchWorkItem { [weak self] in
            guard let self else { return }
            strays = notHers(heard, over: spoken).count
            release()
        }
        doubt = d
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(ms), execute: d)
    }
    private func release() { doubt?.cancel(); if held { held = false; onRelease() } }

    private func tick() {
        let said = self.said
        guard handsFree, pending == nil, turn == .yours, !said.isEmpty else { return } // her turn: your silence doesn't count
        let silence = Int(Date().timeIntervalSince(lastWordsAt) * 1000)
        if silence >= 400, let cut = sendNow(said) { return endTurn(cut.isEmpty ? said : cut) } // on its own it is the answer to a card or a draft
        if turnEnds(said, silenceMs: silence, settings) { endTurn(said) }
    }

    private func endTurn(_ text: String) {
        listenAgain() // the engine keeps running
        if !text.isEmpty { onTurnEnd(text) }
    }

    private func stopAll() {
        timer?.invalidate(); timer = nil
        let close = feeder; feeder = nil; close?()
        let p = pending; pending = nil; p?()
        release(); turn = .yours; spoken = ""; kept = ""; strays = 0
        task?.cancel(); task = nil
        request?.endAudio(); request = nil
        engine.inputNode.removeTap(onBus: 0)
        if engine.isRunning { engine.stop() }
        // left on, echo cancelling keeps hold of the microphone and the "Hey Opti" listener hears nothing usable after a conversation
        try? engine.inputNode.setVoiceProcessingEnabled(false)
    }
}
