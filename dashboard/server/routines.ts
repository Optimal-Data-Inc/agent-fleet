// Opti's routines: a phrase the owner taught Opti that stands for a whole request ("morning brief"), optionally run every
// day at a time with the result pushed to their devices. SQLite only; the brain saves them through the `do` tool.
import { nextRun } from './roles.ts'
import { config, db, OWNER, saveConfig } from './store.ts'

export type Routine = { name: string; prompt: string; at: string; next_run: number | null; created_at: number }
export const NAME = /^[a-z0-9][a-z0-9 -]{0,39}$/
export const AT = /^([01]\d|2[0-3]):[0-5]\d$/
const now = () => Math.floor(Date.now() / 1000)

export const get = (name: string) => db.prepare('SELECT * FROM opti_routines WHERE name = ?').get(name) as Routine | undefined
export const all = () => db.prepare('SELECT * FROM opti_routines ORDER BY name').all() as Routine[]

/** `at` left out keeps the routine's time; '' clears it. */
export function save(name: string, prompt: string, at?: string): Routine {
  name = plain(name)
  const keep = at === undefined ? (get(name)?.at ?? '') : at
  if (!NAME.test(name)) throw new Error('routine name: letters, digits, spaces and dashes, up to 40')
  if (!prompt.trim()) throw new Error('routine: say what it should do')
  if (keep && !AT.test(keep)) throw new Error('routine time: HH:MM')
  db.prepare(`INSERT INTO opti_routines (name, prompt, at, next_run, created_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(name) DO UPDATE SET prompt = excluded.prompt, at = excluded.at, next_run = excluded.next_run`)
    .run(name, prompt.trim(), keep, keep ? nextRun('daily', keep, now()) : null, now())
  return get(name)!
}

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9 -]+/g, ' ').replace(/\s+/g, ' ').trim()

export const remove = (name: string) => db.prepare('DELETE FROM opti_routines WHERE name = ?').run(plain(name)).changes > 0

/** The routine the owner named: "morning brief", "run the morning brief", "give me my morning brief". */
export function match(said: string): Routine | null {
  const t = plain(said)
  const stripped = t.replace(/^(?:(?:run|do|start|give me)\s+)?(?:(?:the|my)\s+)?/, '')
  return (t && get(t)) || (stripped && get(stripped)) || null // the exact phrase first: a routine can be called "run club"
}

export const expand = (r: Routine) => `${OWNER} said "${r.name}", which means: ${r.prompt}`

/** Every minute: run each routine whose time has come. next_run moves first, so a slow run never starts twice. */
export async function due(run: (r: Routine) => Promise<void>) {
  for (const r of db.prepare('SELECT * FROM opti_routines WHERE next_run IS NOT NULL AND next_run <= ?').all(now()) as Routine[]) {
    db.prepare('UPDATE opti_routines SET next_run = ? WHERE name = ?').run(nextRun('daily', r.at, now()), r.name)
    await run(r).catch(e => console.error(`routine ${r.name}:`, e))
  }
}

const SEED = 'Morning brief, spoken in under twenty seconds: today\'s calendar (fleet mac calendar today), reminders due today, what the Team roles found overnight (fleet read /api/roles: each role\'s last brief and its open questions), and which agents need me. Then a table card of today\'s events and a status card listing the roles\' open questions.'
if (!config.routines_seeded) { // once: a removed seed stays removed
  db.prepare('INSERT OR IGNORE INTO opti_routines (name, prompt, at, next_run, created_at) VALUES (?, ?, ?, NULL, ?)').run('morning brief', SEED, '', now())
  saveConfig({ routines_seeded: true })
}
