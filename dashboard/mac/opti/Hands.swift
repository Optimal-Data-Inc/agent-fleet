// Gestures, for reading with one hand busy: pinch the air and drag to scroll, swipe an open hand for the next agent.
// The camera runs only between start() and stop(). No picture or hand position is kept, logged or sent anywhere.
import AppKit
import AVFoundation
import Vision

// ---------- the rules (tested in check.swift) ----------
/// Every threshold in one place. Lengths are in hands (wrist to middle knuckle, about 9 cm), so how far away you sit doesn't matter.
enum Feel {
    static let confidence: Float = 0.4     // Vision's own, 0...1: a joint below it wasn't seen
    static let pinchStart = 0.25           // thumb tip to index tip: closer than this starts a pinch…
    static let pinchEnd = 0.4              // …and it holds until they are further apart than this
    static let pinchReach = 1.1            // wrist to index tip, at least, to start one: in a fist the tips also meet, but tucked in
    static let pinchFrames = 3             // in a row, before it counts
    static let dragUpMovesContentUp = true // like a finger on a phone
    static let deadZone = 0.06             // a still hand trembles this much
    static let smoothing = 0.5             // how much of each new position to believe; 1 is raw
    static let pixelsPerHand = 700.0
    static let maxStep = 2.0               // further than this between two frames is another hand, not this one moving
    static let lostAfter = 0.25            // seconds without a hand that end a pinch
    static let openFinger = 1.5            // wrist to fingertip of a straight finger, at least
    static let swipeLength = 2.0
    static let swipeTime = 0.5             // seconds the whole swipe may take
    static let swipeFrames = 4             // it must be seen moving, not just here and then there
    static let swipeSlope = 0.5            // at most this much up or down for each sideways
    static let swipeCooldown = 1.2         // seconds; also covers your hand coming back
    static let idleOff = 600.0             // seconds without a hand before the camera turns itself off
}

enum Swipe: String { case next, back } // the server's words for the move

/// One hand in one frame, as you see it: x grows to your right and y up, both in picture heights.
struct Hand {
    var thumb, index, wrist, knuckle: CGPoint // tips of the first two; knuckle: the middle finger's
    var tips: [CGPoint] = []                  // middle and ring fingertips, when seen
    var size: Double { gap(wrist, knuckle) }
    var pinch: Double { gap(thumb, index) / size }
    var open: Bool { tips.count == 2 && (tips + [index]).allSatisfy { gap(wrist, $0) >= Feel.openFinger * size } }
}
func gap(_ a: CGPoint, _ b: CGPoint) -> Double { hypot(a.x - b.x, a.y - b.y) }

/// Turns hands over time into scrolling and swipes. Feed it every frame, with nil when no hand was seen.
struct Gestures {
    private(set) var pinched = false
    private var closed = 0         // frames in a row with the fingers together
    private var at = CGPoint.zero  // the pinch in the last frame
    private var y = 0.0            // the same, smoothed
    private var anchor = 0.0       // the height already scrolled to
    private var seen = -Double.infinity
    private var path: [(t: Double, p: CGPoint)] = [] // the open hand lately
    private var quietUntil = -Double.infinity

    /// `scroll`: wheel pixels, positive moves the content down.
    mutating func take(_ hand: Hand?, at t: Double) -> (scroll: Int, swipe: Swipe?) {
        guard let hand, hand.size > 0 else {
            if t - seen > Feel.lostAfter { letGo() }
            return (0, nil)
        }
        if t - seen > Feel.lostAfter { letGo() }
        seen = t
        let p = CGPoint(x: (hand.thumb.x + hand.index.x) / 2, y: (hand.thumb.y + hand.index.y) / 2)
        if closed > 0, gap(p, at) > Feel.maxStep * hand.size { letGo() }
        at = p
        guard pinched ? hand.pinch < Feel.pinchEnd : hand.pinch < Feel.pinchStart && gap(hand.wrist, hand.index) > Feel.pinchReach * hand.size else {
            pinched = false; closed = 0
            return (0, swipe(hand, t))
        }
        path = []
        closed += 1
        if !pinched {
            pinched = closed >= Feel.pinchFrames
            y = p.y; anchor = y
            return (0, nil)
        }
        y += Feel.smoothing * (p.y - y)
        // the anchor trails the hand by the dead zone, so trembling never scrolls and a slow drag loses nothing
        let moved = y - anchor, slack = Feel.deadZone * hand.size
        guard abs(moved) > slack else { return (0, nil) }
        let pixels = Int((moved - (moved > 0 ? slack : -slack)) / hand.size * Feel.pixelsPerHand)
        anchor += Double(pixels) / Feel.pixelsPerHand * hand.size
        return (Feel.dragUpMovesContentUp ? -pixels : pixels, nil)
    }

