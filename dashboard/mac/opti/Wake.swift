// "Hey Opti": an on-device recogniser that listens while Opti.app is idle. Nothing it hears leaves this file until the
// phrase is heard; then the same open mic goes on into the conversation (Speech.adopt) until your first turn ends.
import AppKit
import AVFoundation
import Speech

final class Wake {
    var onWake: (String) -> Void = { _ in }  // the phrase, and what followed it so far
    var onWords: (String) -> Void = { _ in } // after the phrase: everything since it, as it grows
    var onMute: (String) -> Void = { _ in }  // "Opti, stop listening"
    var onCamera: (Bool) -> Void = { _ in }  // "Opti, camera on" or "camera off"
    var onLost: () -> Void = {}              // the recogniser died after the phrase: no more words come from here
    var onChange: () -> Void = {}            // `listening` or `problem` changed
    private(set) var listening = false
    private(set) var problem: String?
    private(set) var wanted = false

    private var session: Task<Void, Never>?
    private var engine: AVAudioEngine?
    private var analyzer: SpeechAnalyzer?
    private var retry: DispatchWorkItem?
    private var pause: DispatchWorkItem?
    private var stuck: DispatchWorkItem?
    private var delay = 1.0
    private var awake = false
    private var heardAny = false
    private var skip = 0               // words up to the end of the phrase, for when a later guess respells it
    private var done = ""              // this utterance's settled text
    private var text = ""              // this utterance so far
    private var heardTo = CMTime.zero
    private var cut = CMTime.positiveInfinity // after a silence: a result starting past here is a new utterance

