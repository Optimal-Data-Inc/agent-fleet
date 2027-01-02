// ~/.fleet: config (port + access key, shared with the fleet CLI) and the SQLite database.
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const REPO = join(import.meta.dirname, '..', '..')
export const FLEET_DIR = process.env.FLEET_DIR ?? join(homedir(), '.fleet')
export const FLEET_BIN = process.env.FLEET_BIN ?? join(REPO, 'fleet')
mkdirSync(FLEET_DIR, { recursive: true, mode: 0o700 })

export type Config = {
  /** Browser whose login a shared post is retried with when the site refuses an anonymous download (yt-dlp --cookies-from-browser). */
  share_browser?: string
  owner?: string // Settings → Your name: what Opti calls you; read once at startup, so a change waits for a restart
  home_place?: string // Settings → Home place: the city `fleet weather` answers for, "Columbus, Ohio"
  port: number; key: string; cwd?: string; jarvis_warn_pct?: number; jarvis_max_pct?: number // the two pct fields are ignored since Opti; left so old config files still parse
  anthropic_api_key?: string; opti_credit_usd?: number; opti_stop_usd?: number; opti_warned?: string; opti_stopped?: string // ignored since Opti runs on the Claude subscription; left so old config files still parse
  ai_order?: ('claude' | 'codex' | 'cursor')[] // Settings → AI order: who answers the smart features, first to last
  ai_model?: string; voice_engine?: string; voice?: string; voice_speed?: number // ignored since Opti got one voice; left so old config files still parse
  area_folders?: boolean // one folder per note area made once
  areas_moved?: boolean // the areas older builds fixed in code were copied into the areas table once
  current_project?: number // the project Fleet is working in (projects.ts)
  all_projects?: boolean // looking at every project at once (projects.ts)
  current_sub?: number // the sub-project open inside it, if any (projects.ts)
  update_told?: Record<string, string> // tool → the newest version your phone has been told about
  docs_folders?: string[]; docs_skip?: string[] // the Docs tab: folders of notes, and subfolders (names or paths) to leave out
  tests_folder?: string // More → Testers: the folder your test script keeps its runs in (see tests.ts)
  tests_command?: string; tests_at?: string; tests_last_day?: string // the script that starts testers, its nightly time ("HH:MM", empty: off), the day it last started on its own
  opti_started?: string[] // ignored since helpers got a table of their own (helpers.ts); left so old config files still parse
  opti_project?: number // the project Opti's helpers are listed under (projects.ts), made when she starts her first
  routines_seeded?: boolean // Opti's "morning brief" seeded once
  mac_tap_ms?: number; mac_pause_ms?: number; mac_think_ms?: number; mac_silence_ms?: number; mac_followup_ms?: number; mac_wake?: boolean; mac_read?: boolean // Opti.app: tap-vs-hold threshold, hands-free pause, extra wait after a trailing connector, send-anyway ceiling, how long she listens on after a reply, whether "Hey Opti" wakes her, whether she reads drafts and what agents need out loud
}

// Same format and creation rule as config() in the fleet CLI: whoever runs first writes it, readable only by you.
export function readSecret<T>(file: string, make: () => T): T {
  const path = join(FLEET_DIR, file)
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    try {
      writeFileSync(path, JSON.stringify(make()), { mode: 0o600, flag: 'wx' })
    } catch {} // the CLI won the race; read its file
    return JSON.parse(readFileSync(path, 'utf8'))
  }
}

export const config = readSecret<Config>('config.json', () => ({ port: 7878, key: randomBytes(24).toString('hex') }))

const macName = () => { try { return execFileSync('/usr/bin/id', ['-F'], { encoding: 'utf8' }).trim().split(/\s+/)[0] } catch { return '' } }
/** What Opti calls the owner: the name in Settings, else the first name on the Mac account, else its username. */
export const OWNER = config.owner?.trim() || macName() || userInfo().username

