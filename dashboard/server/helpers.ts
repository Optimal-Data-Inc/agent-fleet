// Opti's helpers: agents she started to do a job and report back. This table is what makes one hers, never its name: she
// may stop these without asking, and only these.
import type { Agent } from './state.ts'
import { db } from './store.ts'

export type Helper = { id: number; key: string; name: string; thread_id: number; task: string; session_id: string; state: 'running' | 'stuck' | 'reported' | 'closed'; report_id: number | null; started_at: number }

export function add(key: string, name: string, thread_id: number, task: string) {
  db.prepare('INSERT INTO opti_helpers (key, name, thread_id, task, started_at) VALUES (?, ?, ?, ?, ?)').run(key, name, thread_id, task, Math.floor(Date.now() / 1000))
}
export const open = () => db.prepare("SELECT * FROM opti_helpers WHERE state != 'closed' ORDER BY id").all() as Helper[]
export const update = (id: number, patch: Partial<Omit<Helper, 'id'>>) => {
  const cols = Object.keys(patch)
  db.prepare(`UPDATE opti_helpers SET ${cols.map(c => `${c} = ?`).join(', ')} WHERE id = ?`).run(...Object.values(patch) as (string | number)[], id)
}
/** Whose helper this agent is, if it is one. */
export const of = (a: Pick<Agent, 'tmux'> | undefined, rows = open()) => (a?.tmux ? rows.find(h => h.key === a.tmux) : undefined)

/** Conversation → its newest report, for the screens to notice one that came in on its own. A day's worth. */
export const reports = () => Object.fromEntries((db.prepare('SELECT h.thread_id, max(m.id) AS id FROM opti_helpers h JOIN jarvis_messages m ON m.id = h.report_id WHERE m.at > ? GROUP BY h.thread_id')
  .all(Math.floor(Date.now() / 1000) - 86400) as { thread_id: number; id: number }[]).map(r => [r.thread_id, r.id]))

export type Seen = Pick<Agent, 'status' | 'status_since' | 'limit_reset'> & { key_ask?: unknown; sudo_ask?: unknown; tool_ask?: { answered: boolean } | null }
const SETTLE = 5_000 // a turn can look over for a moment between two steps
const GONE = 15_000 // starting up, an agent is in no list for a few seconds
const SLOW = 180_000 // opened, and still nothing done
/** What the owner is waiting on it for, if anything: these can sit under a turn that has ended. */
export const asking = (a: Seen) => a.status === 'needs_you' || !!a.key_ask || !!a.sudo_ask || !!(a.tool_ask && !a.tool_ask.answered)

/** What to do about a helper now. Each report is due once: 'stuck' again only after it got going, the end only once. */
export function due(h: Helper, a: Seen | undefined, now: number, seenAt: number): 'done' | 'failed' | 'gone' | 'stuck' | 'moving' | 'close' | null {
  if (h.state === 'reported') return 'close'
  if (!a) return now - seenAt > GONE ? 'gone' : null
  if (asking(a) || a.limit_reset || (a.status === 'ready' && now - h.started_at * 1000 > SLOW)) return h.state === 'stuck' || now - a.status_since < SETTLE ? null : 'stuck'
  if (a.status === 'crashed') return 'failed'
  if (a.status === 'done') return now - a.status_since < SETTLE ? null : 'done'
  return h.state === 'stuck' && a.status === 'working' ? 'moving' : null
}

/** The part of a helper's last message that waits for the owner: everything after NEEDS OK. */
export function needsOk(text: string): { rest: string; ask: string } {
  const m = text.match(/^[*_\s]*NEEDS OK[*_]*:[*_]*\s*([\s\S]+)$/m)
  return m ? { rest: text.slice(0, m.index).trim(), ask: m[1].trim().slice(0, 4000) } : { rest: text.trim(), ask: '' }
}
