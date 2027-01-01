// What Opti keeps while you message agents by voice: drafts, which wait for your send word, and Flow, the walk through the
// agents waiting for you. Words, state and order only: index.ts does the talking and the sending.
import type { Agent } from './state.ts'
import { turnKey } from '../web/src/groups.ts'
import { approvalWord } from './opti-local.ts'
import { db } from './store.ts'

// ---------- what you said: each of these must be the whole utterance, so a sentence that merely contains "send" is content ----------

const plain = (said: string) => said.toLowerCase().replace(/’/g, "'").replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim()
  .replace(/^(?:(?:ok|okay|alright|please|opti) )+(?=.)/, '').replace(/(?<=.)(?: (?:please|now|opti))+$/, '')

export type DraftWord = 'send' | 'exact' | 'scratch'
/** What to do with the draft, or null: more words for it. "Yes" is none of these: it is too easily overheard. */
export function draftWord(said: string): DraftWord | null {
  const t = plain(said)
  if (/^(send( it| that| this)?( off)?|send the (draft|message)|go ahead( and send( it| that)?)?)$/.test(t)) return 'send'
  if (/^send (it |that |this )?(exactly |just )?((as|like|how|the way) i said( it| that)?|what i said|word for word|(in )?my (own |exact )?words)( exactly)?$/.test(t)) return 'exact'
  if (/^(scratch (that|it|this)|start (over|again)|(cancel|drop|delete) (that|it|this|the (draft|message)))$/.test(t)) return 'scratch'
  return null
}

export type FlowMove = 'next' | 'skip' | 'back' | 'done' | 'read' | 'all' | 'left'
/** A move in an open Flow. Outside one, "next" and "skip" are the music's. */
export function flowMove(said: string): FlowMove | null {
  const t = plain(said)
  if (/^(next( one| agent)?|move on)$/.test(t)) return 'next'
  if (/^skip( it| this( one)?| that( one)?)?$/.test(t)) return 'skip'
  if (/^((go )?back|(go to the )?previous( one| agent)?)$/.test(t)) return 'back'
  if (/^((i'm |we're |all )?done|(stop|exit|end|close|quit|leave) (the )?flow)$/.test(t)) return 'done'
  if (/^read (it|that|this)( to me| out| out loud| aloud| again)?$/.test(t)) return 'read'
  if (/^read (me )?(all of (it|that|this)|it all|everything|the (whole|full|entire) (thing|message))( to me| out| out loud| aloud)?$/.test(t)) return 'all'
  if (/^((what's|who's) left|how many( are)? (left|waiting)|how many more)$/.test(t)) return 'left'
  return null
}

const NTH = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth'], NUM = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']
/** The option of an agent's menu you named: "the second one", "option 2", its words, or a yes or no when one says so. */
export function pick(said: string, options: Agent['quick_replies']) {
  const t = plain(said), m = t.match(/^(?:(?:pick|choose|select|take|press|go with) )?(?:the )?(?:option |number )?([a-z]+|[1-9])(?: one| option)?$/)
  const n = m ? /\d/.test(m[1]) ? Number(m[1]) : Math.max(NTH.indexOf(m[1]), NUM.indexOf(m[1])) + 1 : 0
  const word = approvalWord(said)
  return options.find(o => plain(o.label) === t) ?? (n ? options.find(o => o.key === String(n)) : word ? options.find(o => (word === 'yes' ? /^yes\b/i : /^no\b/i).test(o.label)) : undefined)
}

// ---------- drafts ----------

/** raw: your words as heard, one entry per turn. text: the same tidied, '' until that is done. hold: 0 being written, 1 set down (you left it), 2 offered again since. */
export type Draft = { id: number; thread_id: number; agent: string; raw: string[]; text: string; hold: number; at: number }
const row = (r: any): Draft => ({ ...r, raw: JSON.parse(r.raw) })
const rows = (where: string, ...args: (string | number)[]) => db.prepare(`SELECT * FROM opti_drafts WHERE state = 'pending' AND ${where} ORDER BY id`).all(...args).map(row)

// a send word this long after you last saw the draft shows it again instead of sending it
const FRESH_MS = 10 * 60_000
export const fresh = (d: Draft) => Date.now() - d.at < FRESH_MS
export const pending = (thread: number) => rows('thread_id = ?', thread)
export const draft = (id: number) => rows('id = ?', id)[0] as Draft | undefined
/** Drafts left behind in any conversation and not yet offered in this one. */
export const leftBehind = (thread: number) => rows('(hold = 1 OR (at < ? AND NOT (hold = 2 AND thread_id = ?)))', Date.now() - FRESH_MS, thread)

