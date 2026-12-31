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
        print("ok")
    }
}
