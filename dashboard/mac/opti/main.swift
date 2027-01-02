// Opti.app: hold ⌃⌥Space to talk to Opti, tap it or say "Hey Opti" for a hands-free conversation. The turn itself runs in the dashboard's
// #/hud page inside the panel; this app is the hotkey, the mic, on-device speech and the window.
// Spec: docs/specs/2026-11-08-opti-mac-design.md. Built and installed by `fleet mac app install`.
import AppKit

let home = FileManager.default.homeDirectoryForCurrentUser
let fleetDir = ProcessInfo.processInfo.environment["FLEET_DIR"].map { URL(fileURLWithPath: $0) } ?? home.appendingPathComponent(".fleet")
struct Config: Decodable { var port: Int; var key: String }
let config = try? JSONDecoder().decode(Config.self, from: Data(contentsOf: fleetDir.appendingPathComponent("config.json")))

final class Shell: NSObject, NSApplicationDelegate {
    enum State { case idle, holding, sending, listening, speaking } // listening/speaking: a hands-free conversation
    var state = State.idle { didSet { if state == .idle { woke = false; followup = false }; tendWake() } }
    var woke = false     // "Hey Opti" started this conversation: it closes soon after her reply
    var followup = false // your words come after or over her reply without the phrase, so they may be for someone else
    var pressedAt = Date()
    var endAfterIdle = false
    let hotkey = Hotkey()
    let speech = Speech()
    let wake = Wake()
    let hands = Hands()
    var thread: Int? // the conversation whose Flow a swipe moves
    var wakeOn = false // the setting; off until it is read, in case you turned it off
    var muted = UserDefaults.standard.bool(forKey: "muted") { didSet { UserDefaults.standard.set(muted, forKey: "muted"); tendWake() } }
    var asking = false
    var allowed: Bool? // Microphone and Speech Recognition; nil until asked
    var panel: Panel!
    var status: StatusItem!
    var notify: Notify!
    var base: URL!
    var key = ""
    var settings = PauseSettings()
    var quietTimer: Timer?
    var fleetURL: URL! // Open Fleet in the Dock app: the installer's first argument (the tailnet name when there is one), else the local server

    func applicationDidFinishLaunching(_ n: Notification) {
        guard let c = config else {
            status = StatusItem(base: nil, key: "")
            status.note = "Run fleet mac app install"
            return
        }
        base = URL(string: "http://127.0.0.1:\(c.port)/")!
        fleetURL = CommandLine.arguments.count > 1 ? URL(string: CommandLine.arguments[1]) ?? base : base
        key = c.key
        panel = Panel(url: URL(string: "http://127.0.0.1:\(c.port)/?key=\(c.key)#/hud")!) // ?key= once: the server sets the cookie
        panel.onMessage = { [weak self] t, d in self?.fromPage(t, d) }
        status = StatusItem(base: base, key: key)
        status.onTalk = { [weak self] in self?.tapped() }
        status.onMute = { [weak self] in self?.muted.toggle() }
        status.openFleet = { [weak self] hash in self?.openFleet(hash) }
        status.hotkeyTaken = !hotkey.register()
        notify = Notify()
        notify.onOpen = { [weak self] url in self?.openFleet(url.firstIndex(of: "#").map { String(url[$0...]) } ?? "#/") }
        status.onAlert = { [weak self] title, body, url, tag in self?.notify.post(title: title, body: body, url: url, tag: tag) }
        hotkey.onEvent = { [weak self] e in if e == .pressed { self?.pressed() } else { self?.released() } }
        speech.onPartial = { [weak self] t in self?.heard(t) }
        speech.onTurnEnd = { [weak self] t in self?.turnEnded(t) }
        speech.onInterrupt = { [weak self] speaking in self?.interrupted(speaking: speaking) }
        speech.onHold = { [weak self] in self?.panel.hold() }
        speech.onRelease = { [weak self] in self?.panel.release() }
        speech.onError = { [weak self] m in self?.panel.note(m) }
        wake.onWake = { [weak self] rest in self?.woken(rest) }
        wake.onWords = { [weak self] t in self?.speech.feed(t) }
        wake.onLost = { [weak self] in self?.speech.feedLost() }
        wake.onMute = { [weak self] said in self?.mute(said) }
        wake.onCamera = { [weak self] on in self?.camera(on) }
        status.onGestures = { [weak self] in if let self { camera(!hands.on) } }
        hands.onChange = { [weak self] in if let self { status.camera = hands.on } }
        hands.onProblem = { [weak self] m, link in self?.tell(m, link: link) }
        hands.onSwipe = { [weak self] s in self?.swiped(s) }
        wake.onChange = { [weak self] in self?.showMic() }
        loadSettings()
        Timer.scheduledTimer(withTimeInterval: 10, repeats: true) { [weak self] _ in self?.loadSettings() } // turning "Hey Opti" off must reach a Mac nobody is touching
    }

