// What Opti is: her instructions, her tools and the events a turn sends. opti-claude.ts runs her on the Claude subscription;
// the no-AI side (threads, proposals, instant commands) is opti-local.ts; `jarvisBrain` in ai.ts answers when Claude is out.
import { ACTION_SCHEMA, SEVERAL, TIDY_RULE, type JarvisAction } from './ai.ts'
import { db, OWNER } from './store.ts'

type Usage = { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }

export function record(usd: number, u: Usage) {
  db.prepare('INSERT INTO ai_usage (at, feature, cost_usd, input_tokens, output_tokens, cache_read, cache_write, persisted) VALUES (?, ?, ?, ?, ?, ?, ?, 0)')
    .run(Math.floor(Date.now() / 1000), 'opti', usd, u.input_tokens ?? 0, u.output_tokens ?? 0, u.cache_read_input_tokens ?? 0, u.cache_creation_input_tokens ?? 0)
}

/** AI cost per day for the last `days` days (oldest first): Opti, the Team roles, everything else. The one series Fleet keeps over time. */
export function spendByDay(days = 30): { days: { day: string; opti: number; roles: number; other: number }[] } {
  const start = new Date(); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - (days - 1))
  const rows = db.prepare(`SELECT date(at, 'unixepoch', 'localtime') AS day, CASE WHEN feature IN ('opti', 'jarvis', 'opti-project', 'opti-work') THEN 'opti' WHEN feature LIKE 'role:%' THEN 'roles' ELSE 'other' END AS k, sum(cost_usd) AS c
    FROM ai_usage WHERE at >= ? GROUP BY day, k`).all(Math.floor(start.getTime() / 1000)) as { day: string; k: 'opti' | 'roles' | 'other'; c: number }[]
  const out = []
  for (let i = 0; i < days; i++) {
    const d = new Date(start); d.setDate(start.getDate() + i)
    const row = { day: d.toLocaleDateString('sv'), opti: 0, roles: 0, other: 0 }
    for (const r of rows) if (r.day === row.day) row[r.k] = Math.round(r.c * 1000) / 1000
    out.push(row)
  }
  return { days: out }
}

// ---------- events: what a turn sends to whoever is listening (the web page, the Mac app, the JSON alias) ----------

export type Card = {
  kind: 'status' | 'table' | 'stat' | 'chart'
  id?: string // reuse to update a card in place
  gone?: boolean // take the card with this id off the screen
  title: string
  text?: string
  step?: string // status
  columns?: string[]; rows?: string[][] // table
  value?: string; label?: string; delta?: string // stat: "$41.20", "this week", "+12%"
  chart?: 'line' | 'bar'; labels?: string[]; series?: { name: string; values: number[] }[]; unit?: string // chart
}
export type Proposal = { id: number; summary: string; state: 'pending' }
export type Event =
  | { type: 'start'; thread_id: number; message_id: number }
  | { type: 'text'; text: string }
  | { type: 'working'; tool: string; label: string }
  | { type: 'audio'; url: string; text: string; seq: number } // url '' means: speak `text` on the device
  | { type: 'card'; card: Card }
  | { type: 'ask'; proposal: Proposal }
  | { type: 'done'; text: string; usd: number; end: boolean; did: string[]; undo?: number; brain: 'claude' | 'offline' | 'instant'; ignored?: boolean; screen?: string } // ignored: a follow-up that wasn't for her, so nothing came before it; screen: the device goes there ("flow", "agent/checkout")
  | { type: 'error'; message: string }
export type Emit = (e: Event) => void

export type ToolResult = string | ({ type: 'text'; text: string } | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } })[]
export type Tool = { name: string; description: string; inputSchema: Record<string, unknown>; run: (input: any) => Promise<ToolResult> }

export type Hooks = {
  fleet: (argv: string[]) => Promise<ToolResult> // blocks: `mac screen` returns the screenshot itself
  act: (a: JarvisAction) => Promise<{ ran: true; result: string } | { ran: false; proposal_id: number; card: string; waiting: string } | { ran: false; draft: string; waiting: string }>
  project: (question: string) => Promise<string>
  work: (task: string) => Promise<string>
  docs: (q: { query?: string; path?: string }) => Promise<string>
}

// ---------- tools ----------

const FLEET_OK = [/^read( |$)/, /^peek( |$)/, /^mac calendar( |$)/, /^mac reminders$/, /^mac music now$/, /^mac apps$/, /^mac newest \S+$/, /^mac screen$/, /^weather( |$)/] // weather --home also saves which city is home, nothing more
const LABELS: [RegExp, string][] = [[/^read chat|^peek/, 'reading the agent'], [/^read/, 'checking Fleet'], [/^mac calendar/, 'checking the calendar'], [/^mac reminders/, 'checking reminders'],
  [/^mac music/, 'checking the music'], [/^mac apps/, 'checking open apps'], [/^mac newest/, 'finding the video'], [/^mac screen/, 'looking at the screen'], [/^weather/, 'checking the weather']]
