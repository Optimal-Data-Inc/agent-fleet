// Self-check for the pure functions in Speech.swift and Hands.swift. It opens no camera or mic. Run:
//   swiftc -o /tmp/opti-check dashboard/mac/opti/Speech.swift dashboard/mac/opti/Hands.swift dashboard/mac/opti/check.swift && /tmp/opti-check
import Foundation

@main struct Check {
    static func main() {
        let s = PauseSettings()
        precondition(turnEnds("what is running", silenceMs: 2000, s), "a finished sentence ends at the pause")
        precondition(!turnEnds("what is running", silenceMs: 1900, s), "not before the pause")
        precondition(!turnEnds("what is running and", silenceMs: 2000, s), "a trailing connector waits")
        precondition(!turnEnds("I was thinking, um", silenceMs: 9900, s), "fillers wait the whole thinking time")
        precondition(turnEnds("I was thinking, um", silenceMs: 10000, s), "pause + thinking ends it")
        let long = PauseSettings(tapMs: 300, pauseMs: 2000, thinkMs: 30000, silenceMs: 10000)
        precondition(turnEnds("and", silenceMs: 10000, long), "the ceiling wins over a long thinking time")
        precondition(openMs(woke: true, talking: false, s) == 8000, "after her reply: the follow-up window")
        precondition(openMs(woke: true, talking: true, s) > s.silenceMs, "you started in time: your turn ends by the pause, not the window")
        precondition(openMs(woke: false, talking: false, s) == 120_000, "a tapped conversation keeps its two minutes")
        precondition(sendNow("pause the music go ahead") == "pause the music", "go ahead sends now and is stripped")
        precondition(sendNow("what's on today, over") == nil, "over no longer sends")
        precondition(sendNow("go ahead.") == "", "trailing punctuation still matches")
        precondition(sendNow("Pause it, Go Ahead") == "Pause it", "case and the comma are stripped")
        precondition(turnEnds("set the volume to 50", silenceMs: 2000, s), "a number is a word, not a trailing 'to'")
        precondition(sendNow("go ahead and pause it") == nil, "only at the end")
        precondition(sendNow("what is running") == nil, "plain text does not send early")

        precondition(fleetLink("#/") == "fleet://agents")
        precondition(fleetLink("#/agent/ui%20cards") == "fleet://agent/ui%20cards", "the name stays escaped")
        precondition(fleetLink("#/opti/thread/12") == "fleet://opti/thread/12")
        precondition(fleetLink("#/opti") == "fleet://opti/chat", "a notification must not start the app listening")

        // the same cases as app/Tests/FleetTests.swift and dashboard/test/opti.test.ts
        let hers = "Three agents are running. The shopping one needs you. I’m on it."
        func count(_ heard: String) -> Int { notHers(heard, over: hers).count }
        precondition(count("agents are running") == 0, "her own words coming back through the mic")
        precondition(count("the shopping one needs you I'm on it") == 0, "either apostrophe")
        precondition(count("stop") == 1)
        precondition(count("agents are running wait") == 1)
        precondition(count("agents are running the agents") == 1, "her words, but not in her order")
        precondition(count("") == 0)
        precondition(yours("agents are running Wait, the shopping one is done.", over: hers) == "Wait, the shopping one is done.")
        precondition(yours("yeah agents are running no stop", over: hers, past: 1) == "yeah no stop", "a word that didn't stop her still counts")
        precondition(yours("The shopping one.", over: "") == "The shopping one.", "your own turn is never trimmed")
        precondition(yours("no tell her Friday", over: "", past: 1) == "no tell her Friday")
        precondition(yours("tell her Friday", over: "", kept: "no") == "no tell her Friday", "the recogniser restarted in between")
        precondition(yours("no", over: "", past: 2) == "no", "it took a word back")
        precondition(yours("agents are running", over: hers, kept: "no") == "", "a stray never goes alone")
        precondition(stray("yeah agents are running no", over: hers) == "yeah no")
        precondition(yield(to: 0, speaking: true) == .ignore)
        precondition(yield(to: 1, speaking: true) == .pause, "she waits for a second word, then goes on")
        precondition(yield(to: 2, speaking: true) == .stop)
        precondition(yield(to: 2, speaking: false) == .ignore, "silently working: two words don't stop her")
        precondition(yield(to: 3, speaking: false) == .stop)

        precondition(wakeMatch("Hey Opti") == "", "the phrase alone")
        precondition(wakeMatch("Hey Opti, what's the weather at six?") == "what's the weather at six?", "one breath, his wording untouched")
        precondition(wakeMatch("hey opti open flow") == "open flow")
        precondition(wakeMatch("See you later. Hey Opti, open Flow.") == "open Flow.", "after a sentence break")
        precondition(wakeMatch("Hey… Opti") == "", "a pause inside the phrase")
        for said in ["Hey auntie, how are the agents", "Hey Apti how are the agents", "hey OT how are the agents", "Hey Aunt TT, how are the agents", "Hay Optie how are the agents"] {
            precondition(wakeMatch(said) == "how are the agents", "dictation's spelling: \(said)")
        }
        precondition(wakeMatch("Hey Opti tell it hey opti works") == "tell it hey opti works", "the first one counts")
        for said in ["", "hey", "Opti", "opti open flow", "option", "hey option two", "optimal data", "hey optimal data", "hey optimist", "hey optic", "hey other one", "hey aunt Tina", "hey Opti's broken",
                     "I asked hey opti yesterday", "they opti", "he often what's the weather", "hey there", "play OT"] {
            precondition(wakeMatch(said) == nil, "must not wake her: \(said)")
        }
        for said in ["Opti, stop listening", "Hey Opti, stop listening.", "Opti please stop listening", "Stop listening, Opti", "Opti don’t listen to me", "Auntie, stop listening now", "Stop listening."] {
            precondition(stopsListening(said), said)
        }
        for said in ["", "Opti", "Opti, stop", "Opti stop listening to the radio and call him", "I told Opti stop listening", "optimal, stop listening", "the option is to stop listening to the radio", "stop listening to agents that are done"] {
            precondition(!stopsListening(said), said)
        }
        for said in ["Opti, camera on", "Opti, camera on.", "Hey Opti, turn on the camera", "Auntie, turn the camera on please", "Opti gestures on", "Can you turn on hand gestures, Opti", "turn on the camera, Aunt TT"] {
            precondition(cameraSwitch(said) == true && cameraSwitch(said, byName: true) == true, said)
        }
        for said in ["camera on", "Turn on the camera.", "gestures on"] {
            precondition(cameraSwitch(said) == true, "in a conversation: \(said)")
            precondition(cameraSwitch(said, byName: true) == nil, "overheard, so perhaps on a call: \(said)")
        }
        for said in ["Opti, camera off", "camera off", "Turn off the camera.", "switch gestures off", "Opti turn the gestures off now"] {
            precondition(cameraSwitch(said) == false && cameraSwitch(said, byName: true) == false, said)
        }
        for said in ["", "Opti", "camera", "Opti, camera", "the camera on my phone", "turn on the camera light", "Opti tell checkout to turn on the camera", "is the camera on", "turn on the music", "put the camera on the left"] {
            precondition(cameraSwitch(said) == nil, said)
        }
        hands()
        print("ok")
    }

