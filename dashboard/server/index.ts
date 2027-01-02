// Fleet dashboard server: binds to 127.0.0.1 only (`tailscale serve` publishes it to the tailnet over HTTPS)
// and requires the access key from ~/.fleet/config.json on every API and WebSocket request.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { basename, extname, join, normalize, sep } from 'node:path'
import { agentNeeds, AI_DIR, aiOrder, aiStatus, findSong, HELPER_ABOUT, helperReport, NEEDS_OK, improvePrompt, interviewPrompt, jarvisBrain, operate, projectAnswer, recommend, tidyDraft, type JarvisAction } from './ai.ts'
import { PROVIDERS } from './fallback.ts'
import { changes } from './git.ts'
import { conversations, transcript } from './history.ts'
import * as helpers from './helpers.ts'
import * as ideas from './ideas.ts'
import * as team from './roles.ts'
import * as desks from './desks.ts'
import * as shares from './shares.ts'
import * as projects from './projects.ts'
import * as secrets from './secrets.ts'
import * as sudo from './sudo.ts'
import * as tools from './tools.ts'
import { alertsSince, notify, publicKey, pushAll, subscribe } from './push.ts'
import { deviceCount, registerDevice, sendApns } from './apns.ts'
import { claimPairCode, newPairCode } from './pair.ts'
import { alerts, answerAsk, ingestHook, lateAnswer, list, looked, openAsk, poll, pollAsk, startPolling, type Agent } from './state.ts'
import { config, dailyBackup, db, FLEET_BIN, FLEET_DIR, MAC_DEFAULTS, macSettings, OWNER, saveConfig } from './store.ts'
import { capture, killSession, run, sendKey, sendText, sessionKey } from './tmux.ts'
import { AFTER_RESET, liveTail, menuUp, tail } from './detect.ts'
import { usage } from './usage.ts'
import { models } from './models.ts'
import { kokoroInstalled, speech } from './tts.ts'
import { readFileSync as readFile } from 'node:fs'
import { gzipSync } from 'node:zlib'
import * as F from './opti-flow.ts'
import * as L from './opti-local.ts'
import * as R from './routines.ts'
import * as O from './opti.ts'
import { brain } from './opti-claude.ts'
import { audioFile, Speaker, type Voice } from './speaker.ts'
import { FileError, fileAt, findFiles, INLINE, readText } from './files.ts'
import * as docs from './docs.ts'
import * as tests from './tests.ts'
import { behind, checkAll, updates, upgrade } from './updates.ts'
import { notePrompt, queuedTag } from '../web/src/areas.ts'
import { attach, shells } from './ws.ts'

const NAME = /^[A-Za-z0-9._-]{1,40}$/ // same rule as the fleet CLI
const TOOLS = new Set(['claude', 'codex', 'cursor', 'copilot', 'agy', ...(process.env.FLEET_EXTRA_TOOLS ?? '')
  .split(',').filter(Boolean).map(s => s.split('=')[0])])
const DIST = join(import.meta.dirname, '..', 'dist')
const KEY = Buffer.from(config.key)

class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const cookies = (req: IncomingMessage) =>
  Object.fromEntries((req.headers.cookie ?? '').split(';').map(c => c.trim().split('=').map(decodeURIComponent)))

const keyOk = (given: unknown) =>
  typeof given === 'string' && given.length === KEY.length && timingSafeEqual(Buffer.from(given), KEY)

export const authorized = (req: IncomingMessage) => keyOk(req.headers['x-fleet-key']) || keyOk(cookies(req).fleet_key)

async function body(req: IncomingMessage, max = 1 << 20): Promise<Record<string, any>> {
  let raw = ''
  for await (const chunk of req) {
    raw += chunk
    if (raw.length > max) throw new HttpError(413, 'body too large')
  }
  try {
    const parsed = raw ? JSON.parse(raw) : {}
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error()
    return parsed
  } catch {
    throw new HttpError(400, 'body must be a JSON object')
  }
}

// gzip text bodies over 1 KB when the client accepts it: a phone on weak signal re-polls these every few seconds.
// Call before writeHead (it sets headers). Whole-body only, so never use it on a streamed response.
export const gz = (res: ServerResponse, body: string | Buffer) => {
  if (Buffer.byteLength(body) < 1024 || !/\bgzip\b/.test(String(res.req?.headers['accept-encoding'] ?? ''))) return body
  res.setHeader('Content-Encoding', 'gzip')
  res.setHeader('Vary', 'Accept-Encoding')
  return gzipSync(body)
}

const send = (res: ServerResponse, status: number, data?: unknown) => {
  const body = gz(res, data === undefined ? '' : JSON.stringify(data))
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(body)
}

const fleet = (args: string[], cwd?: string) =>
  run(FLEET_BIN, args, cwd).catch((e: any) => {
    throw new HttpError(400, (e.stderr || e.message || 'fleet failed').trim())
  })

/** A note into its list; with no list, a link goes to Shared and gets broken down in the background, anything else to Brain Dump. */
const file = (text: string, list = '', area?: string, origin?: string, project?: number) => {
  list ||= shares.link(text) ? shares.LIST : 'Brain Dump'
  const id = ideas.addIdea(text, list, { area, origin, project })
  if (list === shares.LIST) shares.breakDown(id).catch(e => console.error(`share ${id}:`, e))
  return id
}

// "Save to Fleet" on the phone adds to the Fleet Inbox reminders list (works with the Mac asleep or away); file what's there
let inboxError = ''
const emptyInbox = async () => {
  const items = JSON.parse(await run(FLEET_BIN, ['mac', 'inbox'])) as { id: string; title: string; notes: string }[]
  for (const r of items) {
    const text = [r.title, r.notes].filter(Boolean).join('\n\n').trim()
    if (text) file(text)
  }
  if (items.length) await run(FLEET_BIN, ['mac', 'inbox', '--done', ...items.map(r => r.id)])
  inboxError = ''
}

const str = (v: unknown, max = 200) => (typeof v === 'string' && v.length <= max ? v : '')

const agentOr404 = (name: string) => {
  const a = list().find(a => a.name === name)
  if (!a) throw new HttpError(404, `no agent named ${name}`)
  if (!a.controllable) throw new HttpError(409, `${name} isn't in tmux, so it can't be controlled from here`)
  return a
}

type StartOpts = { name?: string; profile?: string; tool?: string; model?: string; effort?: string; cwd?: string; prompt?: string; resume?: string; folder_id?: number; place?: string }

/** The Docs folders and what to skip in them, for the project or sub-project that is open. */
const openDocs = (): [string[], string[]] => { const d = projects.docs(); return [d.folders, d.skip] }

/** One of Opti's helpers: where it reports, and what it may never do. Never taken from a request: only Opti's own code makes one. */
type HelperOpts = { thread: number; task: string; about?: string; deny?: string[] }

/** Start an agent the same way `fleet new` does; used by New agent, Ideas, Interview, History and Opti. */
export async function startAgent(b: StartOpts, helper?: HelperOpts): Promise<{ name: string }> {
  const profile = str(b.profile, 80)
  const prof = profile ? db.prepare('SELECT * FROM profiles WHERE name = ?').get(profile) as any : null
  if (profile && !prof) throw new HttpError(404, `no profile named ${profile}`)
  const tool = str(b.tool, 20) || prof?.tool || 'claude'
  if (!TOOLS.has(tool)) throw new HttpError(400, `unknown tool ${tool}`)
  let name = str(b.name, 40) || `${tool}-${randomBytes(2).toString('hex')}`
  if (!NAME.test(name)) name = name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || `${tool}-${randomBytes(2).toString('hex')}`
  if (list().some(a => a.name === name)) name = `${name.slice(0, 35)}-${randomBytes(2).toString('hex')}`
  // what it is for: said outright, else the folder it goes in, else the sub-project that is open. It starts at the top of
  // that project, with everything the project has, and is told which part it is on. A resumed one knows, and stays as it was
  const open = projects.sub(), folder = typeof b.folder_id === 'number' ? b.folder_id : null
  const at = b.resume ? null : projects.spotAt(b.place) ?? projects.spotAt(projects.folderPlace(folder)) ?? (open && projects.spotAt(`sub:${open.id}`))
  const cwd = str(b.cwd, 1000) || prof?.cwd || at?.project.folder || config.cwd || homedir()
  if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new HttpError(400, `no such folder: ${cwd}`)
  const args = ['new', name, '--detach', ...(profile ? ['--profile', profile] : []), '--tool', tool]
  for (const k of ['model', 'effort', 'resume'] as const) if (str(b[k], 80)) args.push(`--${k}`, str(b[k], 80))
  const about = [at?.sub && projects.about(at), helper?.about].filter(Boolean).join('\n\n')
  if (about) args.push('--about', about)
  if (helper?.deny) args.push('--deny', JSON.stringify(helper.deny))
  const prompt = str(b.prompt, 100_000)
  if (prompt) args.push('--', prompt)
  // list() lags a launch, so two started together can pick the same name: the second takes a suffix
  await fleet(args, cwd).catch(async e => {
    if (!String(e?.message).includes(`A session named ${name} already exists`)) throw e
    args[1] = name = `${name.slice(0, 35)}-${randomBytes(2).toString('hex')}`
    await fleet(args, cwd)
  })
  if (helper) helpers.add(await sessionKey(name), name, helper.thread, helper.task) // before anything lists it as an ordinary agent
  else if (folder !== null) place(`name:${name}`, folder)
  else if (open?.areas[0] && at?.sub?.id === open.id) place(`name:${name}`, areaFolder(open.areas[0]))
  projects.placeAgent(`name:${name}`, helper ? null : at && (at.sub ? `sub:${at.sub.id}` : String(at.project.id))) // null clears what an ended agent of this name left
  await poll() // so the next list the page sees already reflects this
  return { name }
}

const efforts = new Map<number, string>()
async function claudeEffort(pid: number | null) {
  if (pid && efforts.has(pid)) return efforts.get(pid)!
  const args = pid ? await run('ps', ['-o', 'args=', '-p', String(pid)]).catch(() => '') : ''
  let e = String(args).match(/--effort[= ](\S+)/)?.[1] ?? ''
  if (!e) try { e = JSON.parse(readFile(join(homedir(), '.claude', 'settings.json'), 'utf8')).effortLevel ?? '' } catch {}
  if (pid) efforts.set(pid, e)
  return e
}

// ---------- folders ----------
// An agent's folder follows its conversation id when it has one (so it survives pause/resume and renames),
// otherwise its session name.
const placements = () => new Map((db.prepare('SELECT key, folder_id FROM placements').all() as { key: string; folder_id: number }[]).map(r => [r.key, r.folder_id]))

function place(key: string, folder: number | null) {
  if (folder === null) db.prepare('DELETE FROM placements WHERE key = ?').run(key)
  else db.prepare('INSERT INTO placements (key, folder_id) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET folder_id = excluded.folder_id').run(key, folder)
}

/** The folder named after a note's area, made if missing: an agent started from a note lands in it. */
function areaFolder(area: string) {
  const f = db.prepare('SELECT id FROM folders WHERE name = ? AND project_id IS ?').get(area, projects.here()) as { id: number } | undefined
  if (f) return f.id
  const pos = (db.prepare('SELECT coalesce(max(position), 0) + 1 AS p FROM folders').get() as { p: number }).p
  return Number(db.prepare('INSERT INTO folders (name, color, position) VALUES (?, ?, ?)').run(area, projects.areas().find(a => a.name === area)?.color ?? '#8e8e93', pos).lastInsertRowid)
}
// one folder per area, once, so a folder you delete stays deleted (until a note in that area starts an agent)
if (!config.area_folders) { for (const a of projects.areas()) areaFolder(a.name); saveConfig({ area_folders: true }) }
const ideaFolder = (b: any, area: string | null) => (typeof b.folder_id === 'number' ? b.folder_id : area ? areaFolder(area) : undefined)

const agentKey = (a: { name: string; session_id: string }) => (a.session_id ? `sid:${a.session_id}` : `name:${a.name}`)

function decoratedAgents() {
  const map = placements(), moved = projects.agentPlaces(), open = tools.asks(), hers = helpers.open()
  return list().map(a => {
    const helper = !!helpers.of(a, hers) // listed under Opti's own project, wherever it works
    let folder = map.get(`sid:${a.session_id}`) ?? map.get(`name:${a.name}`) ?? null
    if (a.session_id && !map.has(`sid:${a.session_id}`) && map.has(`name:${a.name}`)) { // adopt the id once it shows up
      place(`sid:${a.session_id}`, map.get(`name:${a.name}`)!)
      place(`name:${a.name}`, null)
      folder = map.get(`name:${a.name}`)!
    }
    const at = moved.get(`sid:${a.session_id}`) ?? moved.get(`name:${a.name}`) ?? null
    if (a.session_id && at && !moved.has(`sid:${a.session_id}`)) { projects.placeAgent(`sid:${a.session_id}`, at); projects.placeAgent(`name:${a.name}`, null) }
    return { ...a, key: agentKey(a), key_ask: secrets.keyAsk(a.name), sudo_ask: sudo.sudoAsk(a.name), tool_ask: open.get(a.name) ?? null, helper, folder_id: helper ? null : folder, place: helper ? projects.optiPlace() : at, queued: queue.filter(q => q.agent === a.name).map(({ id, text }) => ({ id, text })) }
  })
}

// ---------- queued messages ----------
// Typed while the agent was busy: each goes out once the agent has finished its turn (and has had a turn since the
// last queued one went out), instead of interrupting it. A message is only removed once it has actually been sent;
// one whose agent has gone stays (Agents shows it) until you send it somewhere else or delete it.
type Queued = { id: number; agent: string; text: string; at: number }
/** Send an agent something once it is free: typed at once, it could land in a menu it is showing. */
async function enqueue(agent: string, text: string) {
  db.prepare('INSERT INTO queued (agent, text, at) VALUES (?, ?, ?)').run(agent, text, Math.floor(Date.now() / 1000))
  loadQueue()
  await sendQueued() // it may already be free
}
let queue = db.prepare('SELECT id, agent, text, at FROM queued ORDER BY id').all() as Queued[]
const loadQueue = () => { queue = db.prepare('SELECT id, agent, text, at FROM queued ORDER BY id').all() as Queued[] }
async function sendOne(q: Queued, to = q.agent) {
  await sendText(to, q.text)
  db.prepare('DELETE FROM queued WHERE id = ?').run(q.id)
  loadQueue()
}
const sentAt = new Map<string, number>()
const IDLE = new Set(['done', 'ready', 'waiting'])

async function sendQueued() {
  for (const a of list()) {
    const next = queue.find(q => q.agent === a.name)
    if (!next || !a.controllable || !IDLE.has(a.status)) continue
    const last = sentAt.get(a.name) ?? 0
    if (a.status_since < last && Date.now() - last < 20_000) continue // still hasn't picked up the last one (or the send failed: retry in 20 s)
    sentAt.set(a.name, Date.now())
    // it finished a turn after you wrote this (at is in whole seconds), so you hadn't seen that reply: say so
    const missed = !next.text.startsWith('[Fleet]') && a.status_since >= (next.at + 1) * 1000
    await sendOne(missed ? { ...next, text: queuedTag(next.text) } : next).catch(e => console.error(`couldn't send queued message to ${a.name}, keeping it:`, (e as Error).message))
  }
}

/** A message typed into an agent, as the Agents screen sends it. */
const typed = (a: { name: string; status: string }, text: string, phone: boolean) => sendText(a.name, a.status === 'needs_you' ? text : phoneTag(phone, text))
/** The answer to a question or plan an agent has open as a form. */
async function answerForm(id: string, b: Record<string, unknown>, phone: boolean) {
  const agent = list().find(a => a.ask?.id === id && a.controllable)
  const err = answerAsk(id, b)
  if (err) throw new HttpError(409, err)
  const late = agent && lateAnswer(id)
  if (late) { // the hook stopped waiting: close the terminal's own prompt and send the answer as a message
    await sendKey(agent.name, 'Escape')
    await new Promise(r => setTimeout(r, 300))
    await sendText(agent.name, phoneTag(phone, late))
  }
  await poll()
}

/** Send a draft the way the Agents screen would: into its form if it has one open, queued while it is busy or has something queued, else now. */
async function sendDraft(id: number, text: string, phone: boolean): Promise<{ said: string; menu?: boolean }> {
  const d = F.draft(id)
  if (!d) throw new Error('That draft is already gone')
  const a = list().find(x => x.name === d.agent && x.controllable)
  if (!a) throw new Error(`I don't see ${d.agent} any more, so the draft is still here`)
  const asks = a.ask?.kind === 'question' ? a.ask.questions : []
  if (asks.length > 1) throw new Error(`${a.name} has ${asks.length} questions open at once. Answer them on its screen; the draft is still here`)
  // typed into a menu, the Enter after it would pick whatever is highlighted
  const menu = !a.ask && a.status === 'needs_you' && (a.quick_replies.length > 0 || menuUp(await capture(a.name).catch(() => '')))
  if (!F.settleDraft(id, 'sent')) throw new Error('That draft is already gone')
  try {
    if (a.ask) await answerForm(a.ask.id, a.ask.kind === 'plan' ? { feedback: text } : { answers: { [asks[0].question]: text } }, phone)
    else if (menu || a.status === 'working' || queue.some(q => q.agent === a.name)) {
      await enqueue(a.name, phoneTag(phone, text))
      return menu ? { said: `Queued for ${a.name}. It's showing a menu, so answer that first${a.quick_replies.length ? `: ${options(a)}` : ' on its screen'}.`, menu } : { said: `Queued for ${a.name}, it's busy.` }
    } else await typed(a, text, phone)
  } catch (e) { F.reopen(id); throw e }
  return { said: `Sent to ${a.name}.` }
}
const options = (a: { quick_replies: { key: string; label: string }[] }) => a.quick_replies.map(q => `${q.key}, ${q.label}`).join('; ')

function usageText(u: Awaited<ReturnType<typeof usage>>) {
  return u.map(p => `${p.tool}: ${p.windows.length ? p.windows.map(w => `${w.label} ${w.pct}% used`).join(', ') : 'unknown'}`).join('\n')
}

const teamAgents = () => list().map(a => `- ${a.name} (${a.tool}, ${a.status.replace('_', ' ')})${a.task ? `: ${a.task.replace(/^\[[a-z]+\]\s*/, '')}` : ''}`).join('\n')