    private mutating func swipe(_ hand: Hand, _ t: Double) -> Swipe? {
        guard hand.open, hand.pinch > Feel.pinchEnd, t >= quietUntil else { path = []; return nil }
        if let last = path.last, gap(last.p, hand.knuckle) > Feel.maxStep * hand.size { path = [] }
        path.append((t, hand.knuckle))
        path.removeAll { t - $0.t > Feel.swipeTime }
        let dx = hand.knuckle.x - path[0].p.x, dy = hand.knuckle.y - path[0].p.y
        guard path.count >= Feel.swipeFrames, abs(dx) >= Feel.swipeLength * hand.size, abs(dy) <= Feel.swipeSlope * abs(dx) else { return nil }
        path = []
        quietUntil = t + Feel.swipeCooldown
        return dx < 0 ? .next : .back // to your left is next, like turning a page
    }
    private mutating func letGo() { pinched = false; closed = 0; path = [] }
}

// ---------- the camera ----------
final class Hands: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    var onChange: () -> Void = {}                     // `on` changed
    var onSwipe: (Swipe) -> Void = { _ in }
    var onProblem: (String, String?) -> Void = { _, _ in } // why it is off, and the System Settings page that fixes it
    private(set) var on = false { didSet { if on != oldValue { onChange() } } } // always off at launch

    private let queue = DispatchQueue(label: "opti.hands", qos: .userInitiated) // everything below this line but `handAt`, `session`, `idle` and `asked` stays on it
    private let request = VNDetectHumanHandPoseRequest()
    private var gestures = Gestures()
    private var last = 0.0
    private var session: AVCaptureSession?
    private var idle: Timer?
    private var handAt = Date()
    private var asked = false // macOS gets the scrolling question once per launch
    private var frames = 0, seen = 0, wasPinched = false // for the log only
    /// To ~/.fleet/opti-app.log: what gestures are doing, never a picture.
    private func note(_ s: String) { FileHandle.standardError.write(Data("\(Date()) hands: \(s)\n".utf8)) }

    override init() {
        super.init()
        request.maximumHandCount = 1
        let off: (Notification) -> Void = { [weak self] _ in self?.stop() }
        let mac = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.willSleepNotification, NSWorkspace.screensDidSleepNotification, NSWorkspace.sessionDidResignActiveNotification] {
            mac.addObserver(forName: name, object: nil, queue: .main, using: off)
        }
        DistributedNotificationCenter.default().addObserver(forName: Notification.Name("com.apple.screenIsLocked"), object: nil, queue: .main, using: off) // macOS has no documented name for the lock
        NotificationCenter.default.addObserver(forName: AVCaptureSession.runtimeErrorNotification, object: nil, queue: .main) { [weak self] n in
            guard let self, on, n.object as? AVCaptureSession === session else { return }
            stop()
            onProblem("The camera stopped, so gestures are off.", nil)
        }
    }

    func start() {
        guard !on else { return }
        guard mayScroll() else { return note("not allowed to scroll") }
        note("on, asking for the camera")
        on = true
        AVCaptureDevice.requestAccess(for: .video) { [weak self] ok in // asks the first time only
            DispatchQueue.main.async {
                guard let self, self.on, self.session == nil else { return } // turned off while macOS was asking
                if ok { self.open() } else {
                    self.note("camera not allowed")
                    self.stop()
                    self.onProblem("Gestures need the camera. Allow Opti in System Settings → Privacy & Security → Camera, then turn gestures on again.", "x-apple.systempreferences:com.apple.preference.security?Privacy_Camera")
                }
            }
        }
    }
    func stop() {
        idle?.invalidate(); idle = nil
        if let s = session { session = nil; queue.async { s.stopRunning() } }
        if on { note("off") }
        on = false
    }

    private func open() {
        let s = AVCaptureSession(), out = AVCaptureVideoDataOutput()
        guard let camera = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: camera), s.canAddInput(input), s.canAddOutput(out) else {
            stop()
            return onProblem("No camera to see your hand with, so gestures are off.", nil)
        }
        s.addInput(input)
        s.addOutput(out)
        if s.canSetSessionPreset(.vga640x480) { s.sessionPreset = .vga640x480 }
        out.alwaysDiscardsLateVideoFrames = true
        out.setSampleBufferDelegate(self, queue: queue)
        session = s
        handAt = Date()
        idle = Timer.scheduledTimer(withTimeInterval: 10, repeats: true) { [weak self] _ in
            if let self, Date().timeIntervalSince(handAt) > Feel.idleOff { stop() }
        }
        note("camera open: \(camera.localizedName)")
        queue.async { [self] in gestures = Gestures(); last = 0; frames = 0; seen = 0; wasPinched = false; s.startRunning() }
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput frame: CMSampleBuffer, from connection: AVCaptureConnection) {
        let t = frame.presentationTimeStamp.seconds
        guard gestures.pinched || t - last > 0.05, let picture = frame.imageBuffer else { return } // every frame while scrolling, else every other one of 30 a second
        last = t
        try? VNImageRequestHandler(cvPixelBuffer: picture).perform([request])
        let shape = Double(CVPixelBufferGetWidth(picture)) / Double(CVPixelBufferGetHeight(picture))
        let hand = request.results?.first.flatMap { see($0, shape: shape, mirrored: connection.isVideoMirrored) }
        let did = gestures.take(hand, at: t)
        frames += 1
        if hand != nil { seen += 1 }
        if frames == 1 { note("first picture") }
        if hand != nil, seen == 1 { note("first hand") }
        if frames % 200 == 0 { note("\(frames) pictures, a hand in \(seen)") }
        if gestures.pinched != wasPinched { wasPinched = gestures.pinched; note(wasPinched ? "pinch" : "pinch ended") }
        if let sw = did.swipe { note("swipe \(sw.rawValue)") }
        guard hand != nil else { return }
        DispatchQueue.main.async { [self] in
            guard on, output === session?.outputs.first else { return } // a frame from before it was turned off
            handAt = Date()
            if did.scroll != 0 { scroll(did.scroll) }
            if let s = did.swipe { onSwipe(s) }
        }
    }
    private func see(_ hand: VNHumanHandPoseObservation, shape: Double, mirrored: Bool) -> Hand? {
        func at(_ joint: VNHumanHandPoseObservation.JointName) -> CGPoint? {
            guard let p = try? hand.recognizedPoint(joint), p.confidence >= Feel.confidence else { return nil }
            return CGPoint(x: (mirrored ? p.x : 1 - p.x) * shape, y: p.y) // the camera faces you: its left is your right
        }
        guard let thumb = at(.thumbTip), let index = at(.indexTip), let wrist = at(.wrist), let knuckle = at(.middleMCP) else { return nil }
        return Hand(thumb: thumb, index: index, wrist: wrist, knuckle: knuckle, tips: [at(.middleTip), at(.ringTip)].compactMap { $0 })
    }

    // ---------- scrolling ----------
    /// As a real wheel would: it lands on whatever is under the pointer.
    private func scroll(_ pixels: Int) {
        guard mayScroll() else { return stop() }
        CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: Int32(clamping: pixels), wheel2: 0, wheel3: 0)?.post(tap: .cghidEventTap)
    }
    private func mayScroll() -> Bool {
        if CGPreflightPostEventAccess() { return true }
        if !asked { asked = true; if CGRequestPostEventAccess() { return true } }
        note("macOS refuses scrolling")
        onProblem("Gestures are off: macOS isn't letting Opti scroll. In System Settings → Privacy & Security, allow Opti under “System & App Protection Override” if you have it, else under Accessibility. If it is already on there, remove it and add it again. Then turn gestures on again.",
                  "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
        return false
    }
}