    // ---------- gestures: made-up hands, 15 frames a second, each 0.2 of the picture high ----------
    static let hand = 0.2
    /// `pinch`: thumb tip to index tip, in hands. x and y: the pinch point when closed, the middle knuckle when open.
    static func closed(_ x: Double, _ y: Double, pinch: Double = 0.1) -> Hand {
        Hand(thumb: CGPoint(x: x - pinch * hand / 2, y: y), index: CGPoint(x: x + pinch * hand / 2, y: y), wrist: CGPoint(x: x, y: y - 1.5 * hand), knuckle: CGPoint(x: x, y: y - 0.5 * hand))
    }
    static func open(_ x: Double, _ y: Double = 0.5, fingers: Double = 1.9) -> Hand {
        let wrist = y - hand, tip = wrist + fingers * hand
        return Hand(thumb: CGPoint(x: x - hand, y: y), index: CGPoint(x: x - 0.06, y: tip), wrist: CGPoint(x: x, y: wrist), knuckle: CGPoint(x: x, y: y), tips: [CGPoint(x: x, y: tip), CGPoint(x: x + 0.05, y: tip)])
    }
    static func run(_ frames: [Hand?], _ g: inout Gestures, from t: Double = 0) -> (scroll: [Int], swipes: [Swipe]) {
        let did = frames.enumerated().map { g.take($1, at: t + Double($0) / 15) }
        return (did.map(\.scroll), did.compactMap(\.swipe))
    }
    static func run(_ frames: [Hand?]) -> (scroll: [Int], swipes: [Swipe]) { var g = Gestures(); return run(frames, &g) }