    // ---------- "Hey Opti" ----------
    /// The wake listener runs exactly while nothing else uses the mic, the setting is on and it isn't muted.
    func tendWake() {
        guard status != nil else { return }
        if wakeOn, !muted, state == .idle {
            if !wake.wanted, !asking {
                asking = true
                Speech.authorized { [weak self] ok in
                    guard let self else { return }
                    asking = false
                    allowed = ok
                    if ok, wakeOn, !muted, state == .idle { wake.start() }
                    showMic()
                }
            }
        } else if !speech.fed { wake.stop() } // fed: its mic is still hearing your first turn, and Speech closes it
        showMic()
    }
    func showMic() {
        status.mic = state != .idle ? .talking : !wakeOn ? .off : muted ? .muted : wake.listening ? .listening
            : .waiting(allowed == false ? "allow Microphone and Speech Recognition in System Settings" : wake.problem ?? "starting")
    }
    func woken(_ rest: String) {
        guard state == .idle else { return }
        loadSettings()
        panel.stop(); panel.show(); panel.listen()
        speech.adopt { [weak self] in self?.wake.stop() }
        woke = true
        state = .listening
        armQuiet()
        speech.feed(rest)
    }
    /// "Opti, stop listening", said to the wake listener or in a conversation.
    func mute(_ said: String) {
        muted = true
        panel.show(); panel.listen(); panel.partial(said)
        panel.note("Muted. ⌃⌥Space still works; “Hey Opti” is back on from the menu bar.")
        if state == .idle { panel.fadeLater() } else { endConversation() }
    }