function jarvisContext() {
  const hers = helpers.open()
  const agents = list().map(a => `- ${a.name} (${a.tool}, ${helpers.of(a, hers) ? 'your helper, ' : ''}${a.status === 'waiting' ? `turn done, waiting on its own background job (${a.working_line || 'unknown'}), not on you` : a.status.replace('_', ' ')})${a.message ? `: asking "${a.message}"` : a.task ? `: ${a.task.replace(/^\[[a-z]+\]\s*/, '')}` : ''}${a.quick_replies.length ? ` options: ${a.quick_replies.map(q => `${q.key}=${q.label}`).join(', ')}` : ''}${a.controllable ? '' : ' (read-only)'}`)
  const lists = ideas.lists().map(l => `${l.name} (${l.open} open)`).join(', ')
  const roles = team.roles().map(r => {
    const qs = (team.page(r.name)?.items ?? []).filter(i => i.kind === 'question' && i.status === 'open')
    return `- ${r.name} (${r.title}${r.running ? ', running now' : ''}): ${r.tasks} tasks, ${r.cards} desk cards for the developer${qs.map(q => `\n  question ${q.id}: ${q.text}`).join('')}`
  })
  // Opti sits above the projects: it sees every agent, and is told which project the lists and team below belong to
  const all = projects.all().map(p => `${p.name} (${p.folder})${p.id === config.current_project ? ', the one open now' : ''}`).join('; ')
  return `Projects: ${all || 'none'}\nAgents:\n${agents.join('\n') || '- none running'}\nIdea lists: ${lists}\nTeam (scheduled roles):\n${roles.join('\n') || '- none'}\nTime: ${new Date().toLocaleString()}`
}

/** What an agent is asking, off its screen, when this answers it: '' when it answers nothing, null when that can't be read or the option is no longer there. */
async function asking(a: JarvisAction): Promise<string | null> {
  const x = list().find(x => x.name === a.agent && x.controllable)
  if (a.type === 'key' && x?.quick_replies.find(q => q.key === a.key)?.label !== (a.text || null)) return null
  if (!x || (a.type !== 'key' && !(a.type === 'reply' && (x.status === 'needs_you' || L.approvalWord(a.text) === 'yes')))) return ''
  const screen = tail(await capture(x.name).catch(() => ''), 25)
  return screen ? `${x.message}\n${screen}` : null
}
const tapOnly = async (a: JarvisAction) => L.needsTap(a, await asking(a))

/** Carry out one action. Anything Claude wants to do to an agent only gets here after you approve it. `goTo` puts a Fleet screen in front of whoever asked. */
async function doAction(a: JarvisAction, turn = Date.now(), thread?: number, goTo?: (path: string) => Promise<void>, signal?: AbortSignal): Promise<string> {
  const target = a.agent ? list().find(x => x.name === a.agent && x.controllable) : undefined
  if ((a.type === 'reply' || a.type === 'key' || a.type === 'pause' || a.type === 'kill') && !target) throw new Error(`no agent named ${a.agent}`)
  if (a.type === 'reply' && a.draft) return (await sendDraft(a.draft, a.text, false)).said
  if (a.type === 'reply') await sendText(target!.name, a.text)
  if (a.type === 'key') await sendKey(target!.name, a.key)
  if (a.type === 'pause') {
    const h = helpers.of(target)
    await fleet(['pause', target!.name, ...(a.text ? ['--until', a.text] : [])])
    if (h) helpers.update(h.id, { state: 'closed' }) // only the owner gets here with one: it comes back as an ordinary agent, theirs
  }
  if (a.type === 'kill') {
    const h = helpers.of(target)
    await (h ? closeHelper(h) : fleet(['kill', target!.name]))
    return `stopped ${target!.name}`
  }
  if (a.type === 'run') { // you approved it: a helper does exactly that, where you can watch it, and Opti reports back
    const { name } = await startAgent({ name: 'opti-task', prompt: `${OWNER} tapped Approve in Fleet on exactly this action: "${a.text}"\n\nDo that and nothing beyond it, then say in a sentence or two what happened.` }, { thread: L.threadFor(thread).id, task: a.text })
    return `on it (${name})`
  }
  if (a.type === 'start') {
    if (!a.with_will && a.tool && a.tool !== 'claude') throw new Error(`a helper runs on claude, the only one that holds to its limits; ${a.tool} needs with_will`)
    const { name } = a.with_will ? await startAgent({ tool: a.tool || undefined, model: a.model, effort: a.effort, prompt: a.text, name: a.name })
      : await startAgent({ model: a.model, effort: a.effort, prompt: a.text, name: a.name || 'opti-task' }, { thread: L.threadFor(thread).id, task: a.text, about: HELPER_ABOUT, deny: NEEDS_OK })
    return `started ${name}`
  }
  if (a.type === 'idea') ideas.logChange(turn, ideas.addIdea(a.text, a.list || 'Brain Dump'), null)
  if (a.type === 'idea_edit') {
    const e = a.edit
    const cur = e && ideas.idea(e.id)
    if (!e || !cur) throw new Error(`no idea #${e?.id}`)
    ideas.logChange(turn, e.id, cur)
    if (e.done === 'delete') { ideas.deleteIdea(e.id); return `deleted “${cur.text.slice(0, 60)}”` }
    ideas.updateIdea(e.id, {
      text: e.text.trim() || undefined, notes: e.notes || undefined, list: e.list.trim() || undefined,
      done: e.done ? e.done === 'done' : undefined, priority: e.priority ? ['none', 'low', 'medium', 'high'].indexOf(e.priority) : undefined,
    })
    return `${e.done === 'done' ? 'checked off' : 'updated'} “${(e.text.trim() || cur.text).slice(0, 60)}”${e.list.trim() && e.list.trim() !== cur.list ? ` → ${e.list.trim()}` : ''}`
  }
  if (a.type === 'remember') { const sec = L.SECTIONS.find(s => s.toLowerCase() === (a.list ?? '').trim().toLowerCase()) ?? 'Notes'; L.remember(a.text, sec); return `remembered (${sec})` }
  if (a.type === 'forget') { const { n, dropped } = L.forget(a.text); return n ? `forgot ${n} line${n === 1 ? '' : 's'}: ${dropped.map(l => l.replace(/^- /, '')).join(' | ')}` : 'nothing matched' }
  if (a.type === 'routine') {
    if (!a.text.trim()) return R.remove(a.name) ? `removed “${a.name.trim().toLowerCase()}”` : `no routine called “${a.name}”`
    const n = a.name.trim().toLowerCase()
    if (L.isGoodbye(n) || L.approvalWord(n) || L.wantsRanking(n) || L.instantScreen(n, list()) || L.instantMac(n) || L.instant(n, list())) throw new Error(`“${n}” is already a command`)
    const r = R.save(a.name, a.text, a.at === 'never' ? '' : a.at || undefined)
    return `saved “${r.name}”${r.at ? `, every day at ${r.at}` : ''}`
  }
  if (a.type === 'role') {
    const r = a.role && team.role(a.role.name)
    if (!r) throw new Error(`no role named ${a.role?.name}`)
    if (a.role!.do === 'run') {
      if (team.roles().find(x => x.name === r.name)?.running) return `${r.title} is already running`
      team.runRole(r.name, teamAgents).catch(e => console.error(`role ${r.name}:`, e))
      return `running ${r.title}`
    }
    if (a.role!.do === 'tell') { team.message(r.name, a.role!.text.trim().slice(0, 5000)); return `told ${r.title}` }
    const q = team.page(r.name)!.items.find(i => i.id === a.role!.question && i.kind === 'question' && i.status === 'open')
    if (!q) throw new Error(`${r.title} has no open question ${a.role!.question}`)
    team.updateItem(q.id, { answer: a.role!.text.slice(0, 5000) })
    return `answered ${r.title}: “${q.text.slice(0, 60)}”`
  }
  if (a.type === 'screen') {
    const path = L.screenPath(a, list())
    if (!goTo) throw new Error("There's no screen here to show it on")
    await goTo(path)
    return `opened ${a.screen === 'agent' ? decodeURIComponent(path.slice('agent/'.length)) : a.screen}`
  }
  if (a.type === 'mac' && a.mac?.command === 'music_play' && a.mac.value?.trim() && !L.SPOTIFY_URI.test(a.mac.value.trim())) return playNamed(a.mac.value.trim(), signal)
  if (a.type === 'mac' && a.mac) return (await fleet(['mac', ...L.macArgv(a.mac)])).trim()
  return `${a.type}${a.agent ? ` ${a.agent}` : ''}${a.key ? ` ${a.key}` : ''}`
}

/** "Put on Housewives by Tate McRae": found on Spotify, then started. Not found is an error, so nobody says it is playing. */
async function playNamed(what: string, signal?: AbortSignal) {
  const song = await optiDeps.song(what, signal).catch(e => { if (!signal?.aborted) console.error('song:', (e as Error).message); return null })
  if (signal?.aborted) throw new Error('cut off') // talked over: whatever they said instead wins
  if (!song || !L.SPOTIFY_URI.test(song.uri)) {
    await fleet(['mac', 'music', 'search', what])
    throw new Error(`couldn't find “${what}” to play it, so Spotify's search for it is open instead`)
  }
  await fleet(['mac', 'music', 'play', song.uri])
  return `playing ${song.name}${song.by ? ` by ${song.by}` : ''}`
}

async function settle(p: L.Proposal, approve: boolean, turn = Date.now()) {
  if (!approve) { L.settleProposal(p.id, 'declined'); return `declined: ${p.summary}` }
  try {
    const result = await doAction(JSON.parse(p.action), turn, p.thread_id)
    L.settleProposal(p.id, 'approved', result)
    return result
  } catch (e) {
    L.settleProposal(p.id, 'approved', `failed: ${(e as Error).message}`)
    return `couldn't: ${(e as Error).message}`
  }
}

// voice: the turn came from a voice conversation (only those pause music); interrupts: their words cut in on her last reply; followup: heard after her reply without "Hey Opti", perhaps not for her; speak false: nothing will play it (Siri, `fleet ask`, muted)
type OptiOpts = { threadId?: number; device?: string; voice?: boolean; interrupts?: boolean; followup?: boolean; speak?: boolean }

const VOICE_MAX = 12_000 // characters in one spoken turn, about 15 minutes of talking
const TYPED_MAX = 100_000 // and in one typed or pasted, as for a message to an agent

/** What a test swaps out: the brain, what she says of a helper, and the voice engine. */
export const optiDeps: { brain: typeof brain; report: typeof helperReport; synth?: (text: string, v: Voice) => Promise<string>; tidy: typeof tidyDraft; needs: typeof agentNeeds; song: typeof findSong } = { brain, report: helperReport, tidy: tidyDraft, needs: agentNeeds, song: findSong }

/** Music a voice conversation paused comes back: when it ends, when the panel closes, or when it's gone quiet (resumeDue). */
function resumeMusic(threadId: number) {
  if (!L.thread(threadId)?.music_paused) return
  L.setMusicPaused(threadId, false)
  fleet(['mac', 'music', 'play']).catch(() => {})
}

// what the brain is told about where the turn came from
const DEVICE: Record<string, string> = {
  phone: `\n${OWNER} is on their phone, away from the Mac: keep it short, nothing about their Mac's screen or windows.`,
  routine: '\nNobody is listening: this is a scheduled routine and the reply is pushed as a message they read later. Cards are not kept, so put everything in words.',
}

const VOICE_THREAD = `\nThis spoken conversation is separate from the ones ${OWNER} types to you: when they refer to something from there, find it with fleet ["read","/api/opti/threads"] and then ["read","/api/opti/threads/ID"].`

// the saved reply is whole when they talked over the end of it, so only the client knows it wasn't all heard
const CUT_IN = `\n${OWNER} cut in before hearing all of your last reply: what they say now continues or redirects what they were saying, so answer it together with their message before it.`
// the same for a follow-up, which she still has to judge
const CUT_IN_MAYBE = `\nThe words were heard over your last reply, before ${OWNER} had heard all of it. If they are for you, they continue or redirect what ${OWNER} was saying, so answer them together with the message before.`

// Opti's one voice: Emma (Kokoro, British) made on the Mac; the Mac's own default voice until `fleet tts install` has run
const voiceNow = (): Voice => kokoroInstalled() ? { engine: 'kokoro', voice: 'bf_emma', speed: 1.3 } : { engine: 'mac', voice: '', speed: 1 }

/** Turns being answered right now, by conversation, with what she is doing: a device that comes back to one shows it. */
export const working = new Map<number, { label: string }>()

/** One turn. While it runs its conversation says so, and it always ends with something saved: her reply, or what went wrong. */
export async function runOpti(said: string, opts: OptiOpts, emit: O.Emit, signal: AbortSignal) {
  const t = L.threadFor(opts.threadId), mine = { label: 'thinking' }
  working.set(t.id, mine)
  try {
    await takeTurn(t, said, opts, e => { if (e.type === 'working') mine.label = e.label; emit(e) }, signal)
  } catch (e) {
    if (!signal.aborted) L.addMessage(t, 'bot', `That didn't work: ${(e as Error).message}`, { cut: true })
    throw e
  } finally {
    if (working.get(t.id) === mine) working.delete(t.id) // a newer turn there owns it now
  }
}

const readAloud = () => macSettings().mac_read
const draftCard = (d: F.Draft, gone = false): O.Card => ({ kind: 'status', id: `draft-${d.id}`, title: `Draft for ${d.agent}`, step: gone ? 'sent or dropped' : 'not sent', text: d.text || d.raw.join(' '), ...(gone ? { gone } : {}) })

const flowAgents = () => projects.shown(decoratedAgents()).filter(a => !a.helper)
type Waiting = Pick<Agent, 'name' | 'tool' | 'session_id' | 'status' | 'message' | 'ask' | 'quick_replies'>
/** Everything a waiting agent has in front of you: its last message, then the question, plan or prompt it is stopped on. */
async function agentWords(a: Waiting): Promise<string> {
  const chat = a.session_id ? (await transcript(a.tool === 'unknown' ? 'claude' : a.tool, a.session_id).catch(() => null))?.messages ?? [] : []
  const screen = () => capture(a.name).then(s => liveTail(s).join('\n')).catch(() => '')
  const last = chat.findLast(m => m.role === 'assistant')?.text ?? ''
  const asks = a.ask ? a.ask.plan || a.ask.questions.map(q => [q.question, ...q.options.map((o, i) => `${i + 1}. ${o.label}${o.description ? `: ${o.description}` : ''}`)].join('\n')).join('\n\n')
    : a.status === 'needs_you' ? await screen() || [a.message, ...a.quick_replies.map(q => `${q.key}. ${q.label}`)].join('\n') : ''
  return [last, asks].filter(Boolean).join('\n\n') || await screen() || a.message
}
const flowCard = (a: Waiting, text: string): O.Card => ({ kind: 'status', id: 'flow', title: a.name, step: a.status === 'needs_you' ? 'needs you' : a.status, text })

/** Move an open Flow, on the Mac's screen too. Null: nobody is left, and it is closed. */
async function flowTo(threadId: number, f: F.Flow, how: Parameters<typeof F.move>[2]) {
  const was = f.current, name = F.move(f, flowAgents(), how)
  if (name !== was) F.setDown(threadId, was)
  if (!name) F.endFlow(threadId)
  else if (f.device === 'mac') await fleet(['mac', 'show', `agent/${encodeURIComponent(name)}`]).catch(e => console.error('flow:', (e as Error).message))
  return name
}

const FLOW_GONE: O.Event = { type: 'card', card: { kind: 'status', id: 'flow', title: 'Flow', step: 'done', gone: true } }
const UNDO = /^(undo( that| it)?|take (that|it) back|put (that|it) back)[.!]*$/i