    init() {
        // a mic plugged in or out stops the engine, and sleep can too
        NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: nil, queue: .main) { [weak self] n in
            if let self, let e = self.engine, n.object as? AVAudioEngine === e { self.lost("The microphone changed") }
        }
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
            if let self, self.engine != nil { self.lost("The Mac was asleep") }
        }
    }

    func start() {
        guard !wanted else { return }
        wanted = true
        delay = 1
        open()
    }
    /// Lets go of the mic before it returns.
    func stop() {
        wanted = false
        retry?.cancel()
        close()
        report(false, nil)
    }

    private func open() {
        awake = false; heardAny = false; done = ""; text = ""; heardTo = .zero; cut = .positiveInfinity
        session = Task { @MainActor [weak self] in
            var why = "The recogniser stopped"
            do { try await self?.listen() } catch { why = error.localizedDescription }
            if !Task.isCancelled { self?.lost(why) }
        }
    }
    private func close() {
        session?.cancel(); session = nil
        pause?.cancel(); stuck?.cancel()
        engine?.inputNode.removeTap(onBus: 0)
        engine?.stop(); engine = nil
        if let a = analyzer { Task { await a.cancelAndFinishNow() } }
        analyzer = nil
    }
    private func lost(_ why: String) {
        guard wanted else { return }
        close()
        report(false, why)
        if awake { return onLost() } // the conversation opens its own mic
        let r = DispatchWorkItem { [weak self] in self?.open() }
        retry = r
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: r)
        delay = min(delay * 2, 60) // back to a second once it hears words
    }
    /// To ~/.fleet/opti-app.log: what the listener is doing, never what it heard.
    private func note(_ s: String) { FileHandle.standardError.write(Data("\(Date()) wake: \(s)\n".utf8)) }
    private func report(_ on: Bool, _ why: String?) {
        guard listening != on || problem != why else { return }
        listening = on; problem = why
        note(on ? "listening" : "off\(why.map { ": \($0)" } ?? "")")
        onChange()
    }

    @MainActor private func listen() async throws {
        var locale = await DictationTranscriber.supportedLocale(equivalentTo: .current)
        if locale == nil { locale = await DictationTranscriber.supportedLocale(equivalentTo: Locale(identifier: "en-US")) }
        guard let locale else { throw NSError(domain: "Opti.Wake", code: 1, userInfo: [NSLocalizedDescriptionKey: "On-device dictation isn't available"]) }
        let ears = DictationTranscriber(locale: locale, contentHints: [], transcriptionOptions: [.punctuation], reportingOptions: [.volatileResults], attributeOptions: [])
        if let model = try await AssetInventory.assetInstallationRequest(supporting: [ears]) { // Apple's speech model, once
            try Task.checkCancellation()
            report(false, "Downloading Apple's speech model")
            try await model.downloadAndInstall()
        }
        let analyzer = SpeechAnalyzer(modules: [ears])
        let hints = AnalysisContext()
        hints.contextualStrings[.general] = ["Hey Opti", "Opti"] // without these it writes "Hey auntie"
        try await analyzer.setContext(hints)
        let converter = try await AnalyzerInputConverter.converter(compatibleWith: [ears])
        let (audio, feed) = AsyncStream.makeStream(of: AnalyzerInput.self, bufferingPolicy: .bufferingNewest(500)) // a stuck recogniser must not pile up audio
        try await analyzer.start(inputSequence: audio)
        guard !Task.isCancelled else { return await analyzer.cancelAndFinishNow() } // stopped while this was setting up: never open the mic
        self.analyzer = analyzer
        let engine = AVAudioEngine()
        self.engine = engine
        let input = engine.inputNode
        try input.__installTap(onBus: 0, bufferSize: 4096, format: input.outputFormat(forBus: 0), error: ()) { buf, _ in // the same throwing tap as Speech.swift
            do { for i in try converter.convert(buf, at: nil) { feed.yield(i) } } catch { feed.finish() } // ends the results below, so it starts over
        }
        engine.prepare()
        try engine.start()
        report(true, nil)
        settle(after: 30)
        for try await r in ears.results {
            guard !Task.isCancelled else { return }
            take(String(r.text.characters), from: r.range.start, to: r.range.end, final: r.isFinal)
        }
    }

    private func take(_ said: String, from: CMTime, to: CMTime, final: Bool) {
        stuck?.cancel()
        delay = 1
        if !heardAny { heardAny = true; note("hearing words") } // sound is arriving and being turned into text
        if from >= cut { done = ""; cut = .positiveInfinity }
        heardTo = to
        let now = [done, said.trimmingCharacters(in: .whitespacesAndNewlines)].filter { !$0.isEmpty }.joined(separator: " ")
        if final { done = now }
        let grew = now != text
        text = now
        if awake { return onWords(wakeMatch(now) ?? words(now).dropFirst(skip).first.map { String(now[$0.startIndex...]) } ?? "") }
        if final, stopsListening(now) { return onMute(now) }
        if final, let on = cameraSwitch(now, byName: true) { return onCamera(on) }
        if let rest = wakeMatch(now) {
            if rest.isEmpty, !final { if grew { settle(after: 0.5) }; return } // "optimal" reads "Opti" for a moment while it is being said
            awake = true; cut = .positiveInfinity
            skip = words(now).count - words(rest).count
            pause?.cancel()
            note("woke")
            return onWake(rest)
        }
        if grew { settle(after: 1) }
    }

    /// A second of silence (half, right after the phrase) ends the utterance: asking for its final text often turns "he often" back into "hey Opti".
    /// In a longer silence the same question, every 30 s, finds out whether the recogniser still answers.
    private func settle(after seconds: Double) {
        pause?.cancel()
        let p = DispatchWorkItem { [weak self] in
            guard let self, let analyzer = self.analyzer else { return }
            if seconds < 30 { cut = heardTo }
            let s = DispatchWorkItem { [weak self] in self?.lost("The recogniser stopped answering") }
            stuck = s
            DispatchQueue.main.asyncAfter(deadline: .now() + 5, execute: s)
            Task { @MainActor in if (try? await analyzer.finalize(through: nil)) != nil { s.cancel() } }
            settle(after: 30)
        }
        pause = p
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: p)
    }
}
