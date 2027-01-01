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
        print("ok")
    }
}