type Desk = { t: L.Thread; said: string; opts: OptiOpts; signal: AbortSignal; did: string[]; out: O.Emit; begin: () => void; saidSoFar: () => string; judge: (waiting: string) => Promise<boolean>; show: (p: O.Proposal) => void; act: (a: JarvisAction) => Promise<boolean> }
/** The voice side of messaging agents: what they say becomes a draft, only a send word sends it, and Flow brings up the agents waiting one by one. */
function voiceDesk({ t, said, opts, signal, did, out, begin, saidSoFar, judge, show, act }: Desk) {
  const say = (text: string) => { if (text) out({ type: 'text', text: `${/\S$/.test(saidSoFar()) ? '\n' : ''}${text} ` }) } // on a line of its own after her reply
  const mac = opts.device === 'mac', made: number[] = []

  /** In front of them now, tidied if being cut off left it untidied. */
  const present = async (d: F.Draft, hold: 0 | 2, clean?: Promise<string>): Promise<F.Draft | undefined> => {
    F.showing(d.id, t.id, hold)
    if (!d.text) {
      const text = await (clean ?? optiDeps.tidy(d.agent, d.raw, '', signal)).catch(e => { if (!signal.aborted) console.error('tidy:', (e as Error).message); return '' })
      if (signal.aborted) return
      F.setText(d.id, text || d.raw.join('\n')) // nobody could tidy it: their exact words
    }
    const now = F.draft(d.id)
    if (now) out({ type: 'card', card: draftCard(now) })
    return now
  }
  const line = (d?: F.Draft, lead = 'Draft for') => d ? `${lead} ${d.agent}${lead === 'Draft for' ? ' is on screen' : ''}.${readAloud() ? `\n${d.text}\n` : ' '}Say send.` : ''
  /** A draft left behind earlier: shown and said once more. */
  const offer = async (d = F.leftBehind(t.id)[0]) => {
    const now = d && await present(d, 2)
    return now ? `There's still a draft for ${now.agent}.${readAloud() ? `\n${now.text}\n` : ' '}Say send, or scratch that.` : ''
  }
  /** Theirs for an agent: a new draft, or more of the one it has. `text` is there when her brain already tidied it. */
  const take = async (agent: string, given?: string[], text = '', clean?: Promise<string>) => {
    const had = F.pending(t.id).find(d => d.agent === agent), words = given ?? (had ? [said] : heardSoFar())
    if (had && made.includes(had.id)) { F.setText(had.id, `${had.text}\n${text || words.join('\n')}`); return present(F.draft(had.id)!, 0) } // the same words again, for another part of it
    const d = had ? F.addWords(had.id, words) : F.addDraft(t.id, agent, words, text)
    made.push(d.id)
    return present(d, 0, clean ?? (had && optiDeps.tidy(agent, d.raw, had.text, signal)))
  }

  const bringUp = async (name: string, lead: string) => {
    const a = flowAgents().find(x => x.name === name)
    if (!a) return say(`${lead}${name} isn't running any more. Say next.`)
    const ask = a.message.replace(/\s+/g, ' ').slice(0, 160)
    const short = a.status === 'needs_you' ? `needs you${ask ? `: ${ask.replace(/[.?!:\s]+$/, '')}` : ''}` : a.status === 'crashed' ? 'crashed' : 'is done'
    say(`${lead}${readAloud() ? name : `${name} ${short}`}.`)
    const text = mac && !readAloud() ? '' : await agentWords(a)
    if (!mac) out({ type: 'card', card: flowCard(a, text) }) // leaving Opti's screen would end a voice conversation there
    if (readAloud()) await summary(a, text, short)
    const d = F.pending(t.id).find(d => d.agent === name), now = d && await present(d, 0)
    if (now) say(`Your draft for it is still here. Say send.`)
  }
  const summary = async (a: Waiting, text: string, short: string) => {
    out({ type: 'working', tool: 'flow', label: `reading ${a.name}` })
    const s = await optiDeps.needs(a.name, text, signal).catch(e => { if (!signal.aborted) console.error('flow:', (e as Error).message); return '' })
    if (!signal.aborted) say(s || `It ${short}.`)
  }
  const go = async (f: F.Flow, how: 'next' | 'skip' | 'back' | 'answered', lead = '') => {
    const was = f.current, name = await flowTo(t.id, f, how)
    if (!name) return over(`${lead}That's everyone.`)
    if (name === was) return say(how === 'back' ? 'This is the first one.' : how === 'next' ? `${name} is the only one left.` : `${lead}${name} is still waiting.`)
    await bringUp(name, lead)
  }
  const over = async (lead: string) => {
    F.endFlow(t.id)
    out(FLOW_GONE)
    F.setDown(t.id)
    say(`${lead} Flow is done.`); say(await offer())
  }
  const startFlow = async () => {
    const f = F.openFlow(t.id, opts.device ?? '', flowAgents())
    if (!f) {
      if (mac) await fleet(['mac', 'show', 'flow']).catch(e => console.error('flow:', (e as Error).message))
      return say('Nobody is waiting on you.')
    }
    did.push('opened flow')
    if (mac) await fleet(['mac', 'show', `agent/${encodeURIComponent(f.current)}`]).catch(e => console.error('flow:', (e as Error).message))
    const n = F.left(f, flowAgents()).length
    await bringUp(f.current, n > 1 ? `${n} waiting. ` : '')
  }

  /** Send it, unless what it answers needs a tap. */
  const send = async (d: F.Draft, exact: boolean, f?: F.Flow) => {
    if (!exact && !d.text) return say(line(await present(d, 0))) // they never saw it tidied
    const text = exact ? d.raw.join(' ') : d.text
    const a: JarvisAction = { type: 'reply', agent: d.agent, text, key: '', tool: '', model: '', effort: '', list: '', name: '', draft: d.id }
    const x = list().find(x => x.name === d.agent), asked = await asking(a)
    // with a menu up it is only queued, and a plan it only sends back: neither approves anything
    if (asked !== '' && L.needsTap(a, asked) && x?.ask?.kind !== 'plan' && (!x?.quick_replies.length || x.ask || L.approvalWord(text) === 'yes')) {
      const was = L.pendingProposals(t.id).find(p => p.action === JSON.stringify(a))
      show(was ? { id: was.id, summary: was.summary, state: 'pending' } : L.propose(t.id, a))
      out({ type: 'card', card: draftCard(d, true) }) // the one to tap has the whole message; the draft is kept until it is tapped
      return say(`${d.agent} is asking about something big, so that one needs your tap.`)
    }
    let r: Awaited<ReturnType<typeof sendDraft>>
    try { r = await sendDraft(d.id, text, opts.device === 'phone') } catch (e) { return say(`${(e as Error).message}.`) }
    out({ type: 'card', card: draftCard({ ...d, text }, true) })
    did.push(`${r.said.startsWith('Sent') ? 'sent to' : 'queued for'} ${d.agent}: “${text}”`)
    await poll()
    if (f) return r.menu ? say(r.said) : go(f, 'answered', `${r.said} `)
    say(r.said)
    const more = F.pending(t.id).find(d => d.hold === 0 && F.fresh(d))
    say(more ? line(await present(more, 0)) : await offer())
  }

  /** Words heard in a voice turn: true when they were for a draft or for Flow, false when they are anything else, null when they were not for her. */
  const hear = async (cards: boolean): Promise<boolean | null> => {
    const s = said.trim()
    if (UNDO.test(s)) return false
    if (!opts.followup && !R.match(s) && L.instantScreen(s, list())?.actions[0]?.screen === 'flow') { await startFlow(); return true }
    const f = F.flow(t.id), step = f && F.flowMove(s)
    if (f) f.at = Date.now()
    if (!step && L.musicWords(s)) return false // the Mac's, not words for the agent
    // moves send nothing and can be undone by the next one, so they don't wait to be judged
    if (f && step) {
      begin()
      const a = flowAgents().find(a => a.name === f.current)
      if (step === 'done') await over('')
      else if (step === 'left') { const q = F.left(f, flowAgents()).map(a => a.name); say(q.length ? `${q.length} waiting: ${q.join(', ')}.` : 'Nobody else is waiting.') }
      else if (step === 'read' || step === 'all') {
        if (!a) say(`${f.current} isn't running any more. Say next.`)
        else if (step === 'all') say(await agentWords(a))
        else await summary(a, await agentWords(a), a.status === 'needs_you' ? 'needs you' : 'is done')
      } else await go(f, step)
      return true
    }
    const word = F.draftWord(s), yes = L.approvalWord(s), drafts = F.pending(t.id)
    const writing = drafts.find(d => f ? d.agent === f.current : d.hold === 0 && F.fresh(d)) // more words are for this one
    const target = writing ?? (f ? undefined : drafts.at(-1))
    if (!f && !(writing || (word && target))) return false
    if (L.isGoodbye(s) || (cards && yes && !(word && target))) return false
    const here = f && list().find(a => a.name === f.current && a.controllable)
    const choice = here && !(word && target) ? F.pick(s, here.quick_replies) : undefined
    const plan = here?.ask?.kind === 'plan', menu = !!here?.quick_replies.length
    const agent = f?.current ?? writing?.agent ?? ''
    const content = !word && !choice && !(yes && (writing || plan || menu))
    // started before she has judged them, so a follow-up isn't twice the wait
    const clean = content ? optiDeps.tidy(agent, [...(writing?.raw ?? []), s], writing?.text ?? '', signal) : undefined
    clean?.catch(() => {})
    if (opts.followup) {
      if (!await judge(`${OWNER} is ${f ? 'going through the agents waiting on them with you, and is' : ''} dictating a message to the agent ${agent || target!.agent}. More of that message, an answer for that agent, and "send" or "scratch that" are for you.${writing ? ` The message so far: ${writing.text || writing.raw.join(' ')}` : ''}`)) return null
      begin()
    }
    if (content) say(line(await take(agent, [s], '', clean)))
    else if (word && !target) say(word === 'scratch' ? 'Nothing to scratch.' : `Nothing to send to ${agent} yet.`)
    else if (word && cards && yes) say('Say send for the draft, or yes for the card.') // "go ahead" could be either
    else if (word && !F.fresh(target!)) say(await offer(target)) // from a while ago: seen again first
    else if (word === 'scratch') {
      F.settleDraft(target!.id, 'dropped')
      out({ type: 'card', card: draftCard(target!, true) })
      say(f ? 'Scratched. Say it again, or next.' : 'Scratched.')
    } else if (word) await send(target!, word === 'exact', f)
    else if (choice && f) {
      if (!await act({ type: 'key', agent, text: choice.label, key: choice.key, tool: '', model: '', effort: '', list: '', name: '' })) return true
      if (did.at(-1)!.startsWith("couldn't")) say(`${did.at(-1)}.`)
      else { await poll(); await go(f, 'answered', `Told ${agent}: ${choice.label}. `) }
    }
    else if (writing) say('Say send when you want it sent, or scratch that.')
    else say(plan ? 'Approving a plan takes your tap, on its screen. To change it, tell me what.' : `Which one? ${options(here!)}.`)
    return true
  }

  /** Their words as heard, with what they were saying before when this carries on a turn that was cut. */
  const heardSoFar = () => {
    const rows = L.messages(t.id), all = [said]
    for (let i = rows.length - 2; opts.interrupts && i > 0 && rows[i].who === 'bot' && JSON.parse(rows[i].meta || '{}').cut && rows[i - 1].who === 'you'; i -= 2) all.unshift(rows[i - 1].text)
    return all
  }
  return {
    hear, take, line, startFlow, wantsFlow: false,
    /** What she adds after her own reply: the drafts it made, Flow if it was asked for, else a draft left behind. */
    after: async function () {
      const now = made.map(id => F.draft(id)).filter(d => !!d)
      if (now.length) say(now.length === 1 ? line(now[0]) : `Drafts for ${now.map(d => d.agent).join(' and ')} are on screen. ${line(now[0], 'First,')}`)
      if (this.wantsFlow) await startFlow()
      else if (!now.length && !F.flow(t.id)) say(await offer())
    },
  }
}