    // ---------- gestures: they only move the screen ----------
    func camera(_ on: Bool) {
        if on { hands.start() } else { hands.stop() } // the ✋ in the menu bar is the answer
    }
    func tell(_ text: String, link: String?) {
        if state == .idle { panel.show() }
        panel.note(text, link: link)
        if state == .idle { panel.fadeLater(20) } // time to read what to allow
    }
    func swiped(_ s: Swipe) {
        guard let thread else { return }
        var req = URLRequest(url: base.appendingPathComponent("api/opti/flow"))
        req.httpMethod = "POST"
        req.setValue(key, forHTTPHeaderField: "x-fleet-key")
        req.setValue("application/json", forHTTPHeaderField: "content-type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["thread_id": thread, "move": s.rawValue])
        URLSession.shared.dataTask(with: req).resume() // the server moves Fleet's screen; with no Flow open it refuses, and nothing happens
    }

    // ---------- the key ----------
    func pressed() {
        pressedAt = Date()
        loadSettings()
        switch state {
        case .idle, .sending:
            panel.stop()
            panel.show()
            panel.listen()
            state = .holding
            start(handsFree: false)
        case .holding, .listening, .speaking: break // decided on release
        }
    }
    func released() {
        let heldMs = Int(Date().timeIntervalSince(pressedAt) * 1000)
        switch state {
        case .holding:
            if heldMs <= settings.tapMs { // a tap: hands-free conversation (Speech.start tears the hold session down)
                state = .listening
                start(handsFree: true)
                armQuiet()
            } else {
                state = .sending
                speech.stop { [weak self] said in // waits for the recognizer's final words, so a quick release loses nothing
                    guard let self, self.state == .sending else { return }
                    if said.isEmpty { self.state = .idle; self.panel.note("Didn't catch that"); self.panel.fadeLater(2) }
                    else if stopsListening(said) { self.mute(said) }
                    else if let on = cameraSwitch(said) { self.state = .idle; self.panel.partial(said); self.panel.fadeLater(); self.camera(on) }
                    else { self.panel.say(said) }
                }
            }
        case .listening, .speaking:
            if heldMs <= settings.tapMs { endConversation() }
            else { if state == .speaking { speech.interrupt() }; followup = false; speech.forceTurnEnd() }
        case .idle, .sending: break
        }
    }
    /// The menu's Talk line: same as a tap.
    func tapped() {
        if state == .listening || state == .speaking { return endConversation() }
        panel.stop(); panel.show(); panel.listen()
        state = .listening
        start(handsFree: true)
        armQuiet()
    }

    // ---------- the mic ----------
    func start(handsFree: Bool) {
        Speech.authorized { [weak self] ok in
            guard let self else { return }
            guard ok else {
                self.state = .idle
                self.quietTimer?.invalidate()
                self.panel.note("Allow Microphone and Speech Recognition for Opti in System Settings", link: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone")
                self.panel.fadeLater()
                return
            }
            guard self.state == (handsFree ? .listening : .holding) else { return } // released before permission came back
            do { try self.speech.start(handsFree: handsFree) } catch { self.state = .idle; self.quietTimer?.invalidate(); self.panel.note("The microphone didn't start: \(error.localizedDescription)"); self.panel.fadeLater() }
        }
    }
    func heard(_ text: String) {
        panel.partial(text)
        if state == .listening { armQuiet(talking: true) }
    }
    func turnEnded(_ said: String) { // hands-free: the pause rule or "go ahead"
        guard state == .listening else { return }
        if stopsListening(said) { return mute(said) }
        if let on = cameraSwitch(said) { armQuiet(); return camera(on) }
        var said = said
        if followup, let rest = wakeMatch(said) { // "Hey Opti" again: for her, whatever came before it
            followup = false
            if rest.isEmpty { return armQuiet() }
            said = rest
        }
        state = .speaking
        quietTimer?.invalidate()
        speech.sent()
        panel.say(said, followup: followup)
        followup = false
    }
    func interrupted(speaking: Bool) { // you talked over her, or held the key while she answered
        panel.interrupt()
        followup = false // cutting in on her is talking to her: judging it "for someone else" left a real interruption unanswered
        endAfterIdle = false
        state = .listening
        armQuiet()
    }

    // ---------- the page ----------
    func fromPage(_ type: String, _ d: [String: Any]) {
        switch type {
        case "start": speech.started(); thread = d["thread"] as? Int
        case "speaking": speech.speaking(d["text"] as? String ?? "") // one sentence, as it is queued
        case "quiet": speech.quiet()
        case "idle", "error":
            speech.finished()
            if endAfterIdle { endAfterIdle = false; return endConversation() }
            if state == .speaking { state = .listening; followup = woke; armQuiet() }
            else if state == .sending { state = .idle; panel.end(); panel.fadeLater() } // a hold turn paused the music: end() brings it back
            else if state == .idle { panel.fadeLater() }
        case "cards": // the page counts its own pending cards
            let was = panel.cardPending
            panel.cardPending = (d["pending"] as? Int ?? 0) > 0
            if was, !panel.cardPending, state == .idle { panel.fadeLater() }
        case "open": if let hash = d["hash"] as? String, hash.hasPrefix("#/agent/") { openFleet(hash) } // a helper in the strip
        case "done":
            if d["ignored"] as? Bool == true, state == .speaking { return endConversation() } // you were talking to someone else
            if d["end"] as? Bool == true, state == .speaking || state == .listening { endAfterIdle = true } // "that's all": after the goodbye plays
        default: break
        }
    }

    // ---------- conversations ----------
    func endConversation() {
        quietTimer?.invalidate()
        speech.stop { _ in }
        endAfterIdle = false
        panel.end() // the page posts /api/opti/end for its thread: music comes back
        state = .idle
        panel.fadeLater()
    }
    func armQuiet(talking: Bool = false) { // ends a hands-free conversation nobody is talking in
        quietTimer?.invalidate()
        quietTimer = Timer.scheduledTimer(withTimeInterval: Double(openMs(woke: woke, talking: talking, settings)) / 1000, repeats: false) { [weak self] _ in self?.endConversation() }
    }

    // ---------- fleet ----------
    func loadSettings() {
        var req = URLRequest(url: base.appendingPathComponent("api/settings"))
        req.setValue(key, forHTTPHeaderField: "x-fleet-key")
        req.timeoutInterval = 5
        URLSession.shared.dataTask(with: req) { [weak self] data, _, _ in
            guard let data, let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
            DispatchQueue.main.async {
                guard let self else { return }
                self.settings = PauseSettings(tapMs: j["mac_tap_ms"] as? Int ?? 300, pauseMs: j["mac_pause_ms"] as? Int ?? 2000,
                                              thinkMs: j["mac_think_ms"] as? Int ?? 8000, silenceMs: j["mac_silence_ms"] as? Int ?? 10000, followupMs: j["mac_followup_ms"] as? Int ?? 8000)
                self.speech.settings = self.settings
                self.wakeOn = j["mac_wake"] as? Bool ?? true
                self.tendWake()
            }
        }.resume()
    }
    /// The native app by its own links, or the Dock app (Safari "Add to Dock") in its place, else the default browser.
    func openFleet(_ hash: String) {
        let dock = ["\(home.path)/Applications/Fleet.app", "/Applications/Fleet.app"].first { FileManager.default.fileExists(atPath: $0) }
        let types = dock.flatMap { NSDictionary(contentsOfFile: "\($0)/Contents/Info.plist")?["CFBundleURLTypes"] as? [[String: Any]] } ?? []
        let native = types.contains { ($0["CFBundleURLSchemes"] as? [String])?.contains("fleet") == true }
        let url = native ? fleetLink(hash) : (dock != nil ? fleetURL! : base!).absoluteString + hash // the Dock app is signed in on the tailnet name; a plain browser on 127.0.0.1
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/open")
        p.arguments = dock.map { ["-a", $0, url] } ?? [url]
        try? p.run()
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory) // menu bar only, no Dock icon
let shell = Shell()
app.delegate = shell
app.run()