/** Save changed settings; the port and key never change from here. */
export function saveConfig(patch: Partial<Config>) {
  Object.assign(config, patch)
  writeFileSync(join(FLEET_DIR, 'config.json'), JSON.stringify(config, null, 2), { mode: 0o600 })
}

// Opti.app reads these every few seconds and when a conversation starts; Settings → "Opti on Mac" edits them.
export const MAC_DEFAULTS = { mac_tap_ms: 300, mac_pause_ms: 2000, mac_think_ms: 8000, mac_silence_ms: 10000, mac_followup_ms: 8000 }
export const macSettings = () => {
  const out = { ...MAC_DEFAULTS, mac_wake: config.mac_wake ?? true, mac_read: config.mac_read ?? true }
  for (const k of Object.keys(MAC_DEFAULTS) as (keyof typeof MAC_DEFAULTS)[]) if (typeof config[k] === 'number') out[k] = config[k]
  return out
}

export const db = new DatabaseSync(join(FLEET_DIR, 'fleet.db'))
db.exec('PRAGMA journal_mode=WAL')
db.exec(readFileSync(join(REPO, 'schema.sql'), 'utf8'))

// Columns added after the first release. The CLI only ever inserts (list, text, created_at), so they live here.
const IDEA_COLUMNS: Record<string, string> = {
  notes: "TEXT NOT NULL DEFAULT ''", position: 'REAL', done_at: 'INTEGER', repeat: 'TEXT', next_due: 'INTEGER',
  agent: 'TEXT', source: 'TEXT', suggestion: 'TEXT', suggestion_conf: 'REAL', priority: 'INTEGER NOT NULL DEFAULT 0', why: 'TEXT', area: 'TEXT', origin: 'TEXT',
}
const have = new Set((db.prepare('PRAGMA table_info(ideas)').all() as { name: string }[]).map(c => c.name))
for (const [col, type] of Object.entries(IDEA_COLUMNS)) if (!have.has(col)) db.exec(`ALTER TABLE ideas ADD COLUMN ${col} ${type}`)
// kind 'checklist': steps stay in order and checked ones stay put; section 'More': tucked into the sidebar's collapsed More group
const listCols = new Set((db.prepare('PRAGMA table_info(lists)').all() as { name: string }[]).map(c => c.name))
if (!listCols.has('kind')) db.exec("ALTER TABLE lists ADD COLUMN kind TEXT NOT NULL DEFAULT 'ideas'")
if (!listCols.has('section')) db.exec('ALTER TABLE lists ADD COLUMN section TEXT')
// the sub-projects a list was made for (ids, JSON): it shows there even when empty
if (!listCols.has('subs')) db.exec("ALTER TABLE lists ADD COLUMN subs TEXT NOT NULL DEFAULT '[]'")
if (!(db.prepare('PRAGMA table_info(paused)').all() as { name: string }[]).some(c => c.name === 'resume_at')) db.exec('ALTER TABLE paused ADD COLUMN resume_at INTEGER')
// voice: a conversation held through Opti.app, which has threads of its own
if (!(db.prepare('PRAGMA table_info(jarvis_threads)').all() as { name: string }[]).some(c => c.name === 'voice')) db.exec('ALTER TABLE jarvis_threads ADD COLUMN voice INTEGER NOT NULL DEFAULT 0')
if (!(db.prepare('PRAGMA table_info(jarvis_threads)').all() as { name: string }[]).some(c => c.name === 'music_paused')) db.exec('ALTER TABLE jarvis_threads ADD COLUMN music_paused INTEGER NOT NULL DEFAULT 0')
/** A copy of the whole database once a day, last 30 kept, in ~/.fleet/backups. `fleet restore` brings ideas back from one. */
export function dailyBackup() {
  const dir = join(FLEET_DIR, 'backups')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, `fleet-${new Date().toLocaleDateString('sv')}.db`) // sv: YYYY-MM-DD in local time
  if (existsSync(file)) return
  db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`)
  for (const old of readdirSync(dir).filter(f => /^fleet-\d{4}-\d\d-\d\d\.db$/.test(f)).sort().slice(0, -30)) unlinkSync(join(dir, old))
}