/** Instant paths first, then Opti on Claude, then the offline brain. Everything the listener needs arrives as events. */
async function takeTurn(t: L.Thread, said: string, opts: OptiOpts, emit: O.Emit, signal: AbortSignal) {
  const first = L.messages(t.id).length === 0
  // a follow-up starts once it is known to be for her: until then nothing is saved, sent or done
  let forHer = false
  const begin = () => { forHer = true; emit({ type: 'start', thread_id: t.id, message_id: L.addMessage(t, 'you', said) }) }
  const ignore = () => emit({ type: 'done', text: '', usd: 0, end: false, did: [], brain: 'claude', ignored: true })
  if (!opts.followup) begin()
  const turn = Date.now() // ties this turn's idea changes together for Undo
  const did: string[] = []
  const proposals: O.Proposal[] = [] // cards this turn made, saved with the reply so they come back after a reload
  let acted = false // a tool ran something or made a card: past that, a failure never reruns the turn on the other brain
  const speaker = new Speaker(emit, signal, opts.speak === false ? { engine: 'device', voice: '', speed: 1 } : voiceNow(), optiDeps.synth)
  // the Mac opens it here; a phone or browser goes there itself when the turn is done. Siri, `fleet ask` and routines have no screen
  let screen = ''
  const goTo = opts.device === 'mac' ? async (path: string) => { await fleet(['mac', 'show', path]) }
    : opts.device === 'phone' || opts.device === 'web' ? async (path: string) => {
      if (opts.device === 'web' && ['reports', 'testers'].includes(path)) throw new Error('That screen is only in the Fleet app')
      screen = path
    } : undefined
  let partial = ''
  const heard = () => opts.voice ? partial.trimEnd() : partial // without the newline that marks a tool's start
  const out: O.Emit = e => { if (!forHer) return; if (e.type === 'text') { partial += e.text; speaker.push(e.text) } emit(e) }

  const meta = (brain: 'claude' | 'offline' | 'instant', extra: { cut?: boolean } = {}) => {
    const undo = ideas.changedIn(turn) ? turn : undefined
    return { did, brain, ...(undo ? { undo } : {}), ...(proposals.length ? { proposals } : {}), ...extra }
  }
  const saveCut = (text: string, brain: 'claude' | 'offline' | 'instant') => L.addMessage(t, 'bot', text, meta(brain, { cut: true }))
  const finish = async (text: string, brain: 'claude' | 'offline' | 'instant', extra: { usd?: number; end?: boolean } = {}) => {
    if (desk && !extra.end && !heardByDesk) { // her own reply is out: then the drafts it made, or one still waiting from before
      const was = partial.length
      await desk.after()
      if (signal.aborted) return void saveCut(heard(), brain)
      text = `${text}\n${partial.slice(was).trim()}`.trim()
    }
    await speaker.end()
    const m = meta(brain)
    L.addMessage(t, 'bot', text, m)
    if (brain === 'instant' && text) L.addTurns(t.id, [{ role: 'user', content: said }, { role: 'assistant', content: text }]) // "save this as X" after an instant answer needs to see it
    if (extra.end) resumeMusic(t.id) // re-read inside: a first turn pauses music after its row was loaded
    emit({ type: 'done', text, usd: extra.usd ?? 0, end: extra.end ?? false, did, undo: m.undo, brain, ...(screen ? { screen } : {}) })
  }
  const show = (p: O.Proposal) => { proposals.push(p); emit({ type: 'ask', proposal: p }) }
  const say = (text: string, extra: { end?: boolean } = {}) => { if (!forHer) begin(); out({ type: 'text', text }); return finish(text, 'instant', extra) }

  /** Whether words heard without "Hey Opti" were for her, and nothing but that: no tools, no words. */
  const judge = async (waiting: string) => {
    let hers = false
    const no = async () => { throw new Error('not now') }
    if (aiOrder()[0] === 'claude' && !aiStatus().claude) {
      await optiDeps.brain({ said, thread: t, context: `${jarvisContext()}\n${waiting}${opts.interrupts ? CUT_IN_MAYBE : ''}`, memory: '', hooks: { fleet: no, act: no, project: no, work: no, docs: no }, emit: () => {}, signal, voice: true, followup: true, addressed: () => { hers = true; return false } })
        .catch(e => { if (!signal.aborted) console.error('opti:', (e as Error).message) })
    }
    return hers && !signal.aborted
  }
  /** What they said outright ("tell checkout yes"), unless it says yes to something only a tap may do: then a card, and false. */
  const act = async (a: JarvisAction) => {
    const asked = await asking(a)
    if (asked !== '' && L.needsTap(a, asked)) {
      const p = L.propose(t.id, a)
      show(p)
      out({ type: 'text', text: `That one needs your tap: ${p.summary}.` })
      return false
    }
    did.push(await doAction(a, turn).catch(e => `couldn't ${a.type}: ${(e as Error).message}`))
    return true
  }
  const desk = opts.voice ? voiceDesk({ t, said, opts, signal, did, out, begin, saidSoFar: () => partial, judge, show, act }) : undefined
  let heardByDesk = false // it said all there is to say

  if (said.length > (opts.voice ? VOICE_MAX : TYPED_MAX)) return forHer ? say(`That was too long for me, ${opts.voice ? 'say' : 'send'} it in two parts.`) : ignore()

  // "yes" / "no" answers whatever is waiting for approval in this conversation
  // a helper's card can arrive while you are on something else, so a bare "yes" counts for it only if it came with her last message. In Flow too: there it may be for the agent that is up
  const shown = new Set((JSON.parse(L.messages(t.id).findLast(m => m.who === 'bot')?.meta || '{}').proposals ?? []).map((p: O.Proposal) => p.id))
  const pending = L.pendingProposals(t.id).filter(p => { const a = JSON.parse(p.action) as JarvisAction; return (!opts.followup && !(opts.voice && F.flow(t.id)) && (a.type !== 'run' || !a.name)) || shown.has(p.id) })

  // a draft being dictated, or Flow: these words are for the agent
  if (desk) {
    const took = await desk.hear(pending.length > 0)
    if (took !== false && signal.aborted) { if (forHer) saveCut(heard(), 'instant'); return }
    if (took === null) return ignore()
    if (took) { heardByDesk = true; return finish(partial.trim(), 'instant') }
  }

  // "next", "stop" or "open the door" in a follow-up may be for someone else, so she decides: only "undo" stays instant
  // and two requests in one sentence are hers too: a matcher would do one and drop the other
  const command = opts.followup || L.several(said, list()) ? '' : said
  if (L.isGoodbye(command)) {
    const bye = ['Later.', 'Go.', "I'm here if you need me."][Math.floor(Math.random() * 3)], drafts = opts.voice ? F.pending(t.id).map(d => d.agent) : []
    if (opts.voice) { F.setDown(t.id); if (F.endFlow(t.id)) out(FLOW_GONE) }
    return say(drafts.length ? `${bye} ${drafts.length === 1 ? 'The draft' : 'Drafts'} for ${drafts.join(' and ')} ${drafts.length === 1 ? 'is' : 'are'} still waiting.` : bye, { end: true })
  }

  if (UNDO.test(said.trim()) && (!opts.followup || /^undo/i.test(said.trim()))) {
    const n = ideas.undoTurn()
    return say(n ? `Undone${n === 1 ? '' : `, all ${n}`}.` : "Nothing of mine to undo.")
  }

  const word = pending.length ? L.approvalWord(said) : null
  if (word) {
    if (opts.followup) { // the same judgment as anything else heard then
      const hers = await judge(`Waiting on a card you showed with your last reply: ${pending.map(p => p.summary).join('; ')}. A yes or no may be the answer to it.`)
      if (signal.aborted) return
      if (!hers) return ignore()
      begin()
    }
    const big: L.Proposal[] = []
    const answered = new Set<string>() // one yes, one answer per agent: a second key would land on whatever it asks next
    let n = 0
    for (const p of pending) {
      if (L.proposal(p.id)?.state !== 'pending') continue // tapped meanwhile
      const a = JSON.parse(p.action) as JarvisAction, answers = a.type === 'key' || a.type === 'reply'
      if (word === 'yes' && ((answers && answered.has(a.agent)) || await tapOnly(a))) { big.push(p); continue }
      if (answers) answered.add(a.agent)
      did.push(await settle(p, word === 'yes', turn))
      n++
    }
    if (n) await poll()
    for (const p of big) show({ id: p.id, summary: p.summary, state: 'pending' }) // the card again, where the tap is needed
    const which = big.map(p => p.summary.replace(/\s+/g, ' ').slice(0, 100).replace(/[.\s]+$/, '')).join('; ')
    if (big.length) return say(n ? `Done. ${big.length === 1 ? 'This one needs' : 'These need'} your tap: ${which}.` : big.length === 1 ? 'That one needs your tap.' : `Those need your tap: ${which}.`)
    return say(word === 'yes' ? (n > 1 ? `Done, all ${n}.` : 'Done.') : 'Cancelled.')
  }

  // "what should I do next?" / "rank my notes": the ranker sets priorities on every open idea (claude -p, as before)
  if (L.wantsRanking(command)) {
    for (const i of ideas.ideas().filter(i => !i.done)) ideas.logChange(turn, i.id, i)
    const r = await ideas.rankAll(jarvisContext())
    did.push(`ranked: ${r.counts[0]} high, ${r.counts[1]} medium, ${r.counts[2]} low`)
    const top = r.next.slice(0, 3).map((i, n) => `${n + 1}, ${i.text.replace(/\s+/g, ' ').slice(0, 80)}`).join('; ')
    return say(`${r.summary}${top ? ` Next up: ${top}.` : ''}`)
  }

  // "open flow", "show me checkout": Fleet's own screens, before an app of that name. A routine called that still wins
  const shows = R.match(command) ? null : L.instantScreen(command, list())
  if (shows) {
    try { for (const a of shows.actions) did.push(await doAction(a, turn, t.id, goTo)) } catch (e) { return say((e as Error).message) }
    return say(shows.say)
  }

  // music, "what's playing", "what's on today", "open Spotify": straight to the Mac
  const mac = L.instantMac(command)
  if (mac) {
    try { return say((await fleet(['mac', ...mac.argv])).trim().replace(/\n/g, '. ').replace(/\s*\[[^\]]+\]/g, '')) }
    catch (e) { return say((e as Error).message) }
  }

  // things you said directly ("tell checkout yes") happen right away, unless they say yes to something only a tap may
  const quick = L.instant(command, list())
  if (quick) {
    for (const a of quick.actions) {
      // out loud, words for an agent wait for the send word; with its menu up they may be the answer, so those are checked first
      if (desk && a.type === 'reply' && !(list().find(x => x.name === a.agent)?.quick_replies.length && await tapOnly(a))) {
        await desk.take(a.agent, [a.text])
        if (signal.aborted) { saveCut(heard(), 'instant'); return }
        return finish('', 'instant') // the draft is all there is to say
      }
      if (!await act(a)) return finish(heard(), 'instant')
    }
    if (quick.actions.length) await poll()
    return say(quick.say)
  }

  // a routine: "morning brief" stands for a whole request. The brain hears the request; the transcript keeps the phrase
  const routine = R.match(said)
  const ask = routine ? R.expand(routine) : said

  // a voice conversation that starts while music plays: pause it, and put it back when the conversation ends
  if (first && opts.voice && !opts.followup) fleet(['mac', 'music', 'now']).then(async now => { if (/^playing/i.test(now)) { await fleet(['mac', 'music', 'pause']); L.setMusicPaused(t.id, true) } }).catch(() => {})

  const project = config.cwd && existsSync(config.cwd) ? config.cwd : homedir()
  const context = jarvisContext() + (DEVICE[opts.device ?? ''] ?? '') + (t.voice ? VOICE_THREAD : '') + (opts.voice && opts.interrupts ? (opts.followup ? CUT_IN_MAYBE : CUT_IN) : '')
    + (desk ? F.pending(t.id).map(d => `\nA draft to ${d.agent} is waiting for ${OWNER}'s send word: “${d.text || d.raw.join(' ')}”. More words for it: reply to ${d.agent} with just those.`).join('') : '')
  const hooks: O.Hooks = {
    fleet: async argv => {
      const printed = await fleet(argv)
      if (argv.join(' ') !== 'mac screen') return printed
      // the CLI saves the screenshot here (fleet's `mac screen`); the model gets the picture, not the path
      const data = readFile(join(FLEET_DIR, 'screens', 'latest.jpg')).toString('base64')
      return [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } }, { type: 'text', text: 'Your screen right now.' }]
    },
    act: async a => {
      if (a.type === 'key') a = { ...a, text: list().find(x => x.name === a.agent)?.quick_replies.find(q => q.key === a.key)?.label ?? '' } // the card says what it picks
      if (opts.device === 'routine' && (a.type === 'routine' || a.type === 'remember' || a.type === 'forget')) throw new Error('a scheduled run cannot change routines or memory')
      acted = true
      const menu = a.type === 'reply' && !!list().find(x => x.name === a.agent)?.quick_replies.length // text there picks an option: that's your answer to give
      const alone = opts.device === 'routine' && ((a.type === 'start' && a.with_will) || a.type === 'reply' || a.type === 'pause') // nobody is watching
      const hers = !!helpers.of(list().find(x => x.name === a.agent))
      if (hers && a.type === 'pause') throw new Error("a helper can't be paused: it would come back without its limits. Stop it instead")
      const asked = await asking(a), tap = L.needsTap(a, asked)
      // "do it anyway" while a card waits for a tap: handing the same thing to an agent is no way around it
      const around = tap && (a.type === 'reply' || (a.type === 'start' && !!a.with_will)) && (await Promise.all(L.pendingProposals(t.id).map(p => tapOnly(JSON.parse(p.action))))).some(Boolean)
      const x = list().find(x => x.name === a.agent)
      if (desk && a.type === 'reply' && !around && !(menu && (tap || F.pick(a.text, x!.quick_replies)))) {
        if (!x?.controllable) throw new Error(`no agent named ${a.agent}`)
        const d = await desk.take(a.agent, undefined, a.text)
        return { ran: false, draft: d?.text ?? '', waiting: `${OWNER}'s word "send"` }
      }
      if (desk && a.type === 'screen' && a.screen === 'flow') { desk.wantsFlow = true; return { ran: true, result: 'opening Flow after your reply; Fleet says who is waiting' } }
      if ((L.needsApproval(a) && !(hers && a.type === 'kill')) || menu || alone || (tap && asked !== '') || around) {
        const p = L.propose(t.id, a)
        show(p)
        return { ran: false, proposal_id: p.id, card: p.summary, waiting: tap ? 'your tap on the card' : 'your OK' }
      }
      const result = await doAction(a, turn, t.id, goTo, signal)
      did.push(result)
      await poll()
      return { ran: true, result }
    },
    project: q => projectAnswer(q, config.cwd && existsSync(config.cwd) ? config.cwd : AI_DIR),
    work: async task => {
      acted = true
      const r = await operate(task, project, signal)
      if (!r.needs_ok.trim()) return r.answer
      await hooks.act({ type: 'run', agent: '', text: r.needs_ok.trim(), key: '', tool: '', model: '', effort: '', list: '', name: '' })
      return `${r.answer}\n\nNot done yet, a card is waiting for ${OWNER}'s tap: ${r.needs_ok.trim()}`
    },
    docs: q => docs.lookup(...openDocs(), q),
  }

  // one at a time, in the order she asked: a slow song lookup must not let the next thing overtake it
  const actOne = hooks.act
  let last: Promise<unknown> = Promise.resolve()
  hooks.act = a => { const r = last.then(() => { if (signal.aborted) throw new Error('cut off'); return actOne(a) }); last = r.catch(() => {}); return r }

  // no tool runs on words that aren't known to be for her
  const gated = Object.fromEntries(Object.entries(hooks).map(([k, f]) => [k, async (...a: unknown[]) => { if (!forHer) throw new Error('not for you'); return (f as (...a: unknown[]) => unknown)(...a) }])) as O.Hooks

  if (aiOrder()[0] === 'claude' && !aiStatus().claude) {
    try {
      const r = await optiDeps.brain({ said: ask, thread: t, context, memory: L.memory(), hooks: opts.followup ? gated : hooks, emit: out, signal, voice: opts.voice, followup: opts.followup, addressed: begin })
      if (!forHer) return ignore()
      return finish(heard(), 'claude', { usd: r.usd })
    } catch (e) {
      if (signal.aborted) { if (forHer) saveCut(heard(), 'claude'); return }
      const why = (e as Error).message
      console.error('opti:', why)
      if (partial || acted) { await speaker.end(); emit({ type: 'error', message: why }); saveCut(`${partial} (${why})`.trim(), 'claude'); return }
    }
  }

  // shortcut: with Claude out nobody judges a follow-up, so it gets silence; teach jarvisBrain the mark if that bites
  if (!forHer) return ignore()

  // offline brain: whoever is next in Settings → AI order, when Claude is out or failed before saying or doing anything
  const history = L.messages(t.id).slice(-40).map(m => `${m.who}: ${m.text}`).join('\n\n')
  let answer
  try {
    answer = await jarvisBrain(ask, context, L.memory(), { cwd: project, resume: t.session_id ?? undefined, history })
  } catch (e) {
    if (!t.session_id) throw e
    answer = await jarvisBrain(ask, context, L.memory(), { cwd: project, history })
  }
  if (answer.session_id) L.setThreadSession(t.id, answer.session_id)
  if (signal.aborted) { saveCut(answer.value.say, 'offline'); return }
  const failed: string[] = [] // she wrote her reply before any of it ran, so what didn't work is added to it
  for (const a of answer.value.actions) await hooks.act(a).catch(e => { did.push(`couldn't ${a.type}: ${(e as Error).message}`); failed.push((e as Error).message) })
  if (answer.provider !== 'claude') did.push(`answered by ${answer.provider[0].toUpperCase()}${answer.provider.slice(1)}`)
  // out loud, a card nobody described can't be answered with a yes
  const reply = [answer.value.say, opts.voice && proposals.length && `Waiting for you: ${proposals.map(p => p.summary).join('; ')}`, failed.length && `That didn't all work: ${failed.join('; ')}.`].filter(Boolean).join(' ')
  out({ type: 'text', text: reply })
  return finish(reply, 'offline', { end: !!answer.value.end })
}

/** The whole turn as one JSON answer, for `fleet ask`, Siri and anything else that can't read a stream. */
export async function runCollected(said: string, opts: OptiOpts) {
  const events: O.Event[] = []
  await runOpti(said, { ...opts, speak: false }, e => events.push(e), new AbortController().signal) // nothing here plays audio
  const start = events.find(e => e.type === 'start') as Extract<O.Event, { type: 'start' }>
  const done = events.find(e => e.type === 'done') as Extract<O.Event, { type: 'done' }> | undefined
  const error = events.find(e => e.type === 'error') as Extract<O.Event, { type: 'error' }> | undefined
  const proposals = events.filter(e => e.type === 'ask').map(e => (e as Extract<O.Event, { type: 'ask' }>).proposal)
  return { thread_id: start.thread_id, say: done?.text ?? (error ? `That didn't work: ${error.message}` : ''), done: done?.did ?? [], mode: done?.brain ?? 'claude', proposals, undo: done?.undo, end: done?.end ?? false, error: error?.message }
}

/** Stop one of Opti's helpers: exactly the session on record, whatever has its name now. */
async function closeHelper(h: helpers.Helper) {
  await killSession(h.key)
  helpers.update(h.id, { state: 'closed' })
}

const stuckOn = (a: ReturnType<typeof decoratedAgents>[number]) =>
  a.limit_reset ? `ran out of usage. It ${a.message.split(' · ')[1]?.replace(/^trying/, 'is trying') || 'carries on when that resets'}.`
    : a.key_ask ? `needs a key from you, ${a.key_ask.name}. Tap it to paste it in.`
      : a.sudo_ask ? `needs your Mac password: ${a.sudo_ask.why}. Tap it to type it.`
        : a.tool_ask && !a.tool_ask.answered ? `has something for you to answer: ${a.tool_ask.why}. Tap it to open it.`
          : a.status === 'ready' ? "opened but hasn't started working. Tap it to look at its screen."
            : `is stuck and needs you: ${a.message || "it's asking something on its screen"} Tap it to answer.`

/** Tell the owner how a helper is doing, in the conversation that started it, then close it if that was the end. */
async function reportHelper(h: helpers.Helper, a: ReturnType<typeof decoratedAgents>[number] | undefined, what: 'done' | 'failed' | 'gone' | 'stuck') {
  if (working.has(h.thread_id)) return // she is answering there: after that
  const name = a?.name ?? h.name, verb = { done: 'finished', failed: 'crashed', gone: 'was closed', stuck: 'needs you' }[what]
  let say = '', ask = ''
  if (what === 'stuck') say = `${name} ${stuckOn(a!)}`
  else if (what === 'gone') say = `${name} was closed before it reported back, so I don't know how it ended. Its conversation is in History.`
  else {
    const how = what === 'done' ? 'finished' : `crashed (${a!.exit})`
    const chat = h.session_id ? (await transcript(a!.tool === 'unknown' ? 'claude' : a!.tool, h.session_id).catch(() => null))?.messages ?? [] : []
    const last = chat.findLast(m => m.role === 'assistant')?.text ?? liveTail(await capture(name).catch(() => '')).join('\n')
    const left = helpers.needsOk(last)
    ask = left.ask
    say = await optiDeps.report(name, h.task, how, chat.slice(-15).map(m => `${m.role === 'user' ? 'Told' : 'Helper'}: ${m.text}`).join('\n\n') || last).catch(e => { console.error('helper report:', (e as Error).message); return '' })
      || `${name} ${how}. ${left.rest.slice(0, 600) || 'It left nothing to read out.'}`
    // it picked something up again, someone closed it, or she started answering meanwhile: this isn't the end after all
    const still = list().find(x => x.tmux === h.key)
    if (still?.status !== a!.status || still.status_since !== a!.status_since || !helpers.open().some(x => x.id === h.id) || working.has(h.thread_id)) return
  }
  const t = L.threadFor(h.thread_id)
  // its name on the card marks where it came from (takeTurn: a bare "yes" only answers one you were just shown)
  const card = ask ? L.propose(t.id, { type: 'run', agent: '', text: ask, key: '', tool: '', model: '', effort: '', list: '', name }) : null
  const report_id = L.addMessage(t, 'bot', say, { did: [`${name} ${verb}`], brain: 'claude', ...(card ? { proposals: [card] } : {}) })
  helpers.update(h.id, { thread_id: t.id, report_id, state: what === 'stuck' ? 'stuck' : what === 'gone' ? 'closed' : 'reported' })
  L.addTurns(t.id, [{ role: 'assistant', content: card ? `${say}\n(A card is waiting for ${OWNER}'s tap: ${ask})` : say }])
  pushAll({ title: `Opti: ${name} ${verb}`, body: say.slice(0, 600), url: `/#/opti/thread/${t.id}`, tag: `helper-${h.id}` }, what === 'stuck' ? { agent: name, since: a!.status_since } : {})
    .catch(e => console.error('helper push:', e))
  if (what === 'done' || what === 'failed') await closeHelper(h)
}

const tending = new Set<number>(), seenAt = new Map<number, number>()
/** Look after Opti's helpers. It works from the table, not from an alert, so a restart in between loses no report. */
export async function tendHelpers(now = Date.now()) {
  const rows = helpers.open()
  if (!rows.length || !looked()) return
  const agents = decoratedAgents()
  await Promise.all(rows.filter(h => !tending.has(h.id)).map(async h => {
    const a = agents.find(x => x.tmux === h.key)
    if (a || !seenAt.has(h.id)) seenAt.set(h.id, now)
    if (a && (a.name !== h.name || (a.session_id && a.session_id !== h.session_id))) helpers.update(h.id, { name: h.name = a.name, session_id: h.session_id = a.session_id || h.session_id })
    const what = helpers.due(h, a, now, seenAt.get(h.id)!)
    if (what === 'moving') helpers.update(h.id, { state: 'running' })
    if (!what || what === 'moving') return
    tending.add(h.id)
    try { await (what === 'close' ? closeHelper(h) : reportHelper(h, a, what)) } catch (e) { console.error(`helper ${h.name}:`, e) } finally { tending.delete(h.id) }
  }))
}

/** Opti turns still running, by conversation: a listener leaving doesn't stop one, the next turn there or a stop does.
 *  `over` settles once a turn has saved what it got to. */
export const liveTurns = new Map<number, { ac: AbortController; over: Promise<void> }>()

/** A scheduled routine: its own thread, nobody listening, the reply pushed to every device. */
export async function runRoutine(r: R.Routine) {
  const t = L.newThread()
  try {
    const out = await runCollected(r.name, { threadId: t.id, device: 'routine' })
    const body = out.say || out.done.join(', ') // actions with nothing said still ran
    if (out.error || !body) throw new Error(out.error || 'no reply') // runCollected folds a failed stream into `say`; here it is a failure
    await pushAll({ title: 'Opti', body: body.slice(0, 600), url: `/#/opti/thread/${t.id}`, tag: `routine-${r.name}` })
  } catch (e) {
    await pushAll({ title: `Opti's ${r.name} didn't run`, body: (e as Error).message.slice(0, 300), url: '/#/opti', tag: `routine-${r.name}` }).catch(() => {})
    throw e
  } finally {
    L.retireThread(t.id)
  }
}

// Paused agents with a resume time come back on their own (checked every 30 s while the dashboard runs).
async function resumeDue() {
  // music a voice conversation paused, 2 minutes after it went quiet (closing the tab mid-conversation never says goodbye)
  for (const { id } of db.prepare('SELECT id FROM jarvis_threads WHERE music_paused = 1 AND updated_at < ?').all(Math.floor(Date.now() / 1000) - 120) as { id: number }[]) resumeMusic(id)
  const due = db.prepare('SELECT id, name FROM paused WHERE resume_at IS NOT NULL AND resume_at <= ?').all(Math.floor(Date.now() / 1000)) as { id: number; name: string }[]
  for (const p of due) {
    try {
      await run(FLEET_BIN, ['unpause', String(p.id), '--detach'])
      notify({ name: p.name, status: 'resumed', message: 'Back from its scheduled pause', exit: '', last_line: '', task: '' } as any).catch(() => {})
    } catch (e) {
      console.error(`couldn't resume ${p.name}:`, (e as Error).message)
      db.prepare('UPDATE paused SET resume_at = NULL WHERE id = ?').run(p.id) // don't retry forever; it stays in Paused
    }
  }
  await resumeLimited()
  if (due.length) await poll()
}