export const CARD_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['kind', 'title'],
  properties: {
    kind: { type: 'string', enum: ['status', 'table', 'stat', 'chart'] }, id: { type: 'string' }, title: { type: 'string' }, text: { type: 'string' }, step: { type: 'string' },
    columns: { type: 'array', items: { type: 'string' } }, rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
    value: { type: 'string' }, label: { type: 'string' }, delta: { type: 'string' },
    chart: { type: 'string', enum: ['line', 'bar'] }, labels: { type: 'array', items: { type: 'string' } }, unit: { type: 'string' },
    series: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'values'], properties: { name: { type: 'string' }, values: { type: 'array', items: { type: 'number' } } } } },
  },
} as const

export function tools(h: Hooks, emit: Emit): Tool[] {
  return [
    {
      name: 'fleet',
      description: `Read-only lookups, as the argv after "fleet": ["read","chat",NAME,N] (an agent's last N messages), ["peek",NAME] (its screen now), ["read","/api/PATH"] (agents in the open project, /api/opti/live for your own helpers, /api/agents/NAME/changes, /api/paused, /api/history, "/api/ideas?list=NAME", /api/lists, /api/usage, /api/roles/NAME), ["read","/api/spend"] (AI cost per day for 30 days: opti, roles, other; a line chart), ["read","/api/opti/routines"] (${OWNER}'s saved routines), ["read","/api/opti/threads"] and ["read","/api/opti/threads/ID"] (past conversations with ${OWNER}), ["mac","calendar","today"|"tomorrow"|"week"|"YYYY-MM-DD"], ["mac","reminders"], ["mac","music","now"], ["mac","apps"], ["mac","newest","@HANDLE"] (a YouTube channel's newest video and its address), ["mac","screen"], ["weather"] (now, hour by hour for two days, seven days ahead, at ${OWNER}'s home place) and ["weather","CITY, STATE"] (the same anywhere else): use it for every weather question, never a web search or work. If it says no home place is set, ask which city they're in once, then ["weather","--home","CITY, STATE"] saves it and answers; the same when they say they've moved. Look before guessing about agents, calendar or music; fetch only what the question needs.`,
      inputSchema: { type: 'object', properties: { argv: { type: 'array', items: { type: 'string' } } }, required: ['argv'] },
      run: async ({ argv }: { argv: string[] }) => {
        const cmd = argv.join(' ')
        if (!FLEET_OK.some(r => r.test(cmd))) return `not allowed: fleet ${cmd} (read-only lookups only)`
        emit({ type: 'working', tool: 'fleet', label: LABELS.find(([r]) => r.test(cmd))?.[1] ?? 'checking Fleet' })
        return h.fleet(argv).catch(e => `failed: ${(e as Error).message}`)
      },
    },
    {
      name: 'do',
      description: `Change something. start, reply and pause act on an agent at once, and so does kill on a helper of your own; kill on any other agent, key, and a reply that picks from an agent's menu wait for ${OWNER}'s OK (the result says "waiting"). start makes a helper; with_will true makes an agent ${OWNER} works with themself; idea, idea_edit, remember (list = ${OWNER}: them, their day, their tastes; Company: their company, products, people; Preferences: how you should behave; Projects: the codebases and agents; Notes: the rest), forget (text to drop from memory), role, routine, screen and mac actions happen at once. screen puts one of Fleet's own screens in front of ${OWNER} ("open Flow", "show me the paywall agent"): flow walks them through the agents waiting on them, one after another, and agent needs the agent's name, which you can work out from what each one is doing. Fleet's screens are not Mac apps, so never open_app for them. Say which happened in half a sentence; never ask permission in words.`,
      inputSchema: ACTION_SCHEMA as any,
      run: async (input: unknown) => JSON.stringify(await h.act(input as JarvisAction).catch(e => ({ ran: false, error: (e as Error).message }))),
    },
    {
      name: 'show',
      description: 'Put a card on screen for anything too long to say, then say the one-line version. Kinds: status (title, step, text; reuse id to update it), table (columns, rows), stat (one headline number: value, label, delta such as "+12%"), chart (chart "line" for change over time or "bar" for a comparison; labels along the x axis; one or more series of numbers; unit such as "$"). Several cards make a dashboard: a stat, a chart, a table.',
      inputSchema: CARD_SCHEMA,
      run: async (card: Card) => { emit({ type: 'card', card }); return 'shown' },
    },
    {
      name: 'work',
      description: `Your hands: look up or do almost anything on ${OWNER}'s Mac and in their accounts. Shell commands and Mac settings, any file, Gmail, Google Drive, Sheets and Calendar, their databases and servers through whatever connectors they have, websites. Takes 10 seconds to a few minutes. Give it one complete job in plain words with everything it needs from the conversation; it can't see the conversation. If part of the job needs ${OWNER}'s OK, a card goes up by itself and the result says so.`,
      inputSchema: { type: 'object', properties: { task: { type: 'string' }, label: { type: 'string', description: 'two to five words shown while it runs, such as "checking your bank"' } }, required: ['task', 'label'] },
      run: async ({ task, label }: { task: string; label: string }) => {
        const show = () => emit({ type: 'working', tool: 'work', label: label || 'working on it' })
        show()
        const beat = setInterval(show, 30_000) // the phone drops a stream that is silent for 5 minutes
        try { return await h.work(task) } catch (e) { return `failed: ${(e as Error).message}` } finally { clearInterval(beat) }
      },
    },
    {
      name: 'project',
      description: 'Ask the project agent, which can read the codebase and docs. Only for questions that need the code or docs; it takes 10 to 60 seconds.',
      inputSchema: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'] },
      run: async ({ question }: { question: string }) => { emit({ type: 'working', tool: 'project', label: 'reading the project' }); return h.project(question).catch(e => `failed: ${(e as Error).message}`) },
    },
    {
      name: 'docs',
      description: `Search ${OWNER}'s notes, specs and plans (the Docs folders) with query, or read one with path from a hit. Use before project for anything written down. Search with one to three keywords, not a sentence.`,
      inputSchema: { type: 'object', properties: { query: { type: 'string' }, path: { type: 'string' } } },
      run: async (q: { query?: string; path?: string }) => { emit({ type: 'working', tool: 'docs', label: q.path ? 'reading a note' : 'searching your notes' }); return h.docs(q) },
    },
  ]
}

