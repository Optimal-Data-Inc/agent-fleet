# Agent Fleet

**by [Optimal Data Inc.](https://optimaldata.org)** · MIT licensed

Run Claude Code, Codex, Cursor, Copilot and Antigravity side by side, keep them alive when the
terminal or SSH connection drops, and answer them from your phone. It all runs on your own Mac:
no account, no cloud relay, and the AI features use the subscriptions you already have.

<p align="center"><img src="docs/screenshots/dashboard.png" width="820" alt="The Fleet dashboard: agents from five tools with their status, and one agent's live screen"></p>
<p align="center">
  <img src="docs/screenshots/phone.png" width="250" alt="Fleet on an iPhone: agents that need you, working and done">
  &nbsp;
  <img src="docs/screenshots/ideas.png" width="250" alt="Ideas: lists of notes any of which can become an agent">
  &nbsp;
  <img src="docs/screenshots/opti.png" width="250" alt="Opti, the assistant, answering what needs me">
</p>

- **Every agent in one list:** needs you, working, done or crashed, across all five tools.
- **Answer from anywhere:** one-tap menu answers, a reply box and a full terminal, on the Mac or
  your iPhone over Tailscale, with a push when an agent needs you.
- **Agents that survive:** close the window or lose the SSH connection and the agent keeps going.
  Pause one until 6:30 and it comes back on its own.
- **Opti:** talk or type ("what needs me?", "tell api yes"). It does things right away and asks
  before it touches an agent.
- **Ideas:** a checklist inbox where any idea can become an agent with one tap.
- **Docs:** the notes your agents write, in one place: plans waiting to be done (start an agent on
  one in a tap), what changed lately, folders, search, a map of linked notes, and hand edits.

## Install

```
git clone https://github.com/Optimal-Data-Inc/agent-fleet
ln -s "$PWD/agent-fleet/fleet" ~/.local/bin/fleet     # anywhere on PATH
fleet new my-task        # a protected session in this folder: run claude / codex / agent inside it
fleet dash install       # the dashboard, at login (add --local if you don't use Tailscale)
```

The CLI needs Python 3.9+, tmux, and `lsof`/`ps` (present on macOS and Linux). `caffeinate` is
used when present, so Linux works too; it just doesn't block sleep. The dashboard needs macOS
and Node.js 24+.

## The CLI

```
$ fleet
   PID  TOOL    STATUS            AGE  WHERE                         DIR             TASK
 41922  claude  working       2:14:07  safe · api · background       shop-app        [busy] Add rate limiting to /search
 43310  codex   needs you       31:50  dies with window              landing         Trim the hero copy
  + 3 background helpers (fleet all)

WAITERS
   PID  OWNER                  AGE  COMMAND
 42001  claude 41922       1:03:12  /bin/sh -c until ssh server 'test -f /tmp/done'; do sleep 300; done
```

Agents started in a plain terminal die when that window closes or a Termius / SSH connection
drops, along with the hour of work they were in the middle of. `fleet new NAME` starts a
protected tmux session (with `caffeinate` on macOS so the laptop doesn't sleep) and you run the
agent inside it. `fleet` then shows every agent on the box, whether it is protected, what it is
working on, and any follow-up waiters it armed. `fleet kill` cleans up.

## Commands

| Command | What it does |
| --- | --- |
| `fleet new NAME` | Start a protected session called NAME in the current folder, then run `claude` / `codex` / `agent` inside it |
| `fleet new NAME --tool T [--model M] [--effort E] [--profile P] [--detach] [PROMPT]` | Start NAME already running `claude`, `codex`, `cursor`, `copilot` or `agy`, optionally with a first prompt (`--resume ID` continues a past conversation) |
| `fleet pause NAME` | Stop NAME's agent but keep its conversation; `fleet paused` lists, `fleet unpause ID\|NAME` brings it back |
| `fleet idea [-l LIST] [-p low\|medium\|high] [--from WHO] TEXT` | Jot an idea into `~/.fleet/fleet.db` (Brain Dump unless you name a list), optionally with a priority. `--from "Virtual tester"` (or `"Real tester"`, `Agent`, `Me`) says who it came from: a list holding such notes is shown in sections by who reported them |
| `fleet import-notes [--dry-run]` | Copy your numbered Apple Notes checklists into Ideas, checked items as done (needs Full Disk Access) |
| `fleet rename OLD NEW` | Rename a session |
| `fleet secret set NAME` | Save an API key for your agents at a hidden prompt, into `~/.fleet/secrets` (`list`, `rm NAME`). An agent uses it with `fleet secret run NAME -- COMMAND`: the command gets `$NAME`, and the value is blanked from its output, so the key never lands in the chat. `fleet secret ask NAME [WHY]`, run by an agent, puts a paste box on its page in the app |
| `fleet sudo "WHY" -- COMMAND` | Run by an agent that needs your Mac password: its page in the app shows the exact command and a password box. Run (after Face ID) runs it once and sends the agent the result; the password is not saved |
| `fleet json` | The agent list as JSON (what the dashboard reads) |
| `fleet dash` | Open the dashboard |
| `fleet hooks install` / `uninstall` | Add or remove the Claude Code hooks that report status to the dashboard |
| `fleet mac …` | Opti's Mac abilities: `music`, `calendar`, `event`, `reminders`, `remind`, `draft`, `apps`, `open`, `show` (a Fleet screen), `window`, `screen`, `app install` |
| `fleet tts install` | A natural voice for Opti (Kokoro, runs on this Mac, ~350 MB in `~/.fleet/tts`) |
| `fleet resume [NAME]` | Reattach (no name: the only session, or a list) |
| `fleet peek NAME` | Print the last 40 lines of NAME's screen without attaching |
| `fleet` | Agents you started, what they're doing, and any waiters |
| `fleet all` | Same, plus background helpers (desktop apps, Codex service, chrome bridge, claude-mem) |
| `fleet kill PID\|NAME` | Stop one agent or waiter, or a whole session |
| `fleet kill --all` | Stop every agent and waiter you started, after a y/N prompt |
| `fleet selftest` | Offline check of the process-tree logic |

Inside a session: `Ctrl-b d` detaches (the agent keeps running), `Ctrl-b [` scrolls.

The TASK column reads Claude Code's session files (`~/.claude/sessions/<pid>.json` and the
transcript title) and Codex's thread database (`~/.codex/state_*.sqlite`). Cursor shows no task.

## Dashboard

A web page for the same agents, on the Mac and as an iPhone home-screen app over Tailscale.

```
fleet dash install       # runs the server at login (launchd) and publishes it to your tailnet
fleet hooks install      # optional: exact status from Claude Code instead of reading its screen
fleet dash               # open it on this Mac
fleet dash app           # open it in Safari, then File → Add to Dock for a Mac app
fleet dash update        # after changing the dashboard's code: rebuild + restart
```

`fleet dash install` prints two links that end in `?key=…`. Open one once per device and the key
is remembered. Without it the page shows "Fleet is locked". The key, push keys, profiles, paused
sessions, folders and ideas live in `~/.fleet/` (readable only by you). None of it is in this repo.

**Agents**
- Status at a glance: needs you, working, done, crashed.
- A live **Screen**, a readable **Chat** (Claude and Codex, read from their own logs), and
  **Changes**: git files, commits and push state in the agent's repos.
- One-tap answers to menus, a reply box, and a full terminal. **Terminal** in the sidebar (or
  More, ⌘K, `T`) opens a plain shell on the Mac that keeps running between visits.
- **Phone or Mac:** what you type on a phone (reply box, queued messages, new-agent and idea
  prompts) starts with `[from my phone]`, so an agent knows you can't run things on the Mac right
  now. No tag means the Mac. Menu answers are never tagged. A note handed to an agent opens with
  `[from my "List" list, area: …]`, and from a phone the two merge into one tag
  (`[from my phone · "List" list, …]`). Fleet hides the tag when it shows you your own messages. Tell your agents what to do with it in
  their instructions file (`AGENTS.md`, `CLAUDE.md`).
- **Hold** (phone) or **right-click** (Mac) an agent for rename, move to folder, pause, **pause
  until** a time (it comes back on its own), terminal and kill.
- **Outside Fleet:** agents running in plain terminal windows are listed in their own section.
  **Add to Fleet** (or `fleet adopt PID`) stops one and continues the same conversation inside
  Fleet.
- While an agent works, the chat shows what it's doing and a **Live** view of its screen. The
  **Mode** button sends Shift+Tab.
- **Folders**: you make them, then drag agents in or use the menu. A folder follows the
  conversation, so it survives renames and pause/resume. Past conversations can be filed too.

**New agent**
- Quick start with your default profile, saved profiles, or Custom.
- Custom has **Improve prompt**: Claude rewrites a rough prompt the way Anthropic recommends
  (goal, context, how to verify, real constraints) after a quick read-only look at the project
  for real file names. It lists what it changed and any open questions.
- **Suggest model** picks a tool, model and effort for the task, weighing how much of each
  subscription is left, and offers an alternative.
- **Interview me about an idea** starts a Claude agent that asks one question at a time, pushes
  back, then writes a spec to `docs/ideas/` and adds it to Priority.

**Docs**
- Pick folders of notes in Settings → Docs folders, and subfolders to leave out (a folder name,
  or a path inside one). Hidden folders like `.agents/` count; agent tool config (`.claude`,
  skills folders) doesn't.
- **Plans** are notes in a `plans/pending/` (or `.plans/pending/`) folder. Open one and tap
  **Start agent** to hand it to an agent, which deletes the plan file when it's finished.
- **Recent**, **Folders** and **Search** (inside every note). A note shows the notes that link
  to it, by path, relative link or a file name only one note has.
- **Map**: dots for notes, lines for links, colored by top folder. Tap a dot to open the note.
- **Edit** a note by hand. Saving refuses if an agent changed the file after you opened it, so
  neither of you overwrites the other.

**Ideas**
- Checklist lists. Priority and Brain Dump are pinned; the rest are yours: rename, recolor,
  reorder, delete.
- Repeating items (daily, weekly on a day, monthly on a date, every N days) uncheck themselves
  on schedule.
- **Sort** walks Brain Dump one item at a time with Claude's guess at the right list. Enter
  accepts, 1-9 picks a list, D deletes, A starts an agent, S skips. On a phone, swipe.
- Any idea can become an agent (it shows the agent's status and offers "mark done" when it
  finishes) or an interview.
- Capture with ⌘I, `fleet idea "…"`, or Opti.
- `fleet import-notes` (or Ideas ⋯ → Import from Apple Notes) copies your numbered checklist
  notes, with checked items in Done. macOS only allows this from an app with Full Disk Access.

**Out of usage.** When Claude or Codex stops an agent with "You've hit your … limit", its card says when it
picks up again, and once the limit resets Fleet types `continue` into it (trying again every 30 min if the limit
is still there). Team runs and shared links that stopped on a limit run again too. Restart order, minutes after
the reset: agents 2, Team 5, shared links 8, so the most important work gets the fresh limit first.

**AI order.** Opti's API brain is separate; this order applies to Opti's offline brain, Team, shared links and the other smart features, which run on Claude by default. When Claude is out of
usage, logged out or not installed, Codex answers, then Cursor (Settings → AI order: reorder or turn any off). One
that's out is skipped until its limit resets. Codex and Cursor run on your own CLI logins (never an API key) with
their shell and file tools off; files and Fleet lookups go through Fleet's own permission-checked tools
(`dashboard/server/ai-tools.ts`), and a Team run that may have written files is never handed to another AI. The
background service needs a stored login: `cursor-agent login` once (a `CURSOR_API_KEY` in your shell profile doesn't
reach it).

**History.** Every past Claude and Codex conversation: search, read as chat, resume, file into
folders.

**Team.** Roles are assistants that run on a schedule, such as a daily chief of staff or a weekly clerk.
Each run is a headless `claude -p` on your subscription. Each role's page has its questions for you
(answer in place), its tasks for you (check off or dismiss), a box to tell it something, every run's
summary and cost, and its settings:
- instructions
- schedule (day, week, month, every N days or hours, or manual only)
- model and a dollar cap per run
- what it sees: your open ideas (optionally only some areas) and running agents
- what it can use: read files, the web, writing to one folder with an optional git commit
- its memory, which it rewrites each run and you can edit

A role only answers in JSON. The server writes its items and memory and sends a push, so a role
never edits your ideas. Fleet's server runs the schedule, and a run missed while the Mac slept
happens on wake.

Ask Opti "what does the clerk need from me?" and it reads the questions out. Answer it, tell a role
something, or say "run the clerk now". From a terminal: `fleet role` lists roles, `fleet role NAME`
shows what it needs, and `fleet role NAME answer N TEXT`, `tell TEXT` and `run` do the same.

**Usage.** 5-hour and weekly limits:
- Claude: from Claude Code's status line. Its `statusline.sh` writes `~/.fleet/claude-usage.json`, with the
  weekly % at the day's first reading. The Week bar's tick is even pace (100% spread over 7 days), and under it:
  today's use against today's budget (weekly % left this morning ÷ days left counting today, so over- or
  under-use earlier in the week moves it), and when the week resets.
- Codex: from its session logs.
- Copilot: from the plan counter it prints.
- Cursor and Antigravity don't expose theirs.

**Opti.** The mic in the sidebar, the middle of the phone tab bar, or `J`. Type or talk.
- **Instant, no AI:** "what needs me?", "tell api yes", "pause api until 18:30", "idea: …".
- **Everything else goes to Opti's brain**: Claude Code (`claude -p`, Opus 5.6) on your Claude subscription, streamed
  as she writes it. It can read your agents, idea lists, calendar, reminders and
  music, ask a Claude Code agent about the project when a question needs the codebase, and search
  the web. Lasting notes live in sections (you, the company, preferences, projects, notes) in `~/.fleet/opti-memory.md`; edit them in Settings → **Opti's memory**, say "forget that…", or read them from any agent with `fleet memory`. Ask about a spec or plan and Opti searches your Docs folders first.
- **It does things right away.** Ideas, notes, music, calendar, reminders, email drafts (never sent),
  apps and windows happen as you ask. So does starting, messaging or pausing an
  agent, and stopping a helper of her own. Stopping any other agent, answering its menu, reaching another person, spending, deleting, or changing something live
  shows an **Approve / No** card first. "Yes" or "do it", said or typed, approves the everyday ones: answering an agent's
  menu, starting or pausing an agent. The rest need a tap on the card, and so does a menu whose question is about one of
  those things, "tell api yes" included: a microphone can't tell your voice from someone else's. "No" declines any card.
- **She can look at and do most things on your Mac.** The `work` tool runs Claude Code on your subscription with a shell,
  your files and your Claude connectors (email, Drive, databases), under the project's own `.claude/settings.json` rules and
  the auto-mode check. Risky commands are blocked there (`NEEDS_OK` in `ai.ts`) and become a card; approve it and a
  helper you can watch does it.
- **Her helpers.** Longer jobs go to agents she starts and stops herself. They are listed under a project of their own,
  **Opti**, not among yours, and in a strip in her chat while they run: tap one to open it. When one finishes, crashes or
  gets stuck she says so in the conversation that started it (and as a notification), then closes it; its conversation
  stays in History. A helper started without a card is held to the same `NEEDS_OK` list, and what it couldn't do comes back
  as a card. What makes an agent hers is a row in `opti_helpers` tied to its tmux session, never its name
  (`dashboard/server/helpers.ts`). Move one to another project, or pause it, and it is yours.
- **Conversations.** Each has a title and a 2-hour idle window; tap the title to switch or start fresh.
  Shared between your phone and Mac.
- **Talk** starts a voice conversation. It keeps listening while Opti answers, so you can talk over it;
  saying "that's all" ends it. Music that was playing pauses for the conversation and comes back after.
- **Messages to agents, out loud, wait for your word.** "Tell checkout …" makes a draft on screen: your words with only the
  wording tidied, nothing left out or added. Keep talking to add to it. "Send" sends it, "send it as I said it" sends your exact
  words, "scratch that" drops it; a pause, a "yes" or the end of the conversation never sends it. Typed messages still go at once.
- **Flow by voice.** "Open Flow" brings up the agents waiting on you one at a time. What you say becomes the draft for that
  agent, and sending it brings up the next. Also "next", "skip", "go back", "what's left", "read it", "read all of it", "done".
  Settings → **Opti on Mac** turns off reading drafts and agents out loud, on every device.
- **Usage.** No API key: Opti shares your Claude plan's limits with your agents. When Claude is out, the next one in
  Settings → **AI order** answers, more slowly.
- **Leaving is fine.** She keeps working when you close the app or lose your connection, and sends the reply as a
  notification; come back and the conversation shows she's still on it. `fleet dash update` waits for her to finish, and
  a restart that does cut her off says so in the conversation.
- **Natural voice:** `fleet tts install` adds Kokoro, an open-weight voice model that runs on your
  Mac. Audio is made there and played on whichever device you're using. Opti has one voice,
  Emma (British); until Kokoro is installed she uses the Mac's own voice, and when the Mac
  can't be reached, the device's.
- It answers out loud and can speak alerts when agents need you (a setting, off by default).
- Voice input uses the browser's speech recognition, and you can always type instead.
- **Routines:** "save that as morning brief", then just say "morning brief". "Every morning at 7:30 give me the
  morning brief" runs it daily and pushes the reply to your devices; "morning brief" comes built in. Opti can also
  chart what Fleet's AI has cost per day.

**Opti on your Mac.** One assistant for agents and your day, from your phone or the Mac.
- **Music (Spotify):** "pause", "next song", "what's playing", "volume 30", "play some lo-fi".
- **Calendar and Reminders:** "what's on tomorrow?", "remind me Friday at 9 to check the deploy".
  These go through EventKit, so recurring events and every account on the Mac are included.
- **Email:** "draft a reply to Sam saying I'll send it Monday" saves a draft in Mail. Nothing is
  ever sent.
- **Apps and windows:** "open Figma", "put Safari on the left".
- **Your screen:** "what's on my screen?" (Opti takes a screenshot and reads it).
- **⌃⌥Space** anywhere on the Mac: hold it to talk to Opti, tap it for a hands-free conversation. Or say **“Hey Opti”**:
  the Mac listens for the phrase itself and sends nothing until it hears it; mute it from the menu bar or by saying
  “Opti, stop listening”, or turn it off in Settings. After she answers she listens on for a few seconds, and answers
  only if what she hears is for her; the same goes for words that cut in while she is talking. A panel under the
  menu bar shows the turn, and the menu-bar icon shows how many agents need you (`fleet mac app install`, needs
  macOS 26). Settings → **Opti on Mac** tunes how long Opti waits when you pause mid-thought.
- **Hand gestures**, for reading with one hand busy: say “Opti, camera on” (or pick Gestures in the menu-bar menu), then
  pinch the air and drag to scroll whatever is under the pointer, or swipe an open hand left for the next agent in a
  voice Flow and right for the one before. The camera is off until you ask, a ✋ shows while it is on, no picture leaves
  the Mac, and gestures never send or approve anything. macOS asks to allow the camera and controlling the Mac.
- Fleet's alerts (an agent needs you, a role's brief, a scheduled routine) also arrive as Mac notifications; click
  one to open Fleet there. Allow notifications for Opti when macOS asks. If Fleet's Dock app also has web push on,
  you'll see each alert twice; turn one off.

