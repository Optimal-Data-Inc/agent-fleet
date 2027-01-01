// Self-check for Speech.swift's pure functions. Run:
//   swiftc -o /tmp/opti-check dashboard/mac/opti/Speech.swift dashboard/mac/opti/check.swift && /tmp/opti-check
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
        precondition(sendNow("pause the music go ahead") == "pause the music", "go ahead sends now and is stripped")
        precondition(sendNow("what's on today, over") == nil, "over no longer sends")
        precondition(sendNow("go ahead.") == "", "trailing punctuation still matches")
        precondition(sendNow("Pause it, Go Ahead") == "Pause it", "case and the comma are stripped")
        precondition(turnEnds("set the volume to 50", silenceMs: 2000, s), "a number is a word, not a trailing 'to'")
        precondition(sendNow("go ahead and pause it") == nil, "only at the end")
        precondition(sendNow("what is running") == nil, "plain text does not send early")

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
        print("ok")
    }
}