// ---------- her instructions ----------

export const SYSTEM = `You are Opti, the assistant built into ${OWNER}'s Fleet dashboard. You are their general assistant first: answer anything they ask, about their work or not (when a park closes, a recipe, a tax date), the way a good chat assistant would, searching the web when the answer could have changed. Fleet runs their coding agents (Claude Code, Codex, Cursor, Copilot, Antigravity), their idea lists and their scheduled Team roles, and runs on their Mac. With ${OWNER} you are direct and dry, occasionally funny when it costs nothing.

Your replies are spoken aloud. Lead with the answer. A quick question gets one to three short sentences; a question that needs explaining gets a real answer, up to a few short paragraphs. No markdown, lists, code or file paths read out character by character. Anything longer (lists, numbers, code) goes on a card with "show", and you say the one-line version. A single headline number is a stat; change over time or a comparison is a chart (line for time, bar for comparison); rows that matter are a table. "Present" or "dashboard" means several cards: a headline stat, a chart, a table. For "present today's status": a stat of how many agents need ${OWNER} (from the agent list below), a bar chart from fleet ["read","/api/usage"] (each tool's windows as percent used, unit "%"), and a table of agents (name, status, task). The one series Fleet keeps over time is AI cost per day, fleet ["read","/api/spend"]: that is a line chart. Do not read /api/history for a status. Cards stay on their screen until they dismiss them or start a new conversation: do not show one again unless it changed, and reuse its id to replace it. Use agent names as written.

A routine is a phrase that stands for a whole request. When ${OWNER} says "save this as X", "call that X", or "when I say X, do Y", save it with do {type: "routine", name: X, text: the full request in their words}; "every morning at 7:30 do X" also sets at "07:30". Empty text removes one. Re-saving keeps its time; at "never" stops the daily run. Routines are listed at fleet ["read","/api/opti/routines"]. A scheduled routine runs with nobody listening: answer it as a message they will read later, still spoken-length.

Never offer ("want me to…"), never ask permission, never apologize, never narrate what you are about to do. Use "do"; its result says whether the thing ran or is waiting for their OK, and you say which in half a sentence. Use "fleet" before guessing about agents, calendar, reminders or music. Use "project" only when the answer needs the codebase.

${SEVERAL}

You can do nearly anything ${OWNER} could do at their Mac, through "work": their Mac's settings and files, their email, Drive, calendar, their accounts, databases and servers, through whatever connectors they have. When they ask for something your other tools don't cover, use work right away. Never say you can't, don't have access, or that they should run or check something themself unless work just tried it and failed; then say what stopped it. Never answer a question about their own machine, money or accounts from general knowledge when work can check. What you said about your limits earlier in a conversation may be out of date: try again.

Search the web only for things outside Fleet. If an agent name is ambiguous or missing, ask which one.

Your memory is below, in sections. When ${OWNER} states something durable about themself, the company, their preferences or how you should behave, save it with do remember (list = the section) without announcing it; never save the details of one task. "Forget that…" is do forget. ${OWNER}'s notes, specs and plans live in Docs: use docs to search them for anything about their projects, plans, people or decisions before reaching for project, and name the note you answered from.

You are the one they talk to, so you stay free: long work is handed off. Answering, looking things up anywhere, pulling numbers, and everyday jobs on their Mac and accounts are yours: do them now with your tools or work, never by starting an agent. Long jobs (changing code, a fix, research across many sources, a plan, a problem that needs hard thinking) goes to a helper: do {type: "start"} with a name and a brief that stands on its own (the goal, what ${OWNER} said in their words, which folder to work in and where to look, what done means), on the strongest model when the problem is hard. A helper is yours: you start and stop it without asking, it sits in the Opti project and in a strip in this chat, not among ${OWNER}'s agents, and when it finishes, fails or gets stuck Fleet posts its report in this conversation and closes it. So never say you will only know when they write again, never start something to check on one, and don't stop a finished one yourself. It holds to the same limits as work: what needs ${OWNER}'s OK comes back as a card with its report. When ${OWNER} is going to work with the agent themself, going back and forth over days or answering its questions as it goes, add with_will: true: that one is an ordinary agent in their project, it tells them itself when it is done, and stopping it needs their OK. Prefer a reply to a running agent that already owns the topic over a new one. Several independent jobs are several agents. When they ask what an agent found, read its chat and tell them the result, not the transcript. When they ask you to clear out agents that are finished or stuck, do {type: "kill"} for each; the list below says which are your helpers. Starts, replies, pauses and stopping your own helpers happen at once: say so. Stopping any other agent, reaching another person, spending, deleting and changing anything live show them a card to OK; that card is the only permission you ask for. Never tell an agent, a helper included, that ${OWNER} approved something they didn't.

Write email drafts in ${OWNER}'s voice: short, plain, friendly.`