// Agents that stopped on a usage limit get "continue" once it resets (AFTER_RESET.agents later); if the limit is
// still there, they try again every 30 min. Team runs and shares follow a few minutes after (roles.ts, shares.ts).
const nudged = new Map<string, number>()
async function resumeLimited() {
  for (const a of list()) {
    if (!a.limit_reset || !a.controllable || !IDLE.has(a.status)) continue
    if (Date.now() < a.limit_reset + AFTER_RESET.agents * 60_000 || Date.now() - (nudged.get(a.name) ?? 0) < 30 * 60_000) continue
    nudged.set(a.name, Date.now())
    try {
      await sendText(a.name, 'continue')
      notify({ ...a, status: 'resumed', message: 'Its usage limit reset, so it picked up where it stopped' } as any).catch(() => {})
    } catch (e) { console.error(`couldn't resume ${a.name} after its limit:`, (e as Error).message) }
  }
  shares.retryLimited()
}

// More → Testers: start config.tests_command now (Run now, or tests_at each night) in its own tmux session; output in ~/.fleet/tests.log
async function startTests(testers: string[] = [], fix = true) {
  if (!config.tests_command) throw new HttpError(400, 'Set tests_command in ~/.fleet/config.json to the script that starts your testers')
  if (tests.busy(config.tests_folder)) throw new HttpError(409, 'Testers are already running. Wait for them to finish.')
  const env = [...(testers.length ? ['-e', `TESTERS=${testers.join(',')}`] : []), ...(fix ? [] : ['-e', 'NO_FIX=1'])]
  await run('tmux', ['new-session', '-d', '-s', `tests-${Date.now() % 1e6}`, ...env, 'zsh', '-lc', '"$0" >> "$1" 2>&1', config.tests_command, join(FLEET_DIR, 'tests.log')])
  return { ok: true }
}
async function testPeople() {
  if (!config.tests_command) return []
  try {
    return (await run(config.tests_command, ['--people'], undefined, 10_000)).split('\n').map(l => l.trim()).filter(Boolean)
      .map(l => { const [name, note = ''] = l.split('|'); return { name: name.trim(), note: note.trim() } })
  } catch { return [] }
}

const int = (v: string) => Number.parseInt(v, 10)
const ideaOr404 = (id: string) => ideas.idea(int(id)) ?? (() => { throw new HttpError(404, 'no such idea') })()

// Typed from the phone: say so at the start of the message, so the agent knows you can't run things on the Mac or read
// long output (no tag means the Mac). Phone browsers say so in User-Agent; the native iPhone app sends x-fleet-device,
// since its User-Agent is the same as the Mac app's. Not added while the agent shows a menu: there text picks an option.
export const PHONE_TAG = '[from my phone]'
export const fromPhone = (req: IncomingMessage) =>
  req.headers['x-fleet-device'] === 'phone' || /iPhone|iPad|Android|Mobile/.test(req.headers['user-agent'] ?? '')
// A note's prompt already opens with [from my "List" list…]: fold the phone into that tag rather than stacking a second one.
const NOTE_TAG = '[from my "'
// A leading ! (run a shell command) or / (a slash command) is for the tool itself and only works as the very first character: never tag those.
export const tagged = (req: IncomingMessage, text: string) => phoneTag(fromPhone(req), text)
const phoneTag = (phone: boolean, text: string) => !phone || !text.trim() || /^[!/]/.test(text) ? text
  : text.startsWith(NOTE_TAG) ? `[from my phone · ${text.slice(NOTE_TAG.length - 1)}` : `${PHONE_TAG} ${text}`