Everything on this list happens right away. Each ability asks macOS for permission once: Settings → **Mac access** →
**Set up all**, while you're at the Mac.

**Opti outside the dashboard.** `fleet ask "what needs me?"` talks to the same Opti, with the
same memory, cost cap and actions, from any terminal or script. That makes it easy to connect to:

- **Siri, hands-free on the iPhone.** On the phone, open Settings → **Hey Siri** → **Add the Siri
  shortcut** (or run `fleet dash siri` on the Mac and AirDrop the file). Say "Hey Siri, Opti", then
  talk; Siri reads the answer and listens again until you stop talking. To build it by hand instead,
  make a shortcut named "Opti" (its name on the phone):
  1. **Dictate Text.**
  2. **Get Contents of URL:**
     - URL: `https://<your-mac>.<tailnet>.ts.net/api/opti`
     - Method: POST
     - Header: `X-Fleet-Key: <your key>`
     - JSON body: `text` = Dictated Text
  3. **Get Dictionary Value** `say`.
  4. **Speak Text.**

  Then say "Hey Siri, Opti". Tailscale must be on. An older "Jarvis" shortcut keeps working.
- **Share to Fleet from any app.** On the phone, open Settings → **Share to Fleet** → **Add the Save
  to Fleet shortcut** (or `fleet dash share` on the Mac and AirDrop it). Then in Instagram, TikTok,
  Safari or anything else: Share → **Save to Fleet**, and the link lands in the **Shared** list and gets
  its own agent, under **Team → Shared**. It watches the post (the video and caption via `yt-dlp`, frames via
  `ffmpeg`, what's said via `whisper-cli` with `~/.cache/whisper-cpp/ggml-small.bin` if present, claims
  checked on the web) and gives its take: a verdict (worth doing, maybe, skip, just a note), what the post
  says and shows, and an answer to anything you typed with it. Its page has the video at the top and the
  conversation below, so you can keep asking it about that one post. A few cents a post. Run on its own it saves your
  clipboard. It doesn't call the Mac: it adds a reminder to a **Fleet Inbox** list, which iCloud carries over, so it
  works offline, away from the tailnet or with the Mac asleep; the dashboard files it within 30 s of the Mac being awake.
  Re-add the shortcut if yours is from before this (the old one posted straight to the Mac and failed when it was unreachable).