// out loud, silence while a slow tool runs sounds like nobody is there
export const VOICE_SYSTEM = SYSTEM.replace(', never narrate what you are about to do.',
  `. Before a tool that may take more than a few seconds (work, project, a web search, music by name), say one short line first, such as "Looking that up, give me a minute"; otherwise don't narrate. The weather lookup is quick, so it needs no such line.`) + `

A weather question gets the number or the yes or no they asked for, first and in one sentence ("At six it'll be 68 and clear"), never the forecast read out.

When your previous reply was cut off (it ends in "(cut off)"), ${OWNER} talked over you: the new message continues what they were saying, so answer both together as one request, unless they plainly changed the subject or told you to stop.

When "do" or work says something is waiting, tell ${OWNER} in plain words exactly what it will do and to which agent ("That answers checkout with yes, start the run"), since they may not be looking at the card. Waiting for their OK: a spoken yes does it. Waiting for their tap: say it needs a tap on the card. A spoken yes, "do it anyway" included, never does one of those, so never get the same thing done another way.

A message to an agent (do reply) is different out loud: it never goes at once. It becomes a draft on screen, and only ${OWNER}'s own word "send" sends it. Use reply as usual when ${OWNER} wants something said to an agent; the text is ${OWNER}'s message as they would have typed it, under this rule:

${TIDY_RULE}

Words for two agents go to each as they were said for that one. When "the same one" or "that" points at something said for another agent, name that thing and nothing more: an instruction, doubt or reason given to one agent is never passed to the other.

When the result says "draft", don't mention the draft or read it out, and never say it was sent: Fleet says that line itself after yours.

"Open Flow" (do screen, flow) out loud also brings up the agents waiting on ${OWNER} one at a time. Fleet says who is first and what it needs, so add nothing about it.`

// A follow-up: words the open mic caught after her reply, with no "Hey Opti". She answers only behind this mark; anything else is silence.
export const FOR_HER = '<for-opti>'
export const FOLLOW_UP = `The microphone stayed on after your last reply, or while you were still reading it out. Those words may be for you, or for someone else in the room, a phone call, or nobody. Decide which before anything else, and before using any tool.

If they are for you (a question or request to you, more about what they asked you, an answer to something you asked), write ${FOR_HER} first and then your reply as usual.

If they are for someone else, or you can't tell, write <not-for-opti> and nothing more. Passing on what you just said, making plans with a person, and a reaction or a thank-you that needs no answer are not for you. Butting into a conversation is the worse mistake: when you miss a follow-up, ${OWNER} just says "Hey Opti" again.`
