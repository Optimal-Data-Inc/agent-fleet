// Opti's no-AI side: instant commands (borrowed from Atticus's idea that common requests shouldn't need a model),
// memory ("remember …"), conversations (threads, each with its own Claude session), and proposals: things Opti
// wants to do to your agents, which wait for your OK.
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { SCREENS, type JarvisAction, type JarvisReply, type MacAction } from './ai.ts'
import type { Agent } from './state.ts'
import { db, FLEET_DIR, OWNER } from './store.ts'

// ---------- memory: a Markdown file in sections, kept by Opti and readable by every agent (`fleet memory`) ----------

const MEMORY = join(FLEET_DIR, 'opti-memory.md')
const OLD_MEMORY = join(FLEET_DIR, 'jarvis-memory.md')
export const SECTIONS = [OWNER, 'Company', 'Preferences', 'Projects', 'Notes'] as const
type Section = (typeof SECTIONS)[number]
const MAX = 8000

/** The file as written. Moves the old one-section file under Notes the first time. Only a missing file reads as empty. */
export function readMemory(): string {
  try {
    if (!existsSync(MEMORY) && existsSync(OLD_MEMORY)) { setMemory(`## Notes\n${readFileSync(OLD_MEMORY, 'utf8').trim()}\n`); unlinkSync(OLD_MEMORY) }
    return readFileSync(MEMORY, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw e // anything else must not look like an empty memory: remember() would write over the file
  }
}
/** Atomic: a crash mid-write leaves the old file, never half of the new one. */
export function setMemory(text: string) {
  writeFileSync(`${MEMORY}.tmp`, text)
  renameSync(`${MEMORY}.tmp`, MEMORY)
}

const section = (name = ''): Section => SECTIONS.find(s => s.toLowerCase() === name.trim().toLowerCase()) ?? 'Notes'

/** Heading -> lines as written. The five sections come first (known names in their canonical spelling), then any
 *  hand-written headings in the order found; text before the first heading is Notes. */
function parse(text: string): Map<string, string[]> {
  const m = new Map<string, string[]>(SECTIONS.map(s => [s, []]))
  let cur = 'Notes'
  for (const line of text.split('\n')) {
    const h = line.match(/^## (.+)$/)
    if (h) { const t = h[1].trim(); cur = SECTIONS.find(s => s.toLowerCase() === t.toLowerCase()) ?? t; if (!m.has(cur)) m.set(cur, []); continue }
    if (line.trim()) m.get(cur)!.push(line)
  }
  return m
}
const render = (m: Map<string, string[]>) => [...m].filter(([, lines]) => lines.length).map(([h, lines]) => `## ${h}\n${lines.join('\n')}\n`).join('\n')

export function remember(text: string, where = 'Notes') {
  const line = text.trim().replace(/\n+/g, ' ')
  if (!line) throw new Error('nothing to remember')
  const m = parse(readMemory())
  m.get(section(where))!.push(`- ${line} (${new Date().toLocaleDateString()})`)
  setMemory(render(m))
}

/** Drops every line containing `text` (case-insensitive, at least three characters) under any heading. */
export function forget(text: string): { n: number; dropped: string[] } {
  const want = text.trim().toLowerCase()
  if (want.length < 3) throw new Error('forget needs at least three characters')
  const m = parse(readMemory())
  const dropped: string[] = []
  for (const [h, lines] of m) m.set(h, lines.filter(l => { const hit = l.toLowerCase().includes(want); if (hit) dropped.push(l); return !hit }))
  if (dropped.length) setMemory(render(m))
  return { n: dropped.length, dropped }
}

/** What the brain sees: the file, oldest Notes (then Projects, Company, the owner's, Preferences, then other headings) dropped
 *  past 8000 chars. Never throws: an unreadable file is just no memory this turn. */
export function memory(): string {
  try {
    const m = parse(readMemory())
    const order = ['Notes', 'Projects', 'Company', OWNER, 'Preferences', ...[...m.keys()].slice(SECTIONS.length)]
    let out = render(m)
    while (out.length > MAX) {
      const s = order.find(s => m.get(s)!.length)
      if (!s) break
      m.get(s)!.shift()
      out = render(m)
    }
    return out
  } catch { return '' }
}

// ---------- conversations ----------

export type Thread = { id: number; title: string; session_id: string | null; created_at: number; updated_at: number; music_paused: number; voice: number }
export type Msg = { id: number; thread_id: number; who: 'you' | 'bot'; text: string; meta: string; at: number }
const IDLE_S = 2 * 3600
const VOICE_IDLE_S = 30 * 60
const now = () => Math.floor(Date.now() / 1000)

export const thread = (id: number) => db.prepare('SELECT * FROM jarvis_threads WHERE id = ?').get(id) as Thread | undefined

export function newThread(voice = false): Thread {
  const r = db.prepare('INSERT INTO jarvis_threads (created_at, updated_at, voice) VALUES (?, ?, ?)').run(now(), now(), voice ? 1 : 0)
  return thread(Number(r.lastInsertRowid))!
}

/** The conversation to talk in: the one asked for, else the latest (never one of Opti.app's) if it was active in the last 2 hours, else a new one. */
export function threadFor(id?: number): Thread {
  if (id) {
    const t = thread(id)
    if (t) return t
  }
  const latest = db.prepare('SELECT * FROM jarvis_threads WHERE voice = 0 ORDER BY updated_at DESC LIMIT 1').get() as Thread | undefined
  return latest && now() - latest.updated_at < IDLE_S && !id ? latest : newThread()
}

/** Opti.app's conversation: its last one while that is fresh, else a new one, so a spoken question never carries the long typed chat. */
export function voiceThread(): Thread {
  const latest = db.prepare('SELECT * FROM jarvis_threads WHERE voice = 1 ORDER BY updated_at DESC, id DESC LIMIT 1').get() as Thread | undefined
  return latest && now() - latest.updated_at < VOICE_IDLE_S ? latest : newThread(true)
}

export const threads = (limit = 60) =>
  db.prepare(`SELECT t.*, (SELECT count(*) FROM jarvis_messages m WHERE m.thread_id = t.id) AS count
    FROM jarvis_threads t WHERE EXISTS (SELECT 1 FROM jarvis_messages m WHERE m.thread_id = t.id) ORDER BY updated_at DESC LIMIT ?`).all(limit)

export const messages = (threadId: number) =>
  db.prepare('SELECT * FROM jarvis_messages WHERE thread_id = ? ORDER BY id').all(threadId) as Msg[]

export function addMessage(t: Thread, who: 'you' | 'bot', text: string, meta: object = {}): number {
  const r = db.prepare('INSERT INTO jarvis_messages (thread_id, who, text, meta, at) VALUES (?, ?, ?, ?, ?)').run(t.id, who, text, JSON.stringify(meta), now())
  db.prepare("UPDATE jarvis_threads SET updated_at = ?, title = CASE WHEN title = '' AND ? = 'you' THEN ? ELSE title END WHERE id = ?")
    .run(now(), who, text.replace(/\s+/g, ' ').slice(0, 70), t.id)
  return Number(r.lastInsertRowid)
}

/** Conversations whose last word is yours, from the last half hour: at startup, the ones a restart cut off. */
export const unanswered = () =>
  db.prepare(`SELECT t.* FROM jarvis_threads t JOIN jarvis_messages m ON m.id = (SELECT max(id) FROM jarvis_messages WHERE thread_id = t.id)
    WHERE m.who = 'you' AND m.at > ?`).all(now() - 1800) as Thread[]

/** In use without a word said, such as swiping through Flow. */
export const touchThread = (id: number) => db.prepare('UPDATE jarvis_threads SET updated_at = ? WHERE id = ?').run(now(), id)
// a scheduled routine's thread must not be "the latest": Siri and fleet ask would land in it
export const retireThread = (id: number) => db.prepare('UPDATE jarvis_threads SET updated_at = ? WHERE id = ?').run(now() - IDLE_S, id)
export const setThreadSession = (id: number, sid: string) => db.prepare('UPDATE jarvis_threads SET session_id = ? WHERE id = ?').run(sid, id)
export const setMusicPaused = (id: number, on: boolean) => db.prepare('UPDATE jarvis_threads SET music_paused = ? WHERE id = ?').run(on ? 1 : 0, id)

// ---------- API history: the messages the model saw, so the API can stay stateless ----------

export type ApiMsg = { role: 'user' | 'assistant'; content: unknown }

/** The last `limit` API messages (a full 20-step turn is 41), trimmed so they start at a plain user turn (never at a tool result). */
export function history(threadId: number, limit = 100): ApiMsg[] {
  const rows = db.prepare('SELECT role, content FROM opti_turns WHERE thread_id = ? ORDER BY seq DESC LIMIT ?').all(threadId, limit) as { role: 'user' | 'assistant'; content: string }[]
  const h: ApiMsg[] = rows.reverse().map(r => ({ role: r.role, content: JSON.parse(r.content) }))
  while (h.length && !(h[0].role === 'user' && typeof h[0].content === 'string')) h.shift()
  return h
}

export function addTurns(threadId: number, msgs: ApiMsg[]) {
  const next = (db.prepare('SELECT coalesce(max(seq), 0) AS n FROM opti_turns WHERE thread_id = ?').get(threadId) as { n: number }).n + 1
  const ins = db.prepare('INSERT INTO opti_turns (thread_id, seq, role, content, created_at) VALUES (?, ?, ?, ?, ?)')
  msgs.forEach((m, i) => ins.run(threadId, next + i, m.role, JSON.stringify(m.content), now()))
}
export const deleteThread = (id: number) => {
  db.prepare('DELETE FROM opti_turns WHERE thread_id = ?').run(id)
  db.prepare('DELETE FROM jarvis_messages WHERE thread_id = ?').run(id)
  db.prepare('DELETE FROM jarvis_proposals WHERE thread_id = ?').run(id)
  db.prepare('DELETE FROM opti_drafts WHERE thread_id = ?').run(id)
  db.prepare('DELETE FROM jarvis_threads WHERE id = ?').run(id)
}

// ---------- proposals: changes to agents wait for your OK ----------

export type Proposal = { id: number; thread_id: number; action: string; summary: string; state: 'pending' | 'approved' | 'declined'; result: string | null; created_at: number }

// Stopping an agent, answering its menu, and 'run' (what `work` won't do alone: send, pay, delete, change something live) wait for your OK.
// Everything else runs at once.
const ASK = new Set(['key', 'kill', 'run'])
export const needsApproval = (a: JarvisAction) => ASK.has(a.type)

// A microphone can't tell your voice from a friend's or a video's, so a "yes", spoken or typed, settles only what is easily undone.
const EVERYDAY = new Set(['key', 'reply', 'start', 'pause'])
// GATED in ai.ts, as words. Letters decide where a word ends, so send_message counts and "shipping" doesn't.
// shortcut: words, so a script that does one of these under another name passes; ask a model if that bites
const GATED_WORDS = new RegExp(`(?<![a-z])(${['send(s|ing)?', 'e-?mail(s|ing)?', 'post(s|ing)?', 'repl(y|ies|ying) to', 'invit(e|es|ing)', 'shar(e|es|ing)', 'publish(es|ing)?', 'tweet', 'submit(s|ting)?',
  'spend(s|ing)?', 'pay(s|ing|ments?)?', 'buy(s|ing)?', 'purchas(e|es|ing)', 'money', 'transfer(s|ring)?', 'refund(s|ing)?', 'charg(e|es|ing)',
  'delet(e|es|ing)', 'remov(e|es|ing)', 'rm', 'rmdir', 'unlink', 'trash', 'eras(e|es|ing)', 'wip(e|es|ing)', 'drop(s|ping)?', 'truncate', 'overwrit(e|es|ing)', 'uninstall', 'reset --hard', 'discard', 'clean -[a-z]+',
  'stop(s|ping)?', 'p?kill(s|all|ing)?', 'terminat(e|es|ing)', 'shut ?down', 'reboot', 'sudo',
  'push(es|ing)?', 'force-push', 'merg(e|es|ing)', 'deploy(s|ing|ments?)?', 'releas(e|es|ing)', 'ship(s|ping it)?', 'prod(uction)?', 'go(es|ing)? live', 'live site', 'migrat(e|es|ing|ions?)', 'insert into', 'update \\S+ set', 'alter table', 'dns'].join('|')})(?![a-z])`, 'i')
/** Only a tap on its card may do this. `asking`: what an agent's screen shows when this answers it, null when that can't be read. A key's text is the option it picks. */
export const needsTap = (a: JarvisAction, asking: string | null = '') =>
  !EVERYDAY.has(a.type) || asking === null || GATED_WORDS.test(`${a.text}\n${asking}`)
    || (a.type === 'key' && /don.?t ask|always|bypass|auto-?(accept|approve)|allow all/i.test(a.text)) // that yes would cover every later one too

// app names end up inside AppleScript strings in the CLI, so only plain names get through
const appName = (app: string) => { if (!/^[\w .&'-]{1,60}$/.test(app)) throw new Error('unsafe app name'); return app }

export const SPOTIFY_URI = /^spotify:[a-z]+:[A-Za-z0-9]+$/

/** `fleet mac …` argv for a Mac action. Only known commands; values go in as separate arguments. */
export function macArgv(m: MacAction): string[] {
  const v = (x: string) => (x ?? '').trim()
  switch (m.command) {
    case 'music_play': return ['music', 'play', ...(SPOTIFY_URI.test(v(m.value)) ? [v(m.value)] : [])]
    case 'music_pause': return ['music', 'pause']
    case 'music_next': return ['music', 'next']
    case 'music_previous': return ['music', 'previous']
    case 'music_volume': return ['music', 'volume', /^(up|down)$/.test(v(m.value)) ? v(m.value) : String(Math.max(0, Math.min(100, Number(v(m.value)) || 50)))]
    case 'music_search': return ['music', 'search', v(m.value) || v(m.title)]
    case 'open_app': return ['open', appName(v(m.app))]
    case 'open_url': return ['url', v(m.value)]
    case 'window': return ['window', ['left', 'right', 'full', 'center'].includes(v(m.where)) ? v(m.where) : 'center', ...(v(m.app) ? [appName(v(m.app))] : [])]
    case 'event': return ['event', v(m.title), '--at', v(m.when), '--minutes', String(Number(v(m.minutes)) || 30), ...(v(m.calendar) ? ['--calendar', v(m.calendar)] : [])]
    case 'remind': return ['remind', v(m.title), ...(v(m.when) ? ['--due', v(m.when)] : []), ...(v(m.calendar) ? ['--list', v(m.calendar)] : [])]
    case 'draft': return ['draft', '--to', v(m.to), '--subject', v(m.subject), '--body', m.body ?? '']
    default: throw new Error(`unknown Mac command ${m.command}`)
  }
}

const ideaText = (id?: number) => (db.prepare('SELECT text FROM ideas WHERE id = ?').get(id ?? -1) as { text: string } | undefined)?.text.slice(0, 80) ?? `#${id}`

export function summarize(a: JarvisAction): string {
  if (a.type === 'mac' && a.mac) {
    const m = a.mac
    if (m.command === 'event') return `Add to your calendar: “${m.title}”, ${m.when}${m.minutes ? ` for ${m.minutes} min` : ''}${m.calendar ? ` (${m.calendar})` : ''}`
    if (m.command === 'remind') return `Add a reminder: “${m.title}”${m.when ? `, ${m.when}` : ''}${m.calendar ? ` in ${m.calendar}` : ''}`
    if (m.command === 'draft') return `Save an email draft${m.to ? ` to ${m.to}` : ''}: “${m.subject}”\n\n${m.body.slice(0, 600)}`
    return `${m.command.replace('_', ' ')} ${m.app || m.value || m.title}`.trim()
  }
  if (a.type === 'run') return a.text
  if (a.type === 'start') return `Start a ${a.tool ? a.tool[0].toUpperCase() + a.tool.slice(1) : 'Claude'} agent${a.name ? ` called ${a.name}` : ''}${a.model ? ` (${a.model})` : ''}: “${a.text.slice(0, 160)}”`
  if (a.type === 'reply') return `Send to ${a.agent}: “${a.draft ? a.text : a.text.slice(0, 160)}”`
  if (a.type === 'key') return `Press ${a.key} in ${a.agent}${a.text ? `: “${a.text}”` : ''}`
  if (a.type === 'pause') return `Pause ${a.agent}${a.text ? ` until ${a.text}` : ''}`
  if (a.type === 'kill') return `Stop ${a.agent} for good`
  if (a.type === 'idea_edit') return `Delete the idea “${ideaText(a.edit?.id)}”`
  return `${a.type} ${a.text}`
}

export function propose(threadId: number, a: JarvisAction) {
  const summary = summarize(a)
  const r = db.prepare('INSERT INTO jarvis_proposals (thread_id, action, summary, created_at) VALUES (?, ?, ?, ?)').run(threadId, JSON.stringify(a), summary, now())
  return { id: Number(r.lastInsertRowid), summary, state: 'pending' as const }
}

export const proposals = (threadId: number) => db.prepare('SELECT * FROM jarvis_proposals WHERE thread_id = ? ORDER BY id').all(threadId) as Proposal[]
export const pendingProposals = (threadId: number) => proposals(threadId).filter(p => p.state === 'pending')
export const proposal = (id: number) => db.prepare('SELECT * FROM jarvis_proposals WHERE id = ?').get(id) as Proposal | undefined
export const settleProposal = (id: number, state: 'approved' | 'declined', result = '') =>
  db.prepare('UPDATE jarvis_proposals SET state = ?, result = ? WHERE id = ?').run(state, result, id)

/** "Bye", "that's all", "go away": the conversation is over, no need to ask Claude. */
export const isGoodbye = (said: string) =>
  /^(ok(ay)?,? )?(stop|bye|goodbye|good ?night|see ya|later|that'?s (all|it)|that is all|go away|never ?mind|no thanks|nothing( else)?|i'?m (done|good)|we'?re done|end( conversation)?|thanks?( you)?( jarvis)?( that'?s (all|it))?)[.!]*$/i.test(said.trim())

/** Spoken or typed yes/no when something is waiting for approval. */
export function approvalWord(said: string): 'yes' | 'no' | null {
  const t = said.trim().toLowerCase().replace(/[.!,]+$/, '')
  if (/^(yes|yeah|yep|yup|sure|ok(ay)?|go( ahead)?|do it|approve( it)?|approved|sounds good|go for it|please do)( please)?$/.test(t)) return 'yes'
  if (/^(no|nope|nah|cancel|don'?t|stop|never ?mind|decline)( thanks)?$/.test(t)) return 'no'
  return null
}

const action = (a: Partial<JarvisAction>): JarvisAction =>
  ({ type: 'idea', agent: '', text: '', key: '', tool: '', model: '', effort: '', list: '', name: '', ...a })

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

/** "checkout" finds "importer-checkout"; an exact match wins; two partial matches is ambiguous (null). */
export function findAgent(agents: Agent[], said: string): Agent | null | 'ambiguous' {
  const want = squash(said)
  if (!want) return null
  const live = agents.filter(a => a.controllable)
  const exact = live.find(a => squash(a.name) === want)
  if (exact) return exact
  const partial = live.filter(a => squash(a.name).includes(want) || want.includes(squash(a.name)))
  return partial.length === 1 ? partial[0] : partial.length > 1 ? 'ambiguous' : null
}

/** The screen an action names, as the path its fleet:// link and the web page's hash share. */
export function screenPath(a: JarvisAction, agents: Agent[]): string {
  if (a.screen === 'opti') return 'opti/chat' // plain fleet://opti also starts listening, and she already is
  if (a.screen !== 'agent') { if (!SCREENS.includes(a.screen ?? '')) throw new Error(`Fleet has no screen called ${a.screen}`); return a.screen! }
  const x = findAgent(agents, a.agent)
  if (x === 'ambiguous') throw new Error(`More than one agent matches ${a.agent}. Which one?`)
  if (!x) throw new Error(`I don't see an agent called ${a.agent}`)
  return `agent/${encodeURIComponent(x.name)}`
}

const APP_DIRS = ['/Applications', '/System/Applications', '/System/Applications/Utilities', '/System/Library/CoreServices', join(homedir(), 'Applications')]
const isApp = (name: string) => APP_DIRS.some(d => existsSync(join(d, `${name}.app`)))

/** "open flow", "show me checkout": one of Fleet's own screens. When a name could be several things: a screen, then an agent called
 *  exactly that, then an app on this Mac (null here: instantMac opens it), then an agent with that word in its name. */
export function instantScreen(said: string, agents: Agent[], app = isApp): JarvisReply | null {
  const m = said.trim().toLowerCase().replace(/[.!?]+$/, '').match(/^(?:please )?(open|show(?: me)?|start) (?:(?:the|my) )?(.{2,60}?)( agent| screen| tab)?$/)
  if (!m) return null
  const [, verb, name, kind = ''] = m, screen = name.replace(/^fleet(?:'s)? /, '')
  const open = (to: Partial<JarvisAction>, label: string) => ({ say: `Opening ${label}.`, actions: [action({ type: 'screen', ...to })] })
  // plain "settings" may mean the Mac's
  if (kind !== ' agent' && SCREENS.includes(screen) && (verb !== 'start' || screen === 'flow') && (screen !== 'settings' || screen !== name)) return open({ screen }, screen[0].toUpperCase() + screen.slice(1))
  if (verb === 'start' || kind === ' screen' || kind === ' tab') return null
  const want = squash(name), live = agents.filter(a => a.controllable)
  if (!want) return null
  if (!live.some(a => squash(a.name) === want)) {
    if (verb === 'open' && !kind && app(name)) return null
    // findAgent also takes an agent whose name is inside the words, so "show me the build" would open one called "ui"
    if (!live.some(a => a.name.toLowerCase().split(/[^a-z0-9]+/).some((_, i, parts) => parts.slice(i).join('').startsWith(want)))) return null
  }
  const a = findAgent(agents, name)
  if (a === 'ambiguous') return { say: `More than one agent matches ${name}. Which one?`, actions: [] }
  return a && open({ screen: 'agent', agent: a.name }, a.name)
}

export function summary(agents: Agent[]): string {
  const needs = agents.filter(a => a.status === 'needs_you')
  const working = agents.filter(a => a.status === 'working')
  const waiting = agents.filter(a => a.status === 'waiting')
  const crashed = agents.filter(a => a.status === 'crashed')
  const asks = db.prepare("SELECT r.title, count(*) AS n FROM role_items i JOIN roles r ON r.name = i.role WHERE i.status = 'open' AND i.kind = 'question' GROUP BY r.name").all() as { title: string; n: number }[]
  const parts: string[] = []
  if (needs.length === 0) parts.push(asks.length ? 'No agent needs you.' : 'Nothing needs you right now.')
  else parts.push(`${needs.length === 1 ? 'One agent needs' : `${needs.length} agents need`} you: ${needs.map(a => `${a.name}${a.message ? `, asking ${a.message.replace(/[?.]+$/, '')}` : ''}`).join('; ')}.`)
  if (working.length) parts.push(`${working.length} working${working.length <= 3 ? `: ${working.map(a => a.name).join(', ')}` : ''}.`)
  if (waiting.length) parts.push(`${waiting.map(a => `${a.name} is ${a.working_line ? a.working_line.replace(/^Waiting on:/, 'waiting on') : 'waiting on a background job'}`).join('; ')}.`)
  if (crashed.length) parts.push(`${crashed.map(a => a.name).join(' and ')} crashed.`)
  if (asks.length) parts.push(`${asks.map(q => `${q.title} has ${q.n === 1 ? 'a question' : `${q.n} questions`}`).join(' and ')} for you.`)
  return parts.join(' ')
}

// a command is short; the same words inside a long spoken thought are not one
const isLong = (said: string) => said.trim().split(/\s+/).length > 12

/** Common requests answered instantly without a model call. Anything it doesn't recognise goes to Claude. */
export function instant(said: string, agents: Agent[]): JarvisReply | null {
  const t = said.trim().replace(/[.!]+$/, '')
  // "what does the clerk need from me?": read its open questions out, no model needed
  const long = isLong(t)
  const asked = !long && /^(what|which|any|does|has)\b.*\b(needs?|wants?|ask(ing|ed)?|questions?)\b/i.test(t) && (db.prepare('SELECT name, title FROM roles').all() as { name: string; title: string }[])
    .find(r => new RegExp(`\\b(${[r.name, r.title].map(s => s.replace(/[^\w ]/g, '')).join('|')})\\b`, 'i').test(t))
  if (asked) {
    const qs = db.prepare("SELECT text FROM role_items WHERE role = ? AND kind = 'question' AND status = 'open' ORDER BY id").all(asked.name) as { text: string }[]
    const cards = (db.prepare("SELECT count(*) AS n FROM role_items WHERE role = ? AND kind = 'proposal' AND status = 'open'").get(asked.name) as { n: number }).n
    return { say: `${qs.length ? `${asked.title} has ${qs.length === 1 ? 'one question' : `${qs.length} questions`}. ${qs.map((q, n) => `${qs.length > 1 ? `${n + 1}: ` : ''}${q.text.replace(/[?.]*$/, '?')}`).join(' ')} You can answer me here.` : `${asked.title} has no questions for you right now.`}${cards ? ` ${cards === 1 ? 'One card waits' : `${cards} cards wait`} on its desk in the Team tab.` : ''}`, actions: [] }
  }
  if (!long && /^(status|what'?s (going on|happening|up)|(what|who|which agents?)\b.*\b(needs?|waiting)\b.*\bme\b|anything need(s)? me)\??$/i.test(t))
    return { say: summary(agents), actions: [] }

  let m = t.match(/^(?:idea|note|todo|add (?:an )?idea)\s*[:,-]?\s+(.+)$/i)
  if (m) return { say: 'Noted, in Brain Dump.', actions: [action({ type: 'idea', text: m[1] })] }

  m = t.match(/^pause\s+([\w.-]+)(?:\s+(?:until|till|til)\s+(\d{1,2}:\d{2}|\+\d+[mhd]))?$/i)
  if (m) {
    const a = findAgent(agents, m[1])
    if (a === 'ambiguous') return { say: `More than one agent matches ${m[1]}. Which one?`, actions: [] }
    if (a) return { say: `Pausing ${a.name}${m[2] ? `, back at ${m[2]}` : ''}.`, actions: [action({ type: 'pause', agent: a.name, text: m[2] ?? '' })] }
  }

  m = t.match(/^(?:tell|answer|reply to|say to)\s+([\w.-]+)\s*[:,]?\s+(.+)$/i)
  if (m && !(long && /^(me|us)$/i.test(m[1]))) { // "tell me…" matches any agent with "me" in its name
    const a = findAgent(agents, m[1])
    if (a === 'ambiguous') return { say: `More than one agent matches ${m[1]}. Which one?`, actions: [] }
    if (a) {
      const reply = m[2].trim()
      const yes = /^(yes|yeah|yep|sure|ok(ay)?|go( ahead)?|do it|approve)$/i.test(reply)
      const no = /^(no|nope|don'?t|stop|cancel|deny)$/i.test(reply)
      const pick = a.quick_replies.find(q => q.key === reply)
        ?? (yes ? a.quick_replies.find(q => /^yes\b/i.test(q.label)) : no ? a.quick_replies.find(q => /^no\b/i.test(q.label)) : undefined)
      if (pick) return { say: `Told ${a.name}: ${pick.label}.`, actions: [action({ type: 'key', agent: a.name, key: pick.key, text: pick.label })] }
      if (a.quick_replies.length && (yes || no)) return null // a menu without an obvious yes/no option: let Claude read it
      return { say: `Sent to ${a.name}.`, actions: [action({ type: 'reply', agent: a.name, text: reply })] }
    }
  }
  return null
}

/** "what should I do next", "rank my notes", "prioritize my ideas", "sort my notes by importance" */
export const wantsRanking = (said: string) =>
  !isLong(said) && /\b(what should i (do|work on|tackle) (next|first|now)|what('?s| is) (most )?important|(rank|prioriti[sz]e|triage)\b.*\b(notes?|ideas?|todos?|tasks?|lists?)|sort\b.*\b(notes?|ideas?|tasks?)\b.*\b(importan|priorit))/i.test(said)

/** Mac requests answered without Claude: music controls, what's playing, today's/tomorrow's calendar, opening an app. */
export function instantMac(said: string): { argv: string[]; say?: string } | null {
  const t = said.trim().toLowerCase().replace(/[.!?]+$/, '').replace(/^(jarvis,?\s*)?(please\s+)?/, '')
  if (/^(pause|stop)( the)?( music| spotify| song)?$/.test(t)) return { argv: ['music', 'pause'] }
  if (/^(play|resume|unpause)( the)?( music| spotify)?$/.test(t)) return { argv: ['music', 'play'] }
  if (/^(next|skip)( this)?( song| track)?$/.test(t)) return { argv: ['music', 'next'] }
  if (/^(previous|go back|last)( song| track)$/.test(t)) return { argv: ['music', 'previous'] }
  if (/^(what'?s|what is) (playing|this song)$|^what song is this$/.test(t)) return { argv: ['music', 'now'] }
  let m = t.match(/^(?:set )?(?:the )?volume (?:to )?(\d{1,3})( percent)?$/)
  if (m) return { argv: ['music', 'volume', m[1]] }
  m = t.match(/^turn (?:it|(?:the )?(?:music|volume|spotify)) (up|down)$|^turn (up|down) the (?:music|volume)$/)
  if (m) return { argv: ['music', 'volume', m[1] ?? m[2]] }
  m = t.match(/^what'?s on (?:my )?(?:calendar )?(today|tomorrow|this week)$|^what do i have (today|tomorrow|this week)$/)
  if (m) return { argv: ['calendar', (m[1] ?? m[2]).replace('this week', 'week')] }
  if (/^open (up )?you ?tube$/.test(t)) return { argv: ['url', 'https://www.youtube.com'] }
  m = t.match(/^open ([a-z0-9 .&-]{2,40})$/)
  if (m && !/\b(agent|idea|note|list|folder)\b/.test(m[1])) return { argv: ['open', m[1].replace(/\b\w/g, c => c.toUpperCase())] }
  return null
}

/** A music command that names the music: it means the Mac even while a draft or Flow is open. A bare "pause", "stop" or "next" there doesn't. */
export const musicWords = (said: string) => instantMac(said)?.argv[0] === 'music' && /\b(music|spotify|songs?|track|volume|playing|turn it)\b/i.test(said)

/** Two requests in one sentence ("pause the music and open flow"): no instant command may answer half of it, so she does them all.
 *  "tell checkout to add a title and a footer" is still one. */
export function several(said: string, agents: Agent[]) {
  const parts = said.trim().replace(/[.!?]+$/, '').split(/,?\s+(?:and then|and also|and|then)\s+/i)
  return parts.length > 1 && (/^(please )?open\b/i.test(said.trim())
    || parts.some((p, i) => /\s/.test(p) && !!(instantMac(p) || instantScreen(p, agents) || (i && instant(p, agents))))) // one word alone ("play and pause") is more likely content
}