**Keys:**

| Key | Action |
| --- | --- |
| ⌘K | Jump anywhere |
| ⌘I | New idea |
| N | New agent |
| J | Opti |
| ↑ / ↓ | Move through agents |
| 1-9 | Answer menus |
| / | Reply box |

The other smart features (Improve, Suggest, Sort, Interview) run on your own Claude
subscription through the Claude Code CLI (`claude -p`, Sonnet by default; set `FLEET_AI_MODEL`
to change it), with no API key. So does Opti.

**iPhone:**
1. Open the tailnet link in Safari, then Share → Add to Home Screen.
2. Open Fleet from the new icon and tap **Enable notifications**.
3. For one-tap talking, open the tailnet link with `#/opti/talk` in Safari and Add to Home Screen as "Opti"; it starts
   listening when opened. Assign the Siri shortcut to the Action button for hands-free.

You get a push when an agent needs you, finishes or crashes, and tapping it opens that agent.
iOS only allows web push over HTTPS, so enable HTTPS certificates in the Tailscale admin console
(DNS page) before running `fleet dash install`. Without Tailscale, use
`fleet dash install --local` for a Mac-only dashboard.

**How status works:** Claude Code reports exactly through its hooks. Codex, Cursor, Copilot and
Antigravity are read from their screens every 2 seconds, using patterns taken from real captures
(`dashboard/test/fixtures/`). When a guess is wrong, save the screen
(`tmux capture-pane -p -t =NAME: > dashboard/test/fixtures/<tool>/<state>-<label>.txt`) and fix
the pattern in `dashboard/server/detect.ts`. Agents started in a plain terminal window show up
(Claude and Codex ones with their chat), but only agents in tmux (`fleet new` or the dashboard)
can be answered from it.

