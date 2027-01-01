// The floating panel under the menu bar: a blur with the dashboard's #/hud page in it. Never takes focus from the app
// you're in. Talks to the page through window.opti.* and hears back through the "opti" message handler.
import AppKit
import WebKit

final class Panel: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
    var onMessage: (String, [String: Any]) -> Void = { _, _ in }
    var cardPending = false
    private(set) var pointerInside = false
    private let window: NSPanel
    private let web: WKWebView
    private var fade: Timer?
    private var fadeGen = 0
    private var fadeWanted = false
    private var pageReady = false
    private var pendingSay: String?
    private var pendingFollowup = false
    private let url: URL
    private var loadFailed = false
    private var retry: Timer?
    private var fallback: WKNavigation? // the "Fleet is not running" page: its own load never counts as a failure
    private var width: CGFloat = 420
    private var wide = false
    private var height: CGFloat = 120

    init(url: URL) {
        self.url = url
        let cfg = WKWebViewConfiguration()
        cfg.mediaTypesRequiringUserActionForPlayback = [] // the page's audio plays without a click
        web = WKWebView(frame: .zero, configuration: cfg)
        window = NSPanel(contentRect: NSRect(x: 0, y: 0, width: width, height: height), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        super.init()
        cfg.userContentController.add(self, name: "opti")
        window.level = .floating
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        window.isOpaque = false
        window.backgroundColor = .clear
        window.hasShadow = true
        window.hidesOnDeactivate = false
        let blur = NSVisualEffectView(frame: NSRect(x: 0, y: 0, width: width, height: height))
        blur.material = .popover // follows light/dark like the page does
        blur.blendingMode = .behindWindow
        blur.state = .active
        blur.wantsLayer = true
        blur.layer?.cornerRadius = 14
        blur.layer?.masksToBounds = true
        blur.autoresizingMask = [.width, .height]
        blur.addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self, userInfo: nil))
        web.frame = blur.bounds
        web.autoresizingMask = [.width, .height]
        web.setValue(false, forKey: "drawsBackground")
        blur.addSubview(web)
        window.contentView = blur
        web.navigationDelegate = self
        web.load(URLRequest(url: url))
    }

    @objc(mouseEntered:) func mouseEntered(_ e: NSEvent) { pointerInside = true; fade?.invalidate() }
    @objc(mouseExited:) func mouseExited(_ e: NSEvent) { pointerInside = false; if fadeWanted { fadeLater() } }

    func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { if n !== fallback { failed(e) } }
    func webView(_ w: WKWebView, didFail n: WKNavigation!, withError e: Error) { if n !== fallback { failed(e) } }
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { failed(nil) }
    /// System Settings links go to macOS; any other non-web navigation is cancelled unopened.
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        if let u = a.request.url, let scheme = u.scheme?.lowercased(), !["http", "https", "about"].contains(scheme) {
            if scheme == "x-apple.systempreferences" { NSWorkspace.shared.open(u) }
            return decisionHandler(.cancel)
        }
        decisionHandler(.allow)
    }
    private func failed(_ e: Error?) {
        if let e, (e as NSError).code == NSURLErrorCancelled || (e as NSError).code == 102 { return } // a reload cancelling a load in progress; 102: a link handed to macOS
        pageReady = false
        cardPending = false // the page and its cards are gone
        pendingSay = nil
        onMessage("error", ["type": "error"]) // the shell's error handling knows its own state
        fallback = web.loadHTMLString("""
            <meta name=color-scheme content="light dark"><body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;font:14px -apple-system,system-ui;background:transparent">Fleet is not running
            """, baseURL: nil)
        loadFailed = true
        retry?.invalidate()
        retry = Timer.scheduledTimer(withTimeInterval: 5, repeats: false) { [weak self] _ in self?.reloadIfFailed() }
    }
    private func reloadIfFailed() {
        guard loadFailed else { return }
        loadFailed = false
        pageReady = false
        fallback = nil
        web.load(URLRequest(url: url))
    }

    /// Under the menu bar on the screen the pointer is on.
    func show() {
        fade?.invalidate()
        fadeGen += 1
        fadeWanted = false
        reloadIfFailed()
        if !window.isVisible, wide { wide = false; width = 420; height = 120 } // a hidden dashboard opens small; the page posts its real size
        let mouse = NSEvent.mouseLocation
        let screen = NSScreen.screens.first { NSMouseInRect(mouse, $0.frame, false) } ?? NSScreen.main
        let vis = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        window.setFrame(NSRect(x: vis.midX - width / 2, y: vis.maxY - height - 8, width: width, height: height), display: true)
        window.alphaValue = 1
        window.orderFrontRegardless()
    }
    func hide() { fade?.invalidate(); window.orderOut(nil) }
    /// Fades after `seconds` unless a card is waiting or the pointer is over the panel.
    func fadeLater(_ seconds: Double = 4) {
        fadeWanted = true
        fade?.invalidate()
        fade = Timer.scheduledTimer(withTimeInterval: wide ? max(seconds, 30) : seconds, repeats: false) { [weak self] _ in  // a dashboard takes longer to read than one line
            guard let self, !self.cardPending, !self.pointerInside else { return } // pointer inside: mouseExited re-arms
            let gen = self.fadeGen
            NSAnimationContext.runAnimationGroup({ ctx in ctx.duration = 0.3; self.window.animator().alphaValue = 0 }) {
                guard gen == self.fadeGen else { self.window.alphaValue = 1; return } // show() ran mid-fade
                self.window.orderOut(nil)
                self.window.alphaValue = 1
            }
        }
    }
    /// The page's wanted height, and whether its cards fill a grid: wide is two thirds of the screen, else 420.
    private func resize(_ h: Double, wide: Bool) {
        self.wide = wide
        let vis = (window.screen ?? NSScreen.main)?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        width = wide ? min(960, floor(vis.width * 2 / 3)) : 420
        height = min(max(CGFloat(h), 60), wide ? floor(vis.height * 0.8) : 600)
        guard window.isVisible else { return }
        var f = window.frame
        f.origin.x = f.midX - width / 2
        f.origin.y = f.maxY - height
        f.size = NSSize(width: width, height: height)
        window.setFrame(f, display: true, animate: true)
    }

    // shell → page
    func partial(_ text: String) { call("partial", text) }
    /// `followup`: heard after her reply without "Hey Opti", so perhaps not for her.
    func say(_ text: String, followup: Bool = false) {
        if pageReady { return call("say", text, followup ? "followup" : nil) }
        pendingFollowup = followup && (pendingSay == nil || pendingFollowup)
        pendingSay = [pendingSay, text].compactMap { $0 }.joined(separator: " ") // nothing you said is dropped while the page loads
    }
    func stop() { call("stop", nil) }
    func interrupt() { call("interrupt", nil) } // you talked over her: the next words continue
    func hold() { call("hold", nil) }
    func release() { call("release", nil) }
    func end() { pendingSay = nil; call("end", nil) }
    func listen() { call("listen", nil) } // clears the last turn so "Listening…" shows; cards stay
    func note(_ text: String, link: String? = nil) { call("note", text, link) }
    private func call(_ fn: String, _ args: String?...) {
        var js = "window.opti && window.opti.\(fn)("
        if let data = try? JSONSerialization.data(withJSONObject: args.compactMap { $0 }), let s = String(data: data, encoding: .utf8) {
            js += String(s.dropFirst().dropLast()) // ["…","…"] → "…","…"
        }
        web.evaluateJavaScript(js + ")", completionHandler: nil)
    }

    // page → shell
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        guard let d = m.body as? [String: Any], let type = d["type"] as? String else { return }
        if type == "ready" {
            pageReady = true
            cardPending = false // a fresh page: its own cards message follows
            if let t = pendingSay { pendingSay = nil; say(t, followup: pendingFollowup) }
            return
        }
        if type == "size", let h = d["height"] as? Double { return resize(h, wide: d["wide"] as? Bool ?? false) }
        onMessage(type, d)
    }
}