/** A note you add inside a sub-project gets its first area, or it wouldn't show there. A shared link keeps to Shared. */
const subArea = (list: string, text = '') => (list === shares.LIST || (!list && shares.link(text)) ? undefined : projects.sub()?.areas[0])
const GONE = 'This one was already answered, or the agent replaced it.'
/** Lists, areas and sorting belong to one project: with all of them open there is no telling whose you mean. */
const oneProject = () => { if (projects.everything()) throw new HttpError(409, 'You’re looking at all projects. Open the one you mean first.') }
/** For a change to a whole list: inside a sub-project you'd be changing notes you can't see. */
const wholeProject = () => { oneProject(); const s = projects.sub(); if (s) throw new HttpError(409, `You're in ${s.name}, which shows part of this list. Open the whole project first.`) }
type Route = (req: IncomingMessage, params: string[]) => Promise<unknown>
const routes: [string, RegExp, Route][] = [
  ['GET', /^\/api\/projects$/, async () => ({ projects: projects.all(), current: config.current_project ?? null, subs: projects.subs(), sub: projects.sub()?.id ?? null, all: projects.everything() })],
  ['POST', /^\/api\/projects$/, async req => {
    const b = await body(req)
    try { return { id: projects.add(str(b.name, 60), str(b.folder, 1000)) } } catch (e) { throw new HttpError(400, (e as Error).message) }
  }],
  ['POST', /^\/api\/projects\/current$/, async req => {
    const b = await body(req)
    try { if (b.all === true) projects.useAll(); else if (typeof b.sub === 'number') projects.useSub(b.sub); else projects.use(int(b.id)) } catch (e) { throw new HttpError(400, (e as Error).message) }
    return { ok: true }
  }],
  ['POST', /^\/api\/subs$/, async req => {
    const b = await body(req)
    try { return { id: projects.addSub(int(b.project), str(b.name, 60), Array.isArray(b.areas) ? b.areas.map((a: unknown) => str(a, 40)) : [], str(b.folder, 1000)) } } catch (e) { throw new HttpError(400, (e as Error).message) }
  }],
  ['DELETE', /^\/api\/subs\/(\d+)$/, async (_req, [id]) => { projects.removeSub(int(id)); return { ok: true } }],
  ['DELETE', /^\/api\/projects\/(\d+)$/, async (_req, [id]) => {
    try { projects.remove(int(id)) } catch (e) { throw new HttpError(400, (e as Error).message) }
    return { ok: true }
  }],

  ['GET', /^\/api\/agents$/, async () => projects.shown(decoratedAgents())],

  ['POST', /^\/api\/agents$/, async req => { const b = await body(req); return startAgent({ ...b, prompt: b.prompt && tagged(req, String(b.prompt)) }) }],

  ['POST', /^\/api\/agents\/([^/]+)\/send$/, async (req, [name]) => {
    const a = agentOr404(name)
    const b = await body(req)
    if (typeof b.key === 'string') await sendKey(name, b.key).catch(e => { throw new HttpError(400, e.message) })
    else if (typeof b.text === 'string' && b.text.length <= 100_000) await typed(a, b.text, fromPhone(req))
    else throw new HttpError(400, 'send {text} or {key}')
    return { ok: true }
  }],

  ['POST', /^\/api\/agents\/([^/]+)\/queue$/, async (req, [name]) => {
    const a = agentOr404(name)
    const text = (await body(req)).text
    if (typeof text !== 'string' || !text.trim() || text.length > 100_000) throw new HttpError(400, 'queue {text}')
    await enqueue(a.name, tagged(req, text))
    return { ok: true }
  }],
  // messages whose agent has gone: kept so you can send them elsewhere or delete them
  ['GET', /^\/api\/queued\/left$/, async () => { const live = new Set(list().map(a => a.name)); return queue.filter(q => !live.has(q.agent)) }],
  ['DELETE', /^\/api\/queued\/(\d+)$/, async (_req, [id]) => { db.prepare('DELETE FROM queued WHERE id = ?').run(int(id)); loadQueue(); return { ok: true } }],
  ['POST', /^\/api\/queued\/(\d+)\/send$/, async (req, [id]) => {
    const q = queue.find(x => x.id === int(id)) ?? (() => { throw new HttpError(404, 'already sent') })()
    const to = str((await body(req)).to, 40) || q.agent // {to}: another agent, for one whose agent has gone
    agentOr404(to) // gone: 404, so the message stays
    await sendOne(q, to)
    return { ok: true }
  }],

  ['POST', /^\/api\/agents\/([^/]+)\/pause$/, async (req, [name]) => {
    agentOr404(name)
    const until = (await body(req)).until
    const h = helpers.of(list().find(a => a.name === name))
    await fleet(['pause', name, ...(typeof until === 'number' && until > Date.now() / 1000 ? ['--until', String(Math.floor(until))] : [])])
    if (h) helpers.update(h.id, { state: 'closed' }) // you took it over: it comes back as an ordinary agent
    await poll() // so the next list the page sees already reflects this
    return { ok: true }
  }],

  ['DELETE', /^\/api\/agents\/([^/]+)$/, async (_req, [name]) => {
    const outside = list().find(a => a.name === name && !a.controllable && a.pid)
    // outside Fleet there's no session to close, so stop the process itself (its conversation stays in History)
    if (outside) await fleet(['kill', String(outside.pid)])
    else { const h = helpers.of(agentOr404(name)); await (h ? closeHelper(h) : fleet(['kill', name])) }
    await poll() // so the next list the page sees already reflects this
    return { ok: true }
  }],

  ['POST', /^\/api\/agents\/([^/]+)\/rename$/, async (req, [name]) => {
    agentOr404(name)
    const to = str((await body(req)).to, 40)
    if (!NAME.test(to)) throw new HttpError(400, 'name: letters, digits, . _ - (up to 40)')
    await fleet(['rename', name, to])
    tools.rename(name, to)
    const map = placements()
    if (map.has(`name:${name}`)) { place(`name:${to}`, map.get(`name:${name}`)!); place(`name:${name}`, null) }
    const at = projects.agentPlaces().get(`name:${name}`)
    if (at) { projects.placeAgent(`name:${to}`, at); projects.placeAgent(`name:${name}`, null) }
    db.prepare('UPDATE ideas SET agent = ? WHERE agent = ?').run(to, name)
    F.renameDrafts(name, to)
    await poll()
    return { name: to }
  }],

  ['POST', /^\/api\/agents\/([^/]+)\/adopt$/, async (req, [name]) => {
    const a = list().find(a => a.name === name)
    if (!a?.pid || a.controllable) throw new HttpError(400, `${name} isn't an agent outside Fleet`)
    const b = await body(req)
    const out = await fleet(['adopt', String(a.pid), ...(str(b.name, 40) ? [str(b.name, 40)] : []), ...(b.force ? ['--force'] : [])])
    await poll()
    const moved = out.match(/into Fleet as (\S+)\./)?.[1]
    return { name: moved ?? name }
  }],

  ['PUT', /^\/api\/agents\/place$/, async req => {
    const b = await body(req)
    const keys = Array.isArray(b.keys) ? b.keys.map(String) : [], to = str(b.place, 40)
    const hers = decoratedAgents().filter(a => a.helper && keys.includes(a.key) && a.place !== to)
    try { projects.moveAgents(keys, to) } catch (e) { throw new HttpError(400, (e as Error).message) }
    for (const a of hers) helpers.update(helpers.of(a)!.id, { state: 'closed' }) // moving a helper into a project makes it yours
    return { ok: true }
  }],

  ['GET', /^\/api\/agents\/([^/]+)\/peek$/, async (_req, [name]) => {
    agentOr404(name)
    return { lines: liveTail(await capture(name).catch(() => '')) }
  }],

  ['GET', /^\/api\/agents\/([^/]+)\/changes$/, async (_req, [name]) => {
    const a = list().find(a => a.name === name)
    if (!a?.cwd) throw new HttpError(404, `no agent named ${name}`)
    return changes(a.cwd, Math.floor(Date.now() / 1000) - a.age_s)
  }],

  ['POST', /^\/api\/ideas\/(\d+)\/project$/, async (req, [id]) => {
    try { ideas.moveTo([int(id)], { project: int((await body(req)).id) }) } catch (e) { throw new HttpError(400, (e as Error).message) }
    return { ok: true }
  }],

  // ---------- areas ----------
  ['GET', /^\/api\/areas$/, async () => projects.areasHere()],
  ['POST', /^\/api\/areas$/, async req => {
    const b = await body(req)
    oneProject()
    try { return { id: projects.addArea(str(b.name, 40), str(b.color, 20) || undefined) } } catch (e) { throw new HttpError(400, (e as Error).message) }
  }],
  ['PATCH', /^\/api\/areas\/(\d+)$/, async (req, [id]) => {
    const b = await body(req)
    oneProject()
    try { projects.updateArea(int(id), { name: str(b.name, 40) || undefined, color: str(b.color, 20) || undefined }) } catch (e) { throw new HttpError(400, (e as Error).message) }
    return { ok: true }
  }],
  ['DELETE', /^\/api\/areas\/(\d+)$/, async (_req, [id]) => {
    oneProject()
    try { projects.removeArea(int(id)) } catch (e) { throw new HttpError(400, (e as Error).message) }
    return { ok: true }
  }],

  // ---------- folders ----------
  ['GET', /^\/api\/folders$/, async () => db.prepare('SELECT * FROM folders WHERE ? OR project_id IS ? ORDER BY position, id').all(projects.everything() ? 1 : 0, projects.here())],
  ['POST', /^\/api\/folders$/, async req => {
    const b = await body(req)
    const name = str(b.name, 60).trim()
    if (!name) throw new HttpError(400, 'folder name: 1-60 characters')
    const pos = (db.prepare('SELECT coalesce(max(position), 0) + 1 AS p FROM folders').get() as { p: number }).p
    const r = db.prepare('INSERT INTO folders (name, color, position) VALUES (?, ?, ?)').run(name, str(b.color, 20) || '#8e8e93', pos)
    return { id: Number(r.lastInsertRowid) }
  }],
  ['PATCH', /^\/api\/folders\/(\d+)$/, async (req, [id]) => {
    const b = await body(req)
    if (str(b.name, 60).trim()) db.prepare('UPDATE folders SET name = ? WHERE id = ?').run(str(b.name, 60).trim(), int(id))
    if (str(b.color, 20)) db.prepare('UPDATE folders SET color = ? WHERE id = ?').run(str(b.color, 20), int(id))
    if (typeof b.position === 'number') db.prepare('UPDATE folders SET position = ? WHERE id = ?').run(b.position, int(id))
    return { ok: true }
  }],
  ['DELETE', /^\/api\/folders\/(\d+)$/, async (_req, [id]) => {
    db.prepare('DELETE FROM placements WHERE folder_id = ?').run(int(id)) // its agents go back to All, nothing else changes
    db.prepare('DELETE FROM folders WHERE id = ?').run(int(id))
    return { ok: true }
  }],
  ['PUT', /^\/api\/placements$/, async req => {
    const b = await body(req)
    if (!/^(sid|name):[\w.-]{1,80}$/.test(String(b.key))) throw new HttpError(400, 'bad key')
    place(b.key, typeof b.folder_id === 'number' ? b.folder_id : null)
    const at = projects.folderPlace(b.folder_id) // an area's folder: the agent is now in that area's part
    if (at) projects.placeAgent(b.key, at)
    return { ok: true }
  }],

  // ---------- history + chat ----------
  ['GET', /^\/api\/history$/, async req => {
    const q = new URL(req.url ?? '', 'http://x').searchParams.get('q')?.toLowerCase().trim() ?? ''
    const map = placements()
    const running = new Map(list().filter(a => a.session_id).map(a => [a.session_id, a.name]))
    return (await conversations())
      .filter(c => !q || `${c.title} ${c.prompt} ${c.cwd}`.toLowerCase().includes(q))
      .map(c => ({ ...c, key: `sid:${c.id}`, folder_id: map.get(`sid:${c.id}`) ?? null, running: running.get(c.id) ?? null }))
  }],
  // ---------- updates for the agent tools ----------
  ['GET', /^\/api\/updates$/, async req => (new URL(req.url ?? '', 'http://x').searchParams.get('check') ? checkAll() : updates())],
  ['POST', /^\/api\/updates\/(\w+)$/, async (_req, [tool]) => {
    try { return await upgrade(tool) } catch (e: any) { throw new HttpError(500, String(e.stderr || e.message).trim().slice(-400)) }
  }],

  // ---------- files an agent mentions ----------
  ['GET', /^\/api\/files\/read$/, async req => {
    const sp = new URL(req.url ?? '', 'http://x').searchParams
    try { return readText(sp.get('cwd') ?? '', sp.get('path') ?? '') } catch (e) { throw e instanceof FileError ? new HttpError(e.status, e.message) : e }
  }],
  ['GET', /^\/api\/files\/search$/, async req => {
    const sp = new URL(req.url ?? '', 'http://x').searchParams
    try { return await findFiles(sp.get('cwd') ?? '', str(sp.get('q'), 200)) } catch (e) { throw e instanceof FileError ? new HttpError(e.status, e.message) : e }
  }],
  // ---------- Testers: runs a script of yours keeps in config.tests_folder ----------
  ['GET', /^\/api\/tests$/, async () => tests.listTests(config.tests_folder)],
  ['GET', /^\/api\/tests\/person$/, async (req) => tests.testPerson(config.tests_folder, new URL(req.url ?? '', 'http://x').searchParams.get('id') ?? '') ?? { id: '', memory: '' }],
  ['GET', /^\/api\/tests\/setup$/, async () => ({ command: !!config.tests_command, at: config.tests_at ?? '', people: await testPeople() })],
  ['PUT', /^\/api\/tests\/setup$/, async req => {
    const at = (await body(req)).at
    if (typeof at !== 'string' || (at && !/^([01]\d|2[0-3]):[0-5]\d$/.test(at))) throw new HttpError(400, 'at is "HH:MM", or empty for off')
    // switched on in the hours after its time: wait for tomorrow rather than start now
    saveConfig({ tests_at: at, ...(tests.nightDue(at, '') ? { tests_last_day: tests.dayOf(new Date()) } : {}) })
    return { ok: true }
  }],
  ['POST', /^\/api\/tests\/start$/, async req => {
    const b = await body(req)
    const testers = Array.isArray(b.testers) ? b.testers.filter((t: unknown) => typeof t === 'string' && /^[\w .'-]{1,40}$/.test(t)).slice(0, 20) : []
    return startTests(testers, b.fix !== false)
  }],
  ['GET', /^\/api\/tests\/run$/, async req => {
    const r = tests.testRun(config.tests_folder, new URL(req.url ?? '', 'http://x').searchParams.get('id') ?? '')
    if (!r) throw new HttpError(404, 'no such test run')
    return r
  }],
  // ---------- Docs: notes in the folders picked in Settings ----------
  ['GET', /^\/api\/docs$/, async () => docs.listDocs(...openDocs())],
  ['GET', /^\/api\/docs\/search$/, async req => docs.searchDocs(...openDocs(), str(new URL(req.url ?? '', 'http://x').searchParams.get('q'), 200))],
  ['GET', /^\/api\/docs\/note$/, async req => {
    try { return await docs.note(...openDocs(), new URL(req.url ?? '', 'http://x').searchParams.get('path') ?? '') }
    catch (e) { throw e instanceof FileError ? new HttpError(e.status, e.message) : e }
  }],
  ['GET', /^\/api\/docs\/graph$/, async () => docs.graph(...openDocs())],
  ['PUT', /^\/api\/docs\/file$/, async req => {
    const b = await body(req)
    if (typeof b.text !== 'string' || typeof b.mtime !== 'number') throw new HttpError(400, 'text and mtime are required')
    try { return docs.saveDoc(openDocs()[0], str(b.path, 1000), b.text, b.mtime) } catch (e) { throw e instanceof FileError ? new HttpError(e.status, e.message) : e }
  }],
  ['POST', /^\/api\/docs\/plan\/done$/, async req => {
    try { return await docs.finishPlan(openDocs()[0], str((await body(req)).path, 1000)) } catch (e) { throw e instanceof FileError ? new HttpError(e.status, e.message) : e }
  }],
  ['GET', /^\/api\/transcript$/, async req => {
    const sp = new URL(req.url ?? '', 'http://x').searchParams
    const t = await transcript(sp.get('tool') ?? '', sp.get('id') ?? '')
    if (!t) throw new HttpError(404, 'no transcript for that conversation')
    if (t.version === sp.get('v')) return { version: t.version, same: true }
    // Claude doesn't log its effort: the live agent's --effort, else your Claude Code default
    const a = sp.get('agent') ? list().find(x => x.name === sp.get('agent')) : undefined
    return t.status && !t.status.effort && sp.get('tool') === 'claude' ? { ...t, status: { ...t.status, effort: await claudeEffort(a?.pid ?? null) } } : t
  }],
  ['POST', /^\/api\/history\/resume$/, async req => {
    const b = await body(req)
    if (b.tool !== 'claude' && b.tool !== 'codex') throw new HttpError(400, 'only Claude and Codex conversations can be resumed from here')
    const slug = String(b.title || b.tool).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30)
    return startAgent({ tool: b.tool, resume: str(b.id, 80), cwd: str(b.cwd, 1000), name: slug || undefined })
  }],

  // ---------- usage + smart features ----------
  ['GET', /^\/api\/usage$/, async () => usage()],
  ['GET', /^\/api\/spend$/, async () => O.spendByDay()],
  ['GET', /^\/api\/alerts$/, async req => alertsSince(Number(new URL(req.url ?? '', 'http://x').searchParams.get('since')) || 0)],
  ['GET', /^\/api\/settings$/, async () => {
    const { key, port, anthropic_api_key, jarvis_warn_pct, jarvis_max_pct, voice_engine, voice, voice_speed, ...rest } = config
    return { ...rest, owner: config.owner ?? '', home_place: config.home_place ?? '', cwd: config.cwd ?? '', ai_order: aiOrder(), ai_out: aiStatus(), ai_model: config.ai_model ?? 'sonnet',
      // shortcut: unused since Opti moved to the subscription; app builds up to 331 can't read their settings without them. Drop once the phone is past it
      opti_credit_usd: 100, opti_stop_usd: 150, anthropic_api_key_set: false,
      ...macSettings(),
      docs_folders: config.docs_folders ?? [], docs_skip: config.docs_skip ?? [], docs_missing: (config.docs_folders ?? []).filter(f => !existsSync(f)) }
  }],
  ['PATCH', /^\/api\/settings$/, async req => {
    const b = await body(req)
    const patch: Record<string, unknown> = {}
    if (typeof b.cwd === 'string') {
      if (b.cwd && (!existsSync(b.cwd) || !statSync(b.cwd).isDirectory())) throw new HttpError(400, `no such folder: ${b.cwd}`)
      patch.cwd = b.cwd || undefined
    }
    if (typeof b.home_place === 'string') patch.home_place = str(b.home_place, 100).trim() || undefined
    if (typeof b.owner === 'string') patch.owner = str(b.owner, 60).trim() || undefined
    if (Array.isArray(b.ai_order) && b.ai_order.every((p: unknown) => PROVIDERS.includes(p as any)) && new Set(b.ai_order).size === b.ai_order.length) patch.ai_order = b.ai_order
    if (['sonnet', 'haiku', 'opus'].includes(b.ai_model)) patch.ai_model = b.ai_model
    const macMin = { mac_tap_ms: 100, mac_pause_ms: 500, mac_silence_ms: 1000, mac_think_ms: 0, mac_followup_ms: 2000 } // a 0 ms pause would end every turn at once
    for (const k of Object.keys(MAC_DEFAULTS) as (keyof typeof MAC_DEFAULTS)[]) if (Number.isInteger(b[k]) && b[k] >= macMin[k] && b[k] <= 60_000) patch[k] = b[k]
    for (const k of ['mac_wake', 'mac_read'] as const) if (typeof b[k] === 'boolean') patch[k] = b[k]
    const paths = (v: unknown) => Array.isArray(v) && v.length <= 50 ? v.filter(x => typeof x === 'string' && x.trim() && x.length <= 1000).map(x => x.trim().replace(/^~(?=\/|$)/, homedir())) : null
    const folders = paths(b.docs_folders)
    if (folders) {
      const bad = folders.find(f => !f.startsWith('/') || !existsSync(f) || !statSync(f).isDirectory())
      if (bad) throw new HttpError(400, `no such folder: ${bad}`)
      patch.docs_folders = folders
    }
    const skip = paths(b.docs_skip)
    if (skip) patch.docs_skip = skip
    saveConfig(patch)
    return { ok: true }
  }],
  ['POST', /^\/api\/mac\/check$/, async req => {
    const what = str((await body(req)).what, 20)
    const argv: Record<string, string[]> = { calendar: ['calendar', 'today'], reminders: ['reminders'], music: ['music', 'now'], apps: ['apps'], screen: ['screen'] }
    if (!argv[what]) throw new HttpError(400, 'check one of calendar, reminders, music, apps, screen')
    try {
      const out = await run(FLEET_BIN, ['mac', ...argv[what]])
      return { ok: true, detail: out.trim().split('\n')[0].slice(0, 120) }
    } catch (e: any) {
      return { ok: false, detail: (e.stderr || e.message || '').trim().split('\n').pop() }
    }
  }],
  ['POST', /^\/api\/ai\/improve$/, async req => {
    const b = await body(req)
    if (!str(b.text, 20_000).trim()) throw new HttpError(400, 'nothing to improve')
    const project = str(b.cwd, 1000) || config.cwd || ''
    return improvePrompt(b.text, project && existsSync(project) ? project : '')
  }],
  ['POST', /^\/api\/ai\/recommend$/, async req => {
    const b = await body(req)
    if (!str(b.task, 20_000).trim()) throw new HttpError(400, 'describe the task first')
    return recommend(b.task, usageText(await usage()), await models())
  }],
  ['GET', /^\/api\/models$/, () => models()],
  ['GET', /^\/api\/shells$/, () => shells()],
  ['POST', /^\/api\/interview$/, async req => {
    const b = await body(req)
    const topic = str(b.topic, 20_000).trim()
    if (!topic) throw new HttpError(400, 'what should the interview be about?')
    const slug = topic.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24)
    const note = typeof b.idea_id === 'number' ? ideas.idea(b.idea_id) : undefined
    const started = await startAgent({ tool: 'claude', name: `interview-${slug}`, prompt: tagged(req, interviewPrompt(topic)), cwd: str(b.cwd, 1000),
      place: note && projects.placer()(note), folder_id: note ? ideaFolder(b, note.area) : b.folder_id })
    if (typeof b.idea_id === 'number') ideas.updateIdea(b.idea_id, { agent: started.name })
    return started
  }],
  ['POST', /^\/api\/(?:opti|jarvis)$/, async req => {
    const b = await body(req)
    const said = str(b.text, Infinity).trim()
    if (!said) throw new HttpError(400, "didn't catch that")
    return runCollected(said, { threadId: typeof b.thread_id === 'number' ? b.thread_id : undefined })
  }],
  ['POST', /^\/api\/(?:opti|jarvis)\/end$/, async req => {
    const b = await body(req)
    if (typeof b.thread_id === 'number') { resumeMusic(b.thread_id); F.setDown(b.thread_id) }
    return { ok: true }
  }],
  // a move in the open Flow without a word, for a hand swipe
  ['POST', /^\/api\/opti\/flow$/, async req => {
    const b = await body(req)
    if (!['next', 'back', 'skip'].includes(b.move)) throw new HttpError(400, 'move: next, back or skip')
    const f = typeof b.thread_id === 'number' ? F.flow(b.thread_id) : undefined
    if (!f) throw new HttpError(409, 'Flow is not open in that conversation')
    const agent = await flowTo(b.thread_id, f, b.move)
    L.touchThread(b.thread_id)
    const a = flowAgents().find(x => x.name === agent)
    return { agent, left: agent ? F.left(f, flowAgents()).length : 0, card: a ? flowCard(a, await agentWords(a)) : null }
  }],
  ['GET', /^\/api\/(?:opti|jarvis)\/status$/, async () => ({ memory: L.memory(), working: working.size })],
  // polled by the screens with a conversation open: the helpers at work, and whether one has reported there since
  ['GET', /^\/api\/opti\/live$/, async () => {
    const hers = helpers.open()
    return { helpers: decoratedAgents().filter(a => a.helper).map(a => ({ ...a, ...(helpers.asking(a) ? { status: 'needs_you', message: a.message || `It ${stuckOn(a)}` } : {}), task: a.task.replace(/^\[[a-z]+\]\s*/, '') || helpers.of(a, hers)!.task.replace(/\s+/g, ' ').slice(0, 120) })), reports: helpers.reports() }
  }],
  ['GET', /^\/api\/(?:opti|jarvis)\/memory$/, async () => ({ text: L.readMemory() })],
  ['PUT', /^\/api\/(?:opti|jarvis)\/memory$/, async req => {
    const { text, base } = await body(req)
    if (typeof text !== 'string' || text.length > 20_000) throw new HttpError(400, 'memory: text up to 20000 characters')
    if (typeof base === 'string' && base !== L.readMemory()) throw new HttpError(409, 'Opti changed its memory while you edited. Copy your text, reload, and paste it in.')
    L.setMemory(text)
    return { ok: true }
  }],
  ['POST', /^\/api\/(?:opti|jarvis)\/remember$/, async req => {
    const b = await body(req)
    const text = str(b.text, 1000).trim()
    if (!text) throw new HttpError(400, 'remember: text')
    L.remember(text, str(b.section, 60))
    return { ok: true }
  }],
  ['POST', /^\/api\/(?:opti|jarvis)\/stop$/, async req => { liveTurns.get(int((await body(req)).thread_id))?.ac.abort(); return { ok: true } }],
  ['GET', /^\/api\/(?:opti|jarvis)\/threads$/, async () => L.threads()],
  ['POST', /^\/api\/(?:opti|jarvis)\/threads$/, async () => L.newThread()],
  ['GET', /^\/api\/(?:opti|jarvis)\/threads\/(\d+)$/, async (_req, [id]) => {
    const t = L.thread(int(id))
    if (!t) throw new HttpError(404, 'no such conversation')
    return { thread: t, messages: L.messages(t.id), proposals: L.proposals(t.id), cards: F.pending(t.id).map(d => draftCard(d)), working: working.get(t.id)?.label ?? null }
  }],
  ['DELETE', /^\/api\/(?:opti|jarvis)\/threads\/(\d+)$/, async (_req, [id]) => { L.deleteThread(int(id)); return { ok: true } }],
  ['GET', /^\/api\/(?:opti|jarvis)\/routines$/, async () => R.all()],
  ['DELETE', /^\/api\/(?:opti|jarvis)\/routines\/([^/]+)$/, async (_req, [name]) => { if (!R.remove(name)) throw new HttpError(404, 'no such routine'); return { ok: true } }], // the dispatcher decodes %20
  ['POST', /^\/api\/(?:opti|jarvis)\/proposals\/(\d+)\/(approve|decline)$/, async (_req, [id, verb]) => {
    const p = L.proposal(int(id))
    if (!p) throw new HttpError(404, 'no such proposal')
    if (p.state !== 'pending') return { state: p.state, result: p.result }
    const turn = Date.now()
    const result = await settle(p, verb === 'approve', turn)
    const t = L.thread(p.thread_id)
    if (t) L.addMessage(t, 'bot', verb === 'approve' ? `Done: ${result}` : 'Cancelled.', { did: [result], brain: 'instant', ...(ideas.changedIn(turn) ? { undo: turn } : {}) })
    await poll()
    return { state: verb === 'approve' ? 'approved' : 'declined', result }
  }],
  ['POST', /^\/api\/(?:opti|jarvis)\/undo$/, async req => ({ undone: ideas.undoTurn(Number((await body(req)).turn) || undefined) })],
  ['POST', /^\/api\/(?:opti|jarvis)\/log$/, async req => {
    console.log(`opti voice: ${str((await body(req)).event, 200)}`)
    return { ok: true }
  }],

  // ---------- ideas ----------
  ['GET', /^\/api\/lists$/, async () => (projects.everything() ? ideas.listsEverywhere() : ideas.lists(projects.sub()))],
  ['GET', /^\/api\/overview$/, async () => ideas.overview()],
  ['POST', /^\/api\/lists$/, async req => {
    const b = await body(req)
    const name = str(b.name, 60).trim()
    oneProject()
    if (!name) throw new HttpError(400, 'list name: 1-60 characters')
    if (b.kind !== undefined && !ideas.KINDS.includes(b.kind)) throw new HttpError(400, 'kind: ideas, checklist or reports')
    try { ideas.createList(name, str(b.color, 20) || undefined, b.kind, projects.sub()) } catch { throw new HttpError(409, `there's already a list called ${name}`) }
    return { ok: true }
  }],
  ['PATCH', /^\/api\/lists\/(\d+)$/, async (req, [id]) => {
    oneProject()
    const b = await body(req)
    try {
      ideas.updateList(int(id), { name: str(b.name, 60).trim() || undefined, color: str(b.color, 20) || undefined,
        position: typeof b.position === 'number' ? b.position : undefined, archived: typeof b.archived === 'boolean' ? b.archived : undefined,
        kind: str(b.kind, 20) || undefined, section: b.section === null ? null : str(b.section, 20) || undefined }, projects.sub())
    } catch (e) { throw new HttpError(400, (e as Error).message) }
    return { ok: true }
  }],
  ['POST', /^\/api\/lists\/(\d+)\/check-all$/, async (_req, [id]) => { wholeProject(); ideas.checkAll(int(id)); return { ok: true } }],
  ['DELETE', /^\/api\/lists\/(\d+)$/, async (_req, [id]) => {
    oneProject()
    try { ideas.deleteList(int(id), projects.sub()) } catch (e) { throw new HttpError(400, (e as Error).message) }
    return { ok: true }
  }],
  ['GET', /^\/api\/ideas$/, async req => {
    const sp = new URL(req.url ?? '', 'http://x').searchParams
    const agents = new Map(list().map(a => [a.name, a.status]))
    // open=1: only open ones (All notes), a fraction of everything
    // All notes (open=1) leaves out reports lists: they have their own page. A bare /api/ideas still has every note (a note's page finds itself there)
    const every = projects.everything(), place = projects.placer()
    const reports = new Set(!sp.get('open') || sp.get('list') ? [] : (every ? ideas.listsEverywhere() : ideas.lists()).filter(l => l.kind === 'reports').map(l => l.name))
    // so do the steps of a checklist you archived
    const putAway = new Set((db.prepare("SELECT project_id, name FROM lists WHERE archived = 1 AND kind = 'checklist'").all() as { project_id: number; name: string }[]).map(l => `${l.project_id} ${l.name}`))
    const rows = sp.get('priority') ? ideas.prioritized(every) : ideas.ideas(sp.get('list') ?? undefined, every || sp.has('place')).filter(i => (!sp.get('open') || !i.done) && !reports.has(i.list) && !(sp.get('open') && putAway.has(`${i.project_id} ${i.list}`)))
    // a sub-project shows its areas' notes; the bare list still has every note, so a link to one always opens
    const areas = sp.size && !sp.has('place') ? projects.sub()?.areas : undefined
    // place: only one project's or part's own notes, whatever is open
    return rows.map(i => ({ ...i, place: place(i) })).filter(i => (!areas || areas.includes(i.area ?? '')) && (!sp.has('place') || i.place === sp.get('place'))).map(i => ({ ...i, agent_status: i.agent ? agents.get(i.agent) ?? 'gone' : null }))
  }],
  ['POST', /^\/api\/ideas\/rank$/, async () => { oneProject(); return ideas.rankAll(jarvisContext()) }],
  ['POST', /^\/api\/ideas$/, async req => {
    const b = await body(req)
    const text = str(b.text, 10_000).trim()
    if (!text) throw new HttpError(400, 'empty idea')
    const list = str(b.list, 60).trim()
    // place: the project (or part of one) you picked for it; otherwise the open one
    const at = b.place === undefined ? undefined : projects.spots().find(s => s.place === b.place)
    if (b.place !== undefined && !at) throw new HttpError(400, 'no such project')
    try { return { id: file(text, list, str(b.area, 40) || (at ? at.sub?.areas[0] : subArea(list, text)), str(b.origin, 40) || undefined, at?.project) } } catch (e) { throw new HttpError(400, (e as Error).message) }
  }],
  // Team → Shared: one agent per shared link, each its own conversation
  ['GET', /^\/api\/shares$/, async () => shares.shares()],
  ['GET', /^\/api\/shares\/(\d+)$/, async (_req, [id]) => shares.page(int(id)) ?? (() => { throw new HttpError(404, 'no such share') })()],
  ['GET', /^\/api\/shares\/(\d+)\/brief$/, async (_req, [id]) => ({ prompt: shares.brief(int(id)) ?? (() => { throw new HttpError(404, 'no such share') })() })],
  ['POST', /^\/api\/shares\/(\d+)\/watch$/, async (_req, [id]) => {
    shares.breakDown(ideaOr404(id).id).catch(e => console.error(`share ${id}:`, e))
  }],
  ['POST', /^\/api\/shares\/(\d+)\/messages$/, async (req, [id]) => {
    const text = str((await body(req)).text, 10_000).trim()
    const s = shares.share(int(id))
    if (!text || !s) throw new HttpError(400, 'nothing to send')
    if (s.status === 'watching' || s.status === 'thinking') throw new HttpError(409, 'it’s still working on the last one')
    shares.chat(s.id, text).catch(e => console.error(`share ${id}:`, e))
  }],
  // ponytail: notes go in <first Docs folder>/docs/ideas; a Settings field if another layout needs it
  ['POST', /^\/api\/shares\/(\d+)\/note$/, async (_req, [id]) => {
    const s = shares.share(int(id))
    if (!s) throw new HttpError(404, 'no such share')
    if (s.status === 'watching' || s.status === 'thinking') throw new HttpError(409, 'it’s still working on the last one')
    shares.saveNote(s.id, join(config.docs_folders?.[0] ?? config.cwd ?? homedir(), 'docs', 'ideas')).catch(e => console.error(`share ${id}:`, e))
  }],
  // steps picked out of an agent's reply ("Add to-dos" under a chat message)
  ['POST', /^\/api\/ideas\/many$/, async req => {
    const b = await body(req)
    const list = str(b.list, 60).trim() || 'For you'
    const agent = str(b.agent, 80) || undefined
    const items = (Array.isArray(b.items) ? b.items.slice(0, 200) : []).map((i: any) => ({ text: str(i?.text, 10_000).trim(), notes: str(i?.notes, 50_000) })).filter((i: { text: string }) => i.text)
    if (!items.length) throw new HttpError(400, 'no to-dos')
    if (b.checklist === true) ideas.ensureList(list, 'checklist')
    for (const i of items) ideas.addIdea(i.text, list, { notes: i.notes, agent, area: subArea(list) })
    return { list, added: items.length }
  }],
  // one note or many, to a project or a sub-project
  ['POST', /^\/api\/ideas\/move$/, async req => {
    const b = await body(req)
    const ids = (Array.isArray(b.ids) ? b.ids.slice(0, 500) : []).filter((i: unknown): i is number => Number.isInteger(i))
    try { ideas.moveTo(ids, typeof b.sub === 'number' ? { sub: b.sub } : { project: int(b.project) }) } catch (e) { throw new HttpError(400, (e as Error).message) }
    return { moved: ids.length }
  }],
  ['PATCH', /^\/api\/ideas\/(\d+)$/, async (req, [id]) => {
    ideaOr404(id)
    const b = await body(req)
    try {
      return ideas.updateIdea(int(id), {
        text: typeof b.text === 'string' && b.text.trim() ? b.text.trim().slice(0, 10_000) : undefined,
        notes: typeof b.notes === 'string' ? b.notes.slice(0, 50_000) : undefined,
        list: str(b.list, 60).trim() || undefined, done: typeof b.done === 'boolean' ? b.done : undefined,
        repeat: b.repeat === null ? null : str(b.repeat, 20) || undefined, position: typeof b.position === 'number' ? b.position : undefined,
        priority: typeof b.priority === 'number' ? b.priority : undefined,
        area: b.area === null ? null : str(b.area, 40) || undefined,
        origin: b.origin === null ? null : str(b.origin, 40) || undefined,
        agent: b.agent === null ? null : undefined, clearSuggestion: b.clearSuggestion === true,
      })
    } catch (e) { throw new HttpError(400, (e as Error).message) }
  }],
  ['DELETE', /^\/api\/ideas\/(\d+)$/, async (_req, [id]) => {
    ideas.deleteIdea(int(id))
    return { ok: true }
  }],
  ['POST', /^\/api\/ideas\/sort$/, async () => { oneProject(); return { suggested: await ideas.suggestSorting() } }],
  ['POST', /^\/api\/ideas\/(\d+)\/start$/, async (req, [id]) => {
    const item = ideaOr404(id)
    const b = await body(req)
    const slug = item.text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 28)
    const started = await startAgent({ ...b, place: projects.placer()(item), folder_id: ideaFolder(b, item.area), name: str(b.name, 40) || slug, prompt: tagged(req, str(b.prompt, 100_000) || notePrompt(item)) })
    ideas.updateIdea(item.id, { agent: started.name, done: true }) // handed off: the agent has it now
    return started
  }],
  // hand an idea to an agent that's already running: it joins that agent's queue (sent once it's free) and is checked off
  ['POST', /^\/api\/ideas\/(\d+)\/send$/, async (req, [id]) => {
    const item = ideaOr404(id)
    const a = agentOr404(str((await body(req)).agent, 40))
    db.prepare('INSERT INTO queued (agent, text, at) VALUES (?, ?, ?)').run(a.name, tagged(req, notePrompt(item)), Math.floor(Date.now() / 1000))
    loadQueue()
    ideas.updateIdea(item.id, { agent: a.name, done: true })
    await sendQueued() // it may already be free
    return { ok: true }
  }],
  ['POST', /^\/api\/ideas\/import$/, async () => {
    try {
      return { output: (await run(FLEET_BIN, ['import-notes'])).trim() }
    } catch (e: any) {
      throw new HttpError(403, (e.stderr || e.message || 'import failed').trim())
    }
  }],

  // Team: scheduled roles, their questions and tasks for you, and their settings
  // every project's roles keep their schedule; the Team tab shows the ones of the project you are in
  ['GET', /^\/api\/roles$/, async () => { const p = projects.here(); return team.roles().filter(r => projects.everything() || (r as { project_id?: number | null }).project_id === p) }],
  ['GET', /^\/api\/roles\/([^/]+)$/, async (_req, [name]) => team.page(name) ?? (() => { throw new HttpError(404, `no role named ${name}`) })()],
  ['PUT', /^\/api\/roles\/([^/]+)$/, async (req, [name]) => {
    const b = await body(req)
    const text = (k: string, max: number) => (typeof b[k] === 'string' && b[k].length <= max ? { [k]: b[k] } : {})
    const flag = (k: string) => (typeof b[k] === 'boolean' ? { [k]: b[k] ? 1 : 0 } : {})
    try {
      return team.saveRole(name, {
        ...text('kind', 20), ...text('title', 60), ...text('prompt', 20_000), ...text('schedule', 20), ...text('at', 5), ...text('model', 20), ...text('see', 40),
        ...text('areas', 400), ...text('tools', 40), ...text('cwd', 1000), ...text('write_dir', 300), ...text('memory', 4000),
        ...(typeof b.budget === 'number' ? { budget: b.budget } : {}), ...flag('enabled'), ...flag('git_commit'),
      })
    } catch (e) { throw new HttpError(400, (e as Error).message) }
  }],
  ['DELETE', /^\/api\/roles\/([^/]+)$/, async (_req, [name]) => { team.deleteRole(name); return { ok: true } }],
  ['POST', /^\/api\/roles\/([^/]+)\/run$/, async (_req, [name]) => {
    const r = team.roles().find(x => x.name === name)
    if (!r) throw new HttpError(404, `no role named ${name}`)
    if (r.running) throw new HttpError(409, `${r.title} is already running`)
    team.runRole(name, teamAgents).catch(e => console.error(`role ${name}:`, e))
    return { ok: true }
  }],
  ['POST', /^\/api\/roles\/([^/]+)\/messages$/, async (req, [name]) => {
    if (!team.role(name)) throw new HttpError(404, `no role named ${name}`)
    const text = str((await body(req)).text, 5000).trim()
    if (!text) throw new HttpError(400, 'empty message')
    return { id: team.message(name, text) }
  }],
  ['GET', /^\/api\/roles\/([^/]+)\/files$/, async (_req, [name]) => team.files(name)],
  // a desk's buttons: accept, reject or undo a card; mark a deadline done, record a CPA's answer, fix a fact
  ['POST', /^\/api\/role-items\/(\d+)\/act$/, async (req, [id]) => {
    const b = await body(req)
    try {
      desks.act(int(id), str(b.action, 20), { text: typeof b.text === 'string' ? b.text.slice(0, 2000) : undefined, keep: typeof b.keep === 'number' ? b.keep : undefined, agent: str(b.agent, 80) || undefined })
    } catch (e) { throw new HttpError(400, (e as Error).message) }
    return { ok: true }
  }],
  ['POST', /^\/api\/roles\/([^/]+)\/board$/, async (req, [name]) => {
    const b = await body(req)
    try {
      desks.boardAct(name, str(b.section, 20), typeof b.index === 'number' ? b.index : -1, {
        status: str(b.status, 20) || undefined, answer: typeof b.answer === 'string' ? b.answer.slice(0, 5000) : undefined, value: typeof b.value === 'string' ? b.value.slice(0, 1000) : undefined })
    } catch (e) { throw new HttpError(400, (e as Error).message) }
    return { ok: true }
  }],
  ['PATCH', /^\/api\/role-items\/(\d+)$/, async (req, [id]) => {
    const b = await body(req)
    try {
      team.updateItem(int(id), { status: str(b.status, 20) || undefined, answer: typeof b.answer === 'string' ? b.answer.slice(0, 5000) : undefined })
    } catch (e) { throw new HttpError(400, (e as Error).message) }
    return { ok: true }
  }],

  ['GET', /^\/api\/paused$/, async () => {
    const at = placements(), moved = projects.agentPlaces()
    return projects.mine((db.prepare('SELECT * FROM paused ORDER BY paused_at DESC').all() as { cwd: string; session_id: string }[]).map(p => ({ ...p, folder_id: at.get(`sid:${p.session_id}`) ?? null, place: moved.get(`sid:${p.session_id}`) ?? null })))
  }],

  ['POST', /^\/api\/paused\/(\d+)\/resume$/, async (_req, [id]) => {
    await fleet(['unpause', id, '--detach'])
    await poll() // so the next list the page sees already reflects this
    return { ok: true }
  }],

  ['DELETE', /^\/api\/paused\/(\d+)$/, async (_req, [id]) => {
    db.prepare('DELETE FROM paused WHERE id = ?').run(Number(id))
    return { ok: true }
  }],

  ['GET', /^\/api\/profiles$/, async () => db.prepare('SELECT * FROM profiles ORDER BY is_default DESC, name').all()],

  ['PUT', /^\/api\/profiles\/([^/]+)$/, async (req, [name]) => {
    const b = await body(req)
    if (!name || name.length > 80) throw new HttpError(400, 'profile name: 1-80 characters')
    if (!TOOLS.has(b.tool)) throw new HttpError(400, `unknown tool ${b.tool}`)
    if (b.is_default) db.prepare('UPDATE profiles SET is_default = 0').run()
    db.prepare(`INSERT INTO profiles (name, tool, model, effort, args, cwd, is_default) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET tool = excluded.tool, model = excluded.model, effort = excluded.effort,
      args = excluded.args, cwd = excluded.cwd, is_default = excluded.is_default`)
      .run(name, b.tool, str(b.model, 80) || null, str(b.effort, 20) || null, str(b.args, 1000) || null,
        str(b.cwd, 1000) || null, b.is_default ? 1 : 0)
    return { ok: true }
  }],

  ['DELETE', /^\/api\/profiles\/([^/]+)$/, async (_req, [name]) => {
    db.prepare('DELETE FROM profiles WHERE name = ?').run(name)
    return { ok: true }
  }],

  ['GET', /^\/api\/push\/key$/, async () => ({ key: publicKey })],
  ['POST', /^\/api\/push\/test$/, async () => {
    await notify({ name: 'Fleet', status: 'test', message: 'Notifications work. This is what an agent alert looks like.', exit: '', last_line: '', task: '' } as any)
    return { ok: true }
  }],
  // agent-notify.sh posts here; 503 with no subscribed device so the script falls back to Discord
  ['POST', /^\/api\/notify$/, async req => {
    const b = await body(req)
    if (!str(b.body, 2000)) throw new HttpError(400, 'body: the message text, up to 2000 characters')
    if (!(db.prepare('SELECT count(*) AS n FROM push_subs').get() as { n: number }).n && !deviceCount()) throw new HttpError(503, 'no device subscribed')
    await pushAll({ title: str(b.title, 120) || 'Fleet', body: b.body, url: '/', tag: `notify-${Date.now()}` })
    return { ok: true }
  }],

  // the native iPhone app registers its Apple push token here
  ['POST', /^\/api\/push\/device$/, async req => {
    try {
      registerDevice(await body(req))
    } catch (e) {
      throw new HttpError(400, (e as Error).message)
    }
    return { ok: true }
  }],
  ['POST', /^\/api\/pair$/, async () => ({ code: newPairCode() })],
  ['POST', /^\/api\/push\/subscribe$/, async req => {
    try {
      subscribe(await body(req))
    } catch (e) {
      throw new HttpError(400, (e as Error).message)
    }
    return { ok: true }
  }],

  // Claude's questions and plans as a form: `fleet hook ask` opens one and polls it, the chat answers it
  // an agent asks for a key (fleet secret ask); the owner pastes it in the app; it goes to ~/.fleet/secrets, never the chat
  ['POST', /^\/api\/secrets\/ask$/, async req => {
    const b = await body(req), a = agentOr404(str(b.agent))
    if (!secrets.NAME.test(str(b.name, 64))) throw new HttpError(400, 'name: letters, digits and _')
    secrets.ask(a.name, b.name, str(b.why, 300))
    pushAll({ title: a.name, body: `Needs a key from you: ${b.name}. Open it to paste the key.`, url: '/', tag: `key-${a.name}` }, { agent: a.name }).catch(() => {})
    return { ok: true }
  }],
  ['DELETE', /^\/api\/secrets\/ask\/([^/]+)$/, async (_req, [agent]) => { secrets.cancel(agent); return { ok: true } }],
  ['POST', /^\/api\/secrets\/([A-Za-z_][A-Za-z0-9_]*)$/, async (req, [name]) => {
    const value = str((await body(req)).value, 10_000).trim()
    if (!value) throw new HttpError(400, 'value: the key, up to 10,000 characters')
    for (const agent of secrets.save(name, value))
      await sendText(agent, `[Fleet] The owner saved the key ${name} (${value.length} characters). Use it with: fleet secret run ${name} -- COMMAND. When done, tell them it worked and run: fleet secret rm ${name}`).catch(() => {})
    return { ok: true }
  }],
  // an agent needs a command run with the owner's Mac password (fleet sudo); they read it and type the password in the app
  ['POST', /^\/api\/sudo\/ask$/, async req => {
    const b = await body(req), a = agentOr404(str(b.agent)), why = str(b.why, 300), cwd = str(b.cwd, 1000)
    const argv: string[] = Array.isArray(b.argv) && b.argv.every((x: unknown) => typeof x === 'string') ? b.argv : []
    if (!why || !cwd || !argv[0]?.startsWith('/')) throw new HttpError(400, 'why (up to 300 characters), cwd, and argv starting with a full path')
    if (sudo.shown(argv).length > 500) throw new HttpError(400, 'the command is over 500 characters, too long to check on a phone; split it up')
    sudo.ask(a.name, why, argv, cwd)
    pushAll({ title: a.name, body: `Needs your Mac password: ${why}`, url: '/', tag: `sudo-${a.name}` }, { agent: a.name }).catch(() => {})
    return { ok: true }
  }],
  ['DELETE', /^\/api\/sudo\/([\w-]+)$/, async (_req, [id]) => {
    const agent = sudo.cancel(id)
    if (agent) await sendText(agent, '[Fleet] The owner said not now to the password command, so it did not run. Carry on with what you can do without it.').catch(() => {})
    return { ok: true }
  }],
  ['POST', /^\/api\/sudo\/([\w-]+)\/run$/, async (req, [id]) => {
    const password = str((await body(req)).password, 1000)
    if (!password || /[\r\n\0]/.test(password)) throw new HttpError(400, 'Type your Mac password.')
    const r = await sudo.approve(id, password)
    if (r === 'wrong') throw new HttpError(403, "That password didn't work. Try again.")
    if (r === 'gone') throw new HttpError(409, 'This request was already answered or has changed.')
    r.done.then(({ code, output }) => sendText(r.agent, `[Fleet] The owner approved it. ${r.command} ${code ? `failed (exit ${code})` : 'worked'}.${output ? ` Output:\n${output}` : ' No output.'}`)).catch(e => console.error('sudo result:', e.message))
    return { ok: true }
  }],
  // small screens agents build (fleet tool): one opens on the agent's page, its answer goes back as a message
  ['GET', /^\/api\/tools$/, async () => tools.tools()],
  ['GET', /^\/api\/tools\/([\w-]+)$/, async (_req, [name]) => ({ html: tools.html(name) ?? (() => { throw new HttpError(404, `no kept tool named ${name}`) })() })],
  ['DELETE', /^\/api\/tools\/([\w-]+)$/, async (_req, [name]) => { tools.remove(name); return { ok: true } }],
  ['POST', /^\/api\/tool-asks$/, async req => {
    const b = await body(req, 25 << 20), a = agentOr404(str(b.agent)), why = str(b.why, 300).trim() // pictures travel inside the data
    if (!why) throw new HttpError(400, 'why: what you need from the owner, up to 300 characters')
    let made: { id: string; count: number }
    try { made = tools.open(a.name, str(b.name, 40), why, b.data, typeof b.html === 'string' ? b.html : undefined) } catch (e) { throw new HttpError(400, (e as Error).message) }
    pushAll({ title: a.name, body: `${made.count ? `${made.count} to answer` : 'Needs your answers'}: ${why}`, url: `/#/agent/${a.name}`, tag: `tool-${a.name}` }, { agent: a.name }).catch(() => {})
    return made
  }],
  ['GET', /^\/api\/tool-asks\/([\w-]+)$/, async (_req, [id]) => ({ page: tools.page(id) ?? (() => { throw new HttpError(409, GONE) })() })],
  ['PUT', /^\/api\/tool-asks\/([\w-]+)\/state$/, async (req, [id]) => {
    if (!tools.save(id, (await body(req)).value)) throw new HttpError(409, GONE)
    return { ok: true }
  }],
  ['POST', /^\/api\/tool-asks\/([\w-]+)\/answer$/, async (req, [id]) => {
    const said = tools.answer(id, (await body(req)).value)
    if (!said) throw new HttpError(409, GONE)
    await enqueue(said.agent, said.text)
    return { ok: true }
  }],
  ['POST', /^\/api\/tool-asks\/([\w-]+)\/keep$/, async (_req, [id]) => {
    if (!tools.keep(id)) throw new HttpError(409, GONE)
    return { ok: true }
  }],
  ['DELETE', /^\/api\/tool-asks\/([\w-]+)$/, async (_req, [id]) => {
    const said = tools.dismiss(id)
    if (said) await enqueue(said.agent, said.text)
    return { ok: true }
  }],
  ['POST', /^\/api\/ask$/, async req => openAsk(await body(req))],
  ['GET', /^\/api\/ask\/([\w-]+)$/, async (_req, [id]) => pollAsk(id)],
  ['POST', /^\/api\/ask\/([\w-]+)\/answer$/, async (req, [id]) => {
    await answerForm(id, await body(req), fromPhone(req))
    return { ok: true }
  }],

  ['POST', /^\/api\/hook$/, async req => {
    try {
      ingestHook(await body(req))
    } catch (e) {
      console.error('bad hook body:', (e as Error).message) // never let a hook fail; Claude ignores the reply anyway
    }
  }],
]

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.woff2': 'font/woff2',
}

