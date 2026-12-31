// The mic and Apple's on-device speech recognizer for Opti.app, plus the hands-free pause rule.
// Spec: docs/specs/2026-11-08-opti-mac-design.md §1.
import AVFoundation
import Speech

struct PauseSettings {
    var tapMs = 300       // press→release within this is a tap, longer is a hold
    var pauseMs = 2000    // hands-free: silence that ends your turn
    var thinkMs = 8000    // extra wait when you trailed off on a connector or filler
    var silenceMs = 10000 // ceiling: send what we have after this much silence
}

let trailingWords: Set<String> = ["and", "or", "but", "so", "then", "because", "like", "um", "uh", "if", "when", "that", "which", "with", "to", "the", "a"]
let sendWords = ["go ahead"] // ponytail: only after a 400 ms pause (never on a streaming partial), and only at the very end

/// Hands-free: does `silenceMs` of quiet after `text` end the turn?
func turnEnds(_ text: String, silenceMs: Int, _ s: PauseSettings) -> Bool {
    let last = text.lowercased().split(whereSeparator: { !$0.isLetter && !$0.isNumber && $0 != "'" }).last.map(String.init) ?? ""
    let wait = trailingWords.contains(last) ? s.pauseMs + s.thinkMs : s.pauseMs
    return silenceMs >= min(wait, s.silenceMs)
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

final class Speech {
    var onPartial: (String) -> Void = { _ in }
    var onTurnEnd: (String) -> Void = { _ in }   // hands-free only: the pause rule or "go ahead" decided you're done
    var onInterrupt: (String) -> Void = { _ in } // hands-free, Opti speaking, three or more words heard (once per utterance)
    var onError: (String) -> Void = { _ in }     // recognizer errors, and the one-time "no on-device speech" notice
    var optiSpeaking = false {                    // set by the shell from the page's speaking/idle messages
        didSet { if !optiSpeaking { interrupted = false } }
    }
    var settings = PauseSettings()
    private(set) var handsFree = false

    private let engine = AVAudioEngine()
    private let recognizer = SFSpeechRecognizer(locale: Locale.current) ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US"))!
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var heard = ""
    private var lastWordsAt = Date()
    private var timer: Timer?
    private var interrupted = false
    private var warnedOnDevice = false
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
        try input.setVoiceProcessingEnabled(handsFree)
        if handsFree { // voice processing ducks other audio by default: leave the music and Opti's voice at full volume
            input.voiceProcessingOtherAudioDuckingConfiguration = AVAudioVoiceProcessingOtherAudioDuckingConfiguration(enableAdvancedDucking: false, duckingLevel: .min)
        }
        do {
            try beginTask()
            engine.prepare()
            try engine.start()
        } catch { stopAll(); throw error }
        if handsFree {
            let t = Timer(timeInterval: 0.25, repeats: true) { [weak self] _ in self?.tick() }
            RunLoop.main.add(t, forMode: .common) // keeps ticking while a menu or drag holds the run loop
            timer = t
        }
    }

    /// Hold released: close the mic, wait (up to 600 ms) for the final transcript, hand it over on main.
    func stop(_ done: @escaping (String) -> Void) {
        guard task != nil else { return DispatchQueue.main.async { done("") } }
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
            do { try beginTask() } catch { onError(error.localizedDescription) }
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
            done(heard)
        }
        pending = finish
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { finish() }
    }

    private func beginTask() throws {
        task?.cancel()
        request?.endAudio()
        heard = ""
        lastWordsAt = Date()
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        req.requiresOnDeviceRecognition = true
        request = req
        let input = engine.inputNode
        input.removeTap(onBus: 0)
        try input.__installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0), error: ()) { buf, _ in req.append(buf) } // macOS 27 throwing tap (Swift-refined name); switch to the refined name when AVFAudio ships one
        task = recognizer.recognitionTask(with: req) { [weak self] result, error in
            let text = result?.bestTranscription.formattedString
            let final = result?.isFinal ?? false
            let failure = error?.localizedDescription
            DispatchQueue.main.async {
                // a stale callback (finished request, or our own cancel) must not touch state
                guard let self, self.request === req else { return }
                if let text { self.gotWords(text) }
                if final, let p = self.pending { return p() }
                // the recognizer ended on its own: send what it heard (if anything) and listen again, so hands-free never goes deaf
                if final, self.handsFree { return self.endTurn(self.heard) }
                guard let failure else { return }
                if let p = self.pending { return p() } // ended on purpose: deliver what we have
                self.onError(failure)
                if self.handsFree { // retry at most once a second, only if this request is still the current one
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
                        guard self.request === req, self.handsFree, self.pending == nil else { return }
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
        onPartial(text)
        guard handsFree else { return }
        if optiSpeaking, !interrupted, text.split(separator: " ").count >= 3 { interrupted = true; onInterrupt(text) }
    }

    private func tick() {
        guard handsFree, pending == nil, !heard.isEmpty else { return }
        if optiSpeaking { lastWordsAt = Date(); return } // Opti talking: your silence doesn't count
        let silence = Int(Date().timeIntervalSince(lastWordsAt) * 1000)
        if silence >= 400, let cut = sendNow(heard) { return endTurn(cut) }
        if turnEnds(heard, silenceMs: silence, settings) { endTurn(heard) }
    }

    private func endTurn(_ text: String) {
        do { try beginTask() } catch { onError(error.localizedDescription) } // a fresh transcript for the next turn; the engine keeps running
        if !text.isEmpty { onTurnEnd(text) }
    }

    private func stopAll() {
        timer?.invalidate(); timer = nil
        let p = pending; pending = nil; p?()
        task?.cancel(); task = nil
        request?.endAudio(); request = nil
        engine.inputNode.removeTap(onBus: 0)
        if engine.isRunning { engine.stop() }
    }
}