    static func hands() {
        let still = [Hand?](repeating: closed(0.5, 0.3), count: 3)
        let up = (1...10).map { Optional(closed(0.5, 0.3 + Double($0) * 0.02)) } // one hand's length
        let drag = run(still + up).scroll.reduce(0, +)
        precondition(drag < -450 && drag > -700, "up a hand: the content goes up most of the way, smoothing and dead zone aside (\(drag))")
        precondition(run(still + up.map { h in closed(0.5, 0.6 - h!.index.y) }).scroll.reduce(0, +) == -drag, "down is the same the other way")
        precondition(run(still + up).swipes.isEmpty)
        precondition(run(Array(still.prefix(2)) + [closed(0.5, 0.3, pinch: 0.5)] + up.map { h in closed(0.5, h!.index.y, pinch: 0.5) }).scroll.allSatisfy { $0 == 0 }, "two frames are not a pinch")
        precondition(run(up.map { h in closed(0.5, h!.index.y, pinch: 0.3) }).scroll.allSatisfy { $0 == 0 }, "fingers merely close, or around a sandwich")
        precondition(run(still + up.map { h in closed(0.5, h!.index.y, pinch: 0.35) }).scroll.reduce(0, +) < -450, "a started pinch may loosen a little")
        precondition(run(still + (0..<30).map { closed(0.5, 0.3 + ($0 % 2 == 0 ? 0.008 : -0.008)) }).scroll.allSatisfy { $0 == 0 }, "a trembling hand")
        precondition(run((still + up).map { var h = $0!; h.wrist.y = h.index.y - 0.9 * hand; h.knuckle.y = h.wrist.y + hand; return h }).scroll.allSatisfy { $0 == 0 }, "a fist going up")
        let crawl = run(still + (1...100).map { closed(0.5, 0.3 + Double($0) * 0.002) }).scroll.reduce(0, +)
        precondition(crawl < -600, "a slow drag isn't lost to the dead zone (\(crawl))")

        var g = Gestures()
        _ = run(still + up, &g)
        precondition(g.pinched)
        precondition(run([closed(0.5, 0.6, pinch: 0.5)], &g, from: 1).scroll == [0] && !g.pinched, "letting go stops at once")
        precondition(run(Array(up.prefix(2)), &g, from: 1.1).scroll == [0, 0], "and it takes a new pinch to go on")
        g = Gestures()
        _ = run(still, &g)
        precondition(run([nil, closed(0.5, 0.3)], &g, from: 0.2).scroll == [0, 0] && g.pinched, "one missed frame doesn't drop it")
        precondition(run([closed(0.5, 0.9)], &g, from: 0.35).scroll == [0] && !g.pinched, "the other hand seen instead: no leap")
        g = Gestures()
        _ = run(still, &g)
        precondition(run([closed(0.5, 0.5)], &g, from: 2).scroll == [0] && !g.pinched, "gone a while: a new pinch")
        g = Gestures()
        _ = run(still, &g)
        _ = run([nil], &g, from: 2)
        precondition(!g.pinched)

        func across(_ from: Double, _ to: Double, frames: Int, y: (Double) -> Double = { _ in 0.5 }, make: (Double, Double) -> Hand = { open($0, $1) }) -> [Hand?] {
            (0..<frames).map { let k = Double($0) / Double(frames - 1); return make(from + (to - from) * k, y(k)) }
        }
        precondition(run(across(0.9, 0.3, frames: 6)).swipes == [.next], "to your left")
        precondition(run(across(0.3, 0.9, frames: 6)).swipes == [.back], "to your right")
        precondition(run(across(0.9, 0.3, frames: 6)).scroll.allSatisfy { $0 == 0 })
        precondition(run(across(0.9, 0.3, frames: 6) + across(0.3, 0.9, frames: 6)).swipes == [.next], "bringing the hand back isn't another")
        precondition(run(across(0.9, 0.3, frames: 6) + [Hand?](repeating: nil, count: 20) + across(0.9, 0.3, frames: 6)).swipes == [.next, .next], "a second one later is")
        precondition(run(across(0.9, 0.3, frames: 40)).swipes.isEmpty, "too slow")
        precondition(run(across(0.7, 0.4, frames: 6)).swipes.isEmpty, "too short")
        precondition(run(across(0.9, 0.3, frames: 6, y: { 0.2 + 0.6 * $0 })).swipes.isEmpty, "slanting: a hand going somewhere")
        precondition(run([open(0.2), open(0.2), open(0.2), open(0.2), open(1.0), open(1.0)]).swipes.isEmpty, "the other hand seen instead")
        precondition(run(across(0.9, 0.3, frames: 6, make: { open($0, $1, fingers: 1.1) })).swipes.isEmpty, "a fist, or a hand around a sandwich")
        precondition(run(across(0.9, 0.3, frames: 6, make: { closed($0, $1) })).swipes.isEmpty, "never while pinching")
        precondition(run(still + across(0.9, 0.3, frames: 6, make: { var h = open($0, $1); h.thumb = h.index; return h })).swipes.isEmpty, "nor with the other fingers straight (an OK sign)")
    }
}