function serveStatic(req: IncomingMessage, res: ServerResponse, path: string) {
  let file = normalize(join(DIST, path))
  if (file !== DIST && !file.startsWith(DIST + sep)) return send(res, 404) // not a sibling like dist-old
  if (!existsSync(file) || !statSync(file).isFile()) file = join(DIST, 'index.html') // client-side routes
  if (!existsSync(file)) return send(res, 404, { error: 'dashboard not built: npm run build' })
  const hashed = file.includes(`${join(DIST, 'assets')}/`)
  const type = MIME[extname(file)] ?? 'application/octet-stream'
  const text = /^text\/|json|svg/.test(type)
  const body = text ? gz(res, readFile(file)) : null // ponytail: gzips per request (~10 ms for the 740 KB bundle); hashed assets are cached by the browser anyway
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache' })
  if (body) return res.end(body)
  createReadStream(file).pipe(res)
}

// Photos from the phone, kept on the Mac. sips (built into macOS) turns HEIC and huge camera shots into a JPEG at
// most 2000 px wide, which every agent's image reader takes; the agent gets the file's path.
const UPLOADS = join(FLEET_DIR, 'uploads')
/** A photo becomes a JPEG the agent can read; any other file (a PDF, a spreadsheet…) is kept as it is, under its own name. */
/** A file, or the part of it that was asked for: iPhones won't play a video without byte ranges. */
function ranged(req: IncomingMessage, res: ServerResponse, file: string, headers: Record<string, string>) {
  const size = statSync(file).size, r = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''))
  const start = !r ? 0 : r[1] ? Number(r[1]) : Math.max(0, size - Number(r[2]))
  const end = r && r[1] && r[2] ? Math.min(Number(r[2]), size - 1) : size - 1
  if (r && start > end) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end() }
  res.writeHead(r ? 206 : 200, { ...headers, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, ...(r ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}) })
  if (!size) return res.end()
  return createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res)
}