/** Your words are on disk before anything tidies them, so being cut off there loses none. */
export function addDraft(thread: number, agent: string, raw: string[], text = ''): Draft {
  const r = db.prepare('INSERT INTO opti_drafts (thread_id, agent, raw, text, at) VALUES (?, ?, ?, ?, ?)').run(thread, agent, JSON.stringify(raw), text, Date.now())
  return draft(Number(r.lastInsertRowid))!
}
export function addWords(id: number, words: string[]): Draft {
  const d = draft(id)!
  db.prepare("UPDATE opti_drafts SET raw = ?, text = '', hold = 0, at = ? WHERE id = ?").run(JSON.stringify([...d.raw, ...words]), Date.now(), id)
  return draft(id)!
}
export const setText = (id: number, text: string) => db.prepare('UPDATE opti_drafts SET text = ?, at = ? WHERE id = ?').run(text, Date.now(), id)
/** It is in front of you (again), in this conversation. */
export const showing = (id: number, thread: number, hold: 0 | 2) => db.prepare('UPDATE opti_drafts SET thread_id = ?, hold = ?, at = ? WHERE id = ?').run(thread, hold, Date.now(), id)
/** You left: whatever isn't sent stays, and is offered next time. */
export const setDown = (thread: number, agent?: string) => db.prepare("UPDATE opti_drafts SET hold = 1 WHERE state = 'pending' AND thread_id = ? AND agent = coalesce(?, agent)").run(thread, agent ?? null)
/** Takes the draft out of pending; false when it already was, so one send word can never send twice. */
export const settleDraft = (id: number, state: 'sent' | 'dropped') => db.prepare("UPDATE opti_drafts SET state = ? WHERE id = ? AND state = 'pending'").run(state, id).changes === 1
/** The send failed: it is a draft again. */
export const reopen = (id: number) => db.prepare("UPDATE opti_drafts SET state = 'pending' WHERE id = ?").run(id)
export const renameDrafts = (from: string, to: string) => db.prepare('UPDATE opti_drafts SET agent = ? WHERE agent = ?').run(to, from)

// ---------- Flow ----------

type Turn = Pick<Agent, 'name' | 'status' | 'status_since' | 'controllable' | 'pid'>
/** The agents waiting for you, in order: the app's rule (`waiting` in Flow.swift). The web page's `flowQueue` is the same without the crashed ones. */
export const waiting = <A extends Turn>(agents: A[]): A[] => {
  const mine = agents.filter(a => a.controllable)
  return [...mine.filter(a => a.status === 'needs_you' || a.status === 'crashed'), ...mine.filter(a => a.status === 'done' && a.pid !== null)]
}

/** seen: passed with "next", up again once the others were; skipped: also the answered ones, not up again until they next ask or finish; visited: for "go back". */
export type Flow = { device: string; current: string; seen: Set<string>; skipped: Set<string>; visited: string[]; at: number }
// shortcut: in memory, so a Fleet restart closes an open Flow (drafts are in the database); store it if that bites
const flows = new Map<number, Flow>()
const FLOW_MS = 30 * 60_000 // left alone this long it is over, or tomorrow's first words would be for an agent
export function flow(thread: number): Flow | undefined {
  const f = flows.get(thread)
  if (f && Date.now() - f.at > FLOW_MS) flows.delete(thread)
  return flows.get(thread)
}
export const endFlow = (thread: number) => flows.delete(thread)
export const left = <A extends Turn>(f: Flow, agents: A[]) => waiting(agents).filter(a => !f.skipped.has(turnKey(a)))

export function openFlow(thread: number, device: string, agents: Turn[]): Flow | undefined {
  const first = waiting(agents)[0]
  flows.delete(thread)
  if (first) flows.set(thread, { device, current: first.name, seen: new Set(), skipped: new Set(), visited: [], at: Date.now() })
  return flows.get(thread)
}

/** Who is up now, or null when nobody is left. The same name again: there is nobody else to go to. */
export function move(f: Flow, agents: Turn[], how: 'next' | 'skip' | 'back' | 'answered'): string | null {
  const key = (name: string) => { const a = agents.find(x => x.name === name); return a ? turnKey(a) : '' }
  f.at = Date.now()
  if (how === 'back') {
    const was = f.visited.findLast(n => agents.some(a => a.name === n && a.controllable)) // one that has ended can't be shown
    if (!was) return f.current
    f.visited = f.visited.slice(0, f.visited.lastIndexOf(was))
    return (f.current = was)
  }
  (how === 'next' ? f.seen : f.skipped).add(key(f.current))
  const queue = left(f, agents)
  let next = queue.find(a => a.name !== f.current && !f.seen.has(turnKey(a)))
  if (!next) { f.seen.clear(); next = queue.find(a => a.name !== f.current) ?? queue[0] } // everyone once: around again
  if (!next) return null
  if (next.name !== f.current) f.visited.push(f.current)
  return (f.current = next.name)
}