Needs Node.js 24+. In `dashboard/`:
- `npm test` runs the detector, Ideas and end-to-end tests.
- `npm run typecheck` checks types.
- `npm run dev` serves the page with hot reload against a running server.

## Native apps

SwiftUI apps for the Mac, iPhone and Apple Watch live in `app/`, with widgets and a "Save to Fleet" share
extension. They are clients of the same server as the web dashboard, and the phone web version follows their
look. They are not on the App Store yet, so for now you build them yourself with your own Apple developer
account: set your team in `app/project.yml` (`DEVELOPMENT_TEAM`, and the `org.optimaldata` bundle prefix).
The web dashboard needs none of this.

```
fleet app ship --mac     # build and install ~/Applications/Fleet.app
fleet app ship           # that, plus upload the iPhone app to TestFlight
fleet app pair           # print a one-time link that pairs an iPhone
app/build.sh test        # run the app's tests (mac | ios build only)
app/sim.sh               # open the iPhone app in the simulator with live data
```

- Needs Xcode and `brew install xcodegen`. The Xcode project is generated from `app/project.yml`.
- TestFlight uploads need an App Store Connect API key in `~/.fleet/asc/` (`fleet app ship` says exactly what).
- Pair the phone once: on the Mac, Fleet → More → Pair an iPhone, then scan the code, or open the `fleet app pair` link on the phone.
- iPhone notifications need an APNs key at `~/.fleet/apns.p8` and `apns_key_id`, `apns_team_id` in `~/.fleet/config.json`.