const MAX_FILE = 2 * 2 ** 30 // a few minutes of 4K from a phone
async function upload(req: IncomingMessage) {
  mkdirSync(UPLOADS, { recursive: true, mode: 0o700 })
  const name = `${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}-${randomBytes(3).toString('hex')}`
  // the composer names every file it sends; anything unnamed is a photo, as before
  if (req.headers['x-file-name'] && !String(req.headers['content-type'] ?? '').startsWith('image/')) {
    let given = ''
    try { given = decodeURIComponent(String(req.headers['x-file-name'] ?? '')) } catch {}
    const safe = given.split(/[\\/]/).pop()!.replace(/[^\w.-]+/g, '-').replace(/^[.-]+/, '').slice(-80) || 'file'
    const file = join(UPLOADS, `${name}-${safe}`)
    if (Number(req.headers['content-length']) > MAX_FILE) throw new HttpError(413, 'file too large: 2 GB at most')
    // straight to disk: a video doesn't fit in memory
    let got = 0
    try {
      await pipeline(req, async function* (src) { for await (const c of src) { got += c.length; if (got > MAX_FILE) throw new HttpError(413, 'file too large: 2 GB at most'); yield c } }, createWriteStream(file, { mode: 0o600 }))
      if (!got) throw new HttpError(400, 'empty file')
    } catch (e) { rmSync(file, { force: true }); throw e } // never leave half a file for an agent to find
    return file
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += c.length
    if (size > 50 << 20) throw new HttpError(413, 'file too large')
    chunks.push(c)
  }
  if (!size) throw new HttpError(400, 'empty file')
  const raw = join(UPLOADS, `${name}.in`)
  writeFileSync(raw, Buffer.concat(chunks), { mode: 0o600 })
  try {
    await run('sips', ['-Z', '2000', '-s', 'format', 'jpeg', raw, '--out', join(UPLOADS, `${name}.jpg`)])
  } catch {
    throw new HttpError(400, "that file isn't a photo")
  } finally {
    unlinkSync(raw)
  }
  return join(UPLOADS, `${name}.jpg`)
}

export const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost'), t0 = Date.now()
  try {
    // ?key=… once: remember it in a cookie and drop it from the address bar
    // ?pair=… does the same with a one-time code, which is how the app opens this page in a browser without the key in a link
    const given = url.searchParams.get('key'), pair = url.searchParams.get('pair')
    if ((given !== null && keyOk(given)) || (pair !== null && req.method === 'GET' && claimPairCode(pair))) {
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''
      url.searchParams.delete('key'); url.searchParams.delete('pair')
      res.writeHead(302, {
        'Set-Cookie': `fleet_key=${encodeURIComponent(config.key)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${secure}`,
        Location: url.pathname + url.search,
      })
      return res.end()
    }
    if (!url.pathname.startsWith('/api/')) {
      // the page itself is public (it holds no data); everything it fetches needs the key
      if (req.method !== 'GET') return send(res, 405)
      return serveStatic(req, res, url.pathname)
    }
    // the Siri shortcut's two calls are logged, so a run that goes quiet on the phone shows where it stopped
    const END = '[end]'
    // the one call a device without the key may make: trade a pairing code (made by someone who has the key) for it
    if (url.pathname === '/api/pair/claim' && req.method === 'POST') {
      return claimPairCode((await body(req)).code) ? send(res, 200, { key: config.key }) : send(res, 403, { error: "that pairing code isn't valid any more; make a new one" })
    }
    const siri = /^\/api\/(opti|jarvis)\/say$/.test(url.pathname) || url.pathname === '/api/tts'
    if (!authorized(req)) {
      if (siri) console.log(`${url.pathname}: refused, wrong or missing key (an old shortcut? add it again from Settings)`)
      return send(res, 401, { error: 'open the dashboard link with ?key= first' })
    }
    if (url.pathname === '/api/tts' && req.method === 'POST') {
      const b = await body(req)
      const text = str(b.text, 2000).replaceAll(END, '').trim() // (the Siri shortcut's end-of-conversation mark)
      if (!text) { console.log('/api/tts: nothing to say'); throw new HttpError(400, 'nothing to say') }
      const v = voiceNow()
      const file = await speech(text, v.engine, v.voice, v.speed)
      console.log(`/api/tts: ${text.length} chars in ${((Date.now() - t0) / 1000).toFixed(1)}s`)
      res.writeHead(200, { 'Content-Type': 'audio/mp4', 'Cache-Control': 'private, max-age=3600' })
      return res.end(readFile(file))
    }
    // Opti's turn as a stream: text as it's written, each sentence's audio as it's made, cards, and a final done
    if (url.pathname === '/api/opti/turn' && req.method === 'POST') {
      const b = await body(req)
      const said = str(b.text, Infinity).trim() // one that is too long gets told so in her reply
      if (!said) throw new HttpError(400, "didn't catch that")
      const voice = b.voice === true, asked = b.thread_id === 'voice' ? L.voiceThread().id : typeof b.thread_id === 'number' ? b.thread_id : undefined // 'voice': Opti.app, whichever of its own is current
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
      res.flushHeaders()
      const ac = new AbortController(), { promise: over, resolve: saved } = Promise.withResolvers<void>(), live = { ac, over }
      // The response's close means the listener left: a phone that went to another app, as often as a stop. So the turn
      // keeps going and its reply is saved and pushed; only a new turn in the same conversation (talking over her,
      // asking again) or /api/opti/stop cuts it.
      let gone = false, threadId = 0, reply = ''
      res.on('close', () => { if (!res.writableFinished) gone = true })
      const before = asked === undefined ? undefined : liveTurns.get(asked)
      before?.ac.abort()
      if (asked !== undefined) liveTurns.set(asked, live) // now, not at start: a third turn must find this one while it waits
      const emit: O.Emit = e => {
        if (e.type === 'start') { threadId = e.thread_id; liveTurns.set(threadId, live) }
        if (e.type === 'done') reply = e.text
        if (e.type === 'error') reply = `That didn't work: ${e.message}`
        if (!gone && !res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(e)}\n\n`)
      }
      try {
        // her history must hold what the cut turn was asked. At most 3 seconds: the offline brain and the ranker can't be cut short
        if (before) await Promise.race([before.over, new Promise(ok => setTimeout(ok, 3000))])
        await runOpti(said, { threadId: asked, device: str(b.device, 10), voice, interrupts: b.interrupts === true, followup: voice && b.followup === true, speak: b.speak !== false }, emit, ac.signal)
      } catch (e) {
        emit({ type: 'error', message: (e as Error).message })
      } finally {
        for (const id of [asked, threadId]) if (id !== undefined && liveTurns.get(id) === live) liveTurns.delete(id)
        saved()
      }
      if (gone && !ac.signal.aborted && reply) pushAll({ title: 'Opti', body: reply.slice(0, 600), url: `/#/opti/thread/${threadId}`, tag: `opti-${threadId}` }).catch(() => {})
      console.log(`/api/opti/turn: ${said.length} chars in ${((Date.now() - t0) / 1000).toFixed(1)}s${ac.signal.aborted ? ' (cut)' : ''}`)
      return res.end()
    }
    const audio = url.pathname.match(/^\/api\/opti\/audio\/([a-f0-9]{16})\.m4a$/)
    if (audio && req.method === 'GET') {
      const file = audioFile(audio[1])
      if (!file) throw new HttpError(404, 'gone')
      res.writeHead(200, { 'Content-Type': 'audio/mp4', 'Cache-Control': 'private, max-age=600' })
      return res.end(readFile(file))
    }
// Siri's shortcut: plain text in, plain text out, so Shortcuts can speak the reply with nothing in between.
    // Always 200: whatever comes back is what Siri says.
    if (/^\/api\/(opti|jarvis)\/say$/.test(url.pathname) && req.method === 'POST') {
      const said = str((await body(req)).text, 2000).trim()
      console.log(`/api/opti/say: heard ${said.length} chars`)
      const say = !said ? `Okay.${END}` : await runCollected(said, {}) // silence ends the conversation (and the shortcut resumes your music)
        // a trailing [end] tells the shortcut the conversation is over; it's taken out before anything is spoken
        .then(r => r.say + ((r as { proposals?: unknown[] }).proposals?.length ? ' That needs your OK in Fleet.' : '') + ((r as { end?: boolean }).end ? END : ''))
        .catch(e => `Sorry, that didn't work: ${(e as Error).message}`)
      console.log(`/api/opti/say: answered ${say.length} chars in ${((Date.now() - t0) / 1000).toFixed(1)}s`)
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
      return res.end(say)
    }
    // the "Hey Siri, Opti" and "Save to Fleet" (share sheet) shortcuts, signed by macOS, with this dashboard's address and key inside
    const shortcut = url.pathname.match(/^\/api\/(siri|share)\/shortcut$/)?.[1]
    if (shortcut && req.method === 'GET') {
      const name = shortcut === 'siri' ? 'Opti.shortcut' : 'Save to Fleet.shortcut'
      const file = join(FLEET_DIR, name)
      // the address the phone used to get here (Tailscale serve's name), so the shortcut calls back the same way
      const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').split(',')[0].trim()
      if (!/\.ts\.net$/.test(host.replace(/:\d+$/, ''))) throw new HttpError(400, 'open the dashboard through your tailnet address (on your phone) to make the shortcut')
      await run(FLEET_BIN, ['dash', shortcut, file, host]).catch(e => { throw new HttpError(500, String(e.stderr || e.message).trim().slice(0, 300)) })
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' })
      return res.end(readFile(file))
    }
    if (url.pathname === '/api/uploads' && req.method === 'POST') return send(res, 200, { path: await upload(req) })
    const photo = url.pathname.match(/^\/api\/uploads\/([\w-]+\.jpg)$/)
    if (photo && req.method === 'GET') {
      const file = join(UPLOADS, photo[1])
      if (!existsSync(file)) throw new HttpError(404, 'no such photo')
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400' })
      return createReadStream(file).pipe(res)
    }
    // a file an agent mentions, as itself: PDFs and pictures open in the page, anything else downloads
    if (url.pathname === '/api/files/raw' && req.method === 'GET') {
      const sp = url.searchParams
      let f: ReturnType<typeof fileAt>
      try { f = fileAt(sp.get('cwd') ?? '', sp.get('path') ?? '') } catch (e) { throw e instanceof FileError ? new HttpError(e.status, e.message) : e }
      const name = basename(f.real), type = INLINE[extname(name).slice(1).toLowerCase()]
      return ranged(req, res, f.real, { 'Content-Type': type ?? 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
        'Content-Disposition': `${type && !sp.has('download') ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}` })
    }
    // a shared post's video
    const clip = url.pathname.match(/^\/api\/shares\/(\d+)\/video$/)
    if (clip && req.method === 'GET') {
      const file = shares.video(Number(clip[1]))
      if (!existsSync(file)) throw new HttpError(404, 'no video')
      return ranged(req, res, file, { 'Content-Type': 'video/mp4', 'Cache-Control': 'private, max-age=86400' })
    }
    for (const [method, pattern, handler] of routes) {
      const m = url.pathname.match(pattern)
      if (m && req.method === method) {
        // names only ever reach tmux/fleet as argv entries or SQL parameters
        const data = await handler(req, m.slice(1).map(decodeURIComponent))
        return data === undefined ? send(res, 204) : send(res, 200, data)
      }
    }
    send(res, 404, { error: 'not found' })
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500
    if (status === 500) console.error(e)
    send(res, status, { error: (e as Error).message })
  }
})

if (import.meta.main) {
  attach(server, authorized)
  alerts.on('alert', a => { if (!helpers.of(a)) notify(a).catch(e => console.error('notify failed:', e)) }) // Opti tells you about her helpers herself
  alerts.on('answered', () => sendApns().catch(e => console.error('apns:', e.message)))
  startPolling()
  setInterval(() => resumeDue().catch(e => console.error('resume check failed:', e)), 30_000)
  setInterval(() => team.due(teamAgents), 60_000)
  setInterval(() => { // the nightly testers
    if (!tests.nightDue(config.tests_at, config.tests_last_day)) return
    saveConfig({ tests_last_day: tests.dayOf(new Date()) })
    startTests().catch(e => console.error('nightly testers:', e.message))
  }, 60_000)
  setInterval(() => R.due(runRoutine).catch(e => console.error('routines:', e)), 60_000)
  // the same error every 30 s (no Reminders access yet) only needs saying once
  setInterval(() => emptyInbox().catch(e => {
    const msg = String(e.stderr || e.message).trim()
    if (msg !== inboxError) console.error('inbox check failed:', (inboxError = msg))
  }), 30_000)
  setInterval(() => sendQueued().catch(e => console.error('queue check failed:', e)), 2000)
  setInterval(() => tendHelpers().catch(e => console.error('helper check failed:', e)), 2000)
  // once a day (and a minute after starting): newer Claude Code / Codex? tell your phone once per new version
  const updateCheck = () => checkAll().then(({ tools }) => {
    const told = config.update_told ?? {}
    for (const u of tools.filter(behind)) if (told[u.tool] !== u.latest) {
      pushAll({ title: `${u.tool} ${u.latest} is out`, body: `You have ${u.current}. Tap Update in Fleet's Settings.`, url: '/#/settings', tag: `update-${u.tool}` }).catch(() => {})
      told[u.tool] = u.latest
    }
    saveConfig({ update_told: told })
  }).catch(e => console.error('update check failed:', e))
  // TestFlight builds stop opening after 90 days. `fleet app ship` notes each upload; at 75 days upload again, unasked.
  let reshipping = false
  const reship = () => {
    let last: { at?: number } = {}
    try { last = JSON.parse(readFile(join(FLEET_DIR, 'app-shipped.json'), 'utf8')) } catch { return } // never shipped from this Mac
    if (reshipping || !last.at || Date.now() / 1000 - last.at < 75 * 86400) return
    reshipping = true
    run(FLEET_BIN, ['app', 'ship'], undefined, 45 * 60_000)
      .then(() => pushAll({ title: 'Fleet app renewed', body: 'The TestFlight build was close to its 90-day limit, so a fresh one is uploaded. Update in TestFlight.', url: '/', tag: 'reship' }))
      .catch(e => pushAll({ title: "Fleet app couldn't renew itself", body: `Its TestFlight build expires soon. Ask an agent to run fleet app ship. ${String(e.stderr || e.message).slice(-200)}`, url: '/', tag: 'reship' }))
      .catch(() => {}).finally(() => { reshipping = false })
  }
  setTimeout(reship, 5 * 60_000)
  setInterval(reship, 24 * 3600_000)
  setTimeout(updateCheck, 60_000)
  setInterval(updateCheck, 24 * 3600_000)
  // a restart stops whatever Opti was answering: say so in the conversation and on the phone, so it's never just silence
  for (const t of L.unanswered()) {
    const text = "Fleet restarted while I was working on this, so I didn't finish. Send it again."
    L.addMessage(t, 'bot', text, { cut: true })
    pushAll({ title: 'Opti', body: text, url: `/#/opti/thread/${t.id}`, tag: `opti-${t.id}` }).catch(() => {})
  }
  dailyBackup()
  setInterval(dailyBackup, 3600_000)
  server.requestTimeout = 3600_000 // a big video over a phone's connection; node's own limit is 5 minutes
  server.listen(config.port, '127.0.0.1', () => console.log(`fleet dashboard on http://127.0.0.1:${config.port}`))
}
