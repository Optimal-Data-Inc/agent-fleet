// Opti in the menu bar: the glyph, a count while agents need you, and a short menu.
import AppKit

final class StatusItem: NSObject, NSMenuDelegate {
    enum Mic: Equatable { case off, waiting(String), listening, muted, talking } // off: the "Hey Opti" setting; waiting: on, but not hearing yet and why
    var mic = Mic.off { didSet { if mic != oldValue { render() } } }
    var onMute: () -> Void = {} // toggles
    var camera = false { didSet { if camera != oldValue { render() } } } // on, for hand gestures
    var onGestures: () -> Void = {} // toggles
    var onTalk: () -> Void = {}
    var openFleet: (String) -> Void = { _ in } // hash, e.g. "#/agent/importer"
    var hotkeyTaken = false { didSet { render() } }
    var note: String? { didSet { render() } } // e.g. "Run fleet mac app install"
    var onAlert: (String, String, String, String) -> Void = { _, _, _, _ in } // title, body, url, tag
    private var lastAlertMs = Int(Date().timeIntervalSince1970 * 1000) // only alerts after launch
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private let base: URL?
    private let key: String
    private var needs: [String] = []
    private var reachable = true
    private var open = false
    private var rejected = false

    init(base: URL?, key: String) {
        self.base = base
        self.key = key
        super.init()
        item.button?.imagePosition = .imageLeading
        render()
        poll()
        Timer.scheduledTimer(withTimeInterval: 10, repeats: true) { [weak self] _ in self?.poll() }
    }

    private func render() {
        let cameraOn = "The camera is on, for gestures"
        item.button?.title = (camera ? " ✋" : "") + (needs.isEmpty ? "" : " \(needs.count)")
        item.button?.appearsDisabled = hotkeyTaken || !reachable || rejected || note != nil
        let (symbol, mood) = switch mic {
        case .off: ("waveform.circle", "")
        case .waiting(let why): ("waveform.circle", "“Hey Opti” isn't listening: \(why)")
        case .listening: ("mic.circle", "Listening for “Hey Opti”")
        case .muted: ("mic.slash.circle", "“Hey Opti” is muted")
        case .talking: ("mic.circle.fill", "In a conversation")
        }
        item.button?.image = NSImage(systemSymbolName: symbol, accessibilityDescription: mood.isEmpty ? "Opti" : "Opti: \(mood)")
        item.button?.toolTip = [needs.isEmpty ? "Opti" : "Opti: \(needs.count) agent\(needs.count == 1 ? "" : "s") need you", mood, camera ? cameraOn : ""].filter { !$0.isEmpty }.joined(separator: "\n")
        if open { return } // menuDidClose rebuilds
        let m = NSMenu()
        if let note { m.addItem(withTitle: note, action: nil, keyEquivalent: "") }
        if rejected { m.addItem(withTitle: "Fleet rejected the key (run fleet mac app install)", action: nil, keyEquivalent: "") }
        if hotkeyTaken { m.addItem(withTitle: "⌃⌥Space is taken by another app", action: nil, keyEquivalent: "") }
        if !reachable { m.addItem(withTitle: "Fleet is not running", action: nil, keyEquivalent: "") }
        if !mood.isEmpty { m.addItem(withTitle: mood, action: nil, keyEquivalent: "") }
        if camera { m.addItem(withTitle: cameraOn, action: nil, keyEquivalent: "") }
        add(m, "Talk", #selector(talk))
        add(m, "Gestures", #selector(gestures)).state = camera ? .on : .off
        switch mic {
        case .listening, .waiting: add(m, "Mute “Hey Opti”", #selector(mute))
        case .muted: add(m, "Unmute “Hey Opti”", #selector(mute))
        case .off, .talking: break
        }
        if !needs.isEmpty {
            m.addItem(.separator())
            for name in needs { add(m, "\(name) needs you", #selector(openAgent(_:))).representedObject = name }
        }
        m.addItem(.separator())
        add(m, "Open Fleet", #selector(openAll))
        m.addItem(withTitle: "Quit Opti", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        m.delegate = self
        item.menu = m
    }
    func menuWillOpen(_ menu: NSMenu) { open = true }
    func menuDidClose(_ menu: NSMenu) { open = false; DispatchQueue.main.async { [weak self] in self?.render() } }
    @discardableResult private func add(_ m: NSMenu, _ title: String, _ sel: Selector) -> NSMenuItem {
        let i = NSMenuItem(title: title, action: sel, keyEquivalent: "")
        i.target = self
        m.addItem(i)
        return i
    }
    @objc private func talk() { onTalk() }
    @objc private func mute() { onMute() }
    @objc private func gestures() { onGestures() }
    @objc private func openAll() { openFleet("#/") }
    @objc private func openAgent(_ i: NSMenuItem) {
        let name = (i.representedObject as? String ?? "").addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? ""
        openFleet("#/agent/\(name)")
    }

    private func poll() {
        guard let base else { return }
        var req = URLRequest(url: base.appendingPathComponent("api/agents"))
        req.setValue(key, forHTTPHeaderField: "x-fleet-key")
        req.timeoutInterval = 5
        URLSession.shared.dataTask(with: req) { [weak self] data, resp, _ in
            let code = (resp as? HTTPURLResponse)?.statusCode
            let agents = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [[String: Any]] }
            DispatchQueue.main.async {
                guard let self else { return }
                let rejected = code == 401 || code == 403
                self.reachable = agents != nil || rejected
                self.needs = (agents ?? []).filter { $0["status"] as? String == "needs_you" }.compactMap { $0["name"] as? String }
                self.rejected = rejected
                self.render()
            }
        }.resume()
        var alerts = URLRequest(url: base.appendingPathComponent("api/alerts").appending(queryItems: [URLQueryItem(name: "since", value: String(lastAlertMs))]))
        alerts.setValue(key, forHTTPHeaderField: "x-fleet-key")
        alerts.timeoutInterval = 5
        URLSession.shared.dataTask(with: alerts) { [weak self] data, _, _ in
            guard let list = data.flatMap({ try? JSONSerialization.jsonObject(with: $0) as? [[String: Any]] }), !list.isEmpty else { return }
            DispatchQueue.main.async {
                guard let self else { return }
                for a in list {
                    self.lastAlertMs = max(self.lastAlertMs, (a["at"] as? NSNumber)?.intValue ?? 0)
                    let url = a["url"] as? String ?? "/"
                    self.onAlert(a["title"] as? String ?? "Fleet", a["body"] as? String ?? "", url, a["tag"] as? String ?? url)
                }
            }
        }.resume()
    }
}