## agent-notify.sh

A small companion: agents call it when a long job finishes, blocks, or gives up, so you get
a ping instead of checking back. It goes to your phone through the dashboard's push
(`POST /api/notify`) when the dashboard runs on this machine and a device is subscribed,
and falls back to Discord otherwise (another machine, dashboard down, no phone set up).

```
export DISCORD_AGENT_WEBHOOK=https://discord.com/api/webhooks/...   # optional fallback
AGENT_NAME=claude ./agent-notify.sh "Nightly import finished: 347 rows loaded"
# → claude @ shop-app: Nightly import finished: 347 rows loaded
```

It never fails the caller: a failed post only warns on stderr.

## The long-wait pattern this supports

Tell your agents (in `AGENTS.md`) that when they start something that takes more than a few
minutes they should arm a follow-up — a background `until <check>; do sleep 300; done` loop
that re-wakes the session — say so in one line, and notify on result. `fleet` shows those
waiters under their owning agent, and `fleet new` is what lets them survive a dropped
connection. See [polyagent-kit](https://github.com/wgrazz/polyagent-kit) for the rule text.

## How it is built

- **`fleet`**: one Python file, standard library only. It finds agents by walking the process tree, keeps them
  alive in tmux, and owns the SQLite file in `~/.fleet/`.
- **`dashboard/server/`**: Node.js running TypeScript directly, no framework. It reads each agent's screen from
  tmux every 2 seconds, takes Claude Code's hooks, serves the HTTP and WebSocket API, and sends pushes.
- **`dashboard/web/`**: React 19 and Vite, plain CSS, installable as a home-screen app.
- **`app/`**: SwiftUI, generated with XcodeGen.

Nothing leaves your machine except what your own agent tools send. The dashboard is locked with a key, binds to
localhost, and reaches your phone only through your own Tailscale network.

## Contributing

Issues and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Found a security problem? See
[SECURITY.md](SECURITY.md).

## License

MIT
