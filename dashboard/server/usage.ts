// Subscription limits per provider. Only real numbers: a provider that can't be read shows as unknown.
//   Claude: ~/.fleet/claude-usage.json, written by the statusline script from Claude Code's own rate_limits,
//           plus per-model weekly limits (Fable) read from `claude -p /usage` into claude-model-usage.json.
//   Codex:  the newest rollout log's token_count event (rate_limits.primary = 5 h, secondary = weekly).
//   Copilot: `gh api copilot_internal/user` (premium requests / AI credits), or the "Plan: 3/200 (1% used)" counter
//            Copilot prints, remembered from the last screen that showed it.
import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { glob } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { FLEET_DIR } from './store.ts'

// pace: % of the window elapsed, i.e. where usage would be if spread evenly. today: points used since local midnight.
// budget: points to spend today to land on 100% at the reset.
export type Window = { label: string; pct: number; resets_at: number | null; pace?: number; today?: number; budget?: number }
export type Usage = { tool: string; windows: Window[]; updated: number | null; note?: string }

const json = (path: string) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

// a window whose reset time has passed is back to zero, even if nothing has refreshed the number yet
const win = (label: string, pct: unknown, resets: unknown): Window | null => {
  if (typeof pct !== 'number') return null
  const r = typeof resets === 'number' ? resets : null
  return { label, pct: r && r * 1000 < Date.now() ? 0 : Math.round(pct), resets_at: r }
}

// even-pace mark, use since the day's first reading (`start`, null = none yet today), and today's budget
function paceWeek(week: Window, start: number | null) {
  if (!week.resets_at) return
  const DAY = 86_400_000, reset = week.resets_at * 1000, left = reset - Date.now()
  week.pace = left > 0 ? Math.round(100 - (100 * left) / (7 * DAY)) : 0
  const s = start === null ? week.pct : Math.min(Math.round(start), week.pct)
  week.today = week.pct - s
  // today's budget: what was left this morning, split over the days left counting today (the reset day partially),
  // so over- or under-use earlier in the week moves it. Fixed for the day; never more than what's left.
  const days = (reset - Math.max(new Date().setHours(0, 0, 0, 0), reset - 7 * DAY)) / DAY
  week.budget = left > 0 ? Math.round(Math.min(100 - s, (100 - s) / days)) : Math.round(100 / 7)
}

const today = () => new Date().toLocaleDateString('sv') // local date, same as `date +%F`

// ---------- per-model weekly limits (e.g. Fable), which only `/usage` shows ----------
// The status line's rate_limits only carry the 5-hour and all-models weekly windows, so run `claude -p /usage`
// every few minutes (no tokens spent, ~1 s) and keep each "Current week (<model>)" line with its own day start.
type ModelWeek = { pct: number; resets_at: number | null; day: { date: string; start: number } }
const MODEL_FILE = join(FLEET_DIR, 'claude-model-usage.json')
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

// "Nov 25 at 9pm" / "Dec 1 at 10:30am" in local time; the year is whichever puts it within the coming week
export function parseReset(text: string, now = new Date()): number | null {
  const m = text.match(/(\w{3}) (\d{1,2}) at (\d{1,2})(?::(\d{2}))?\s*(am|pm)/i)
  const mon = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1
  if (!m || mon < 0) return null
  const d = new Date(now.getFullYear(), mon, Number(m[2]), (Number(m[3]) % 12) + (m[5].toLowerCase() === 'pm' ? 12 : 0), Number(m[4] ?? 0))
  if (d.getTime() < now.getTime() - 86_400_000) d.setFullYear(d.getFullYear() + 1)
  return d.getTime() / 1000
}

export function noteUsageText(text: string) {
  const prev: Record<string, ModelWeek> = json(MODEL_FILE)?.models ?? {}
  const models: Record<string, ModelWeek> = {}
  for (const m of text.matchAll(/Current week \(([^)]+)\): (\d+)% used(?: · resets ([^(\n]+))?/g)) {
    if (m[1] === 'all models') continue // the status line already reports this one
    const pct = Number(m[2]), p = prev[m[1]]
    // first reading of the day is the baseline; dropping below it (mid-day reset, or a dip) lowers it, never zeroes it
    const day = p?.day.date === today() ? { date: p.day.date, start: Math.min(pct, p.day.start) } : { date: today(), start: pct }
    models[m[1]] = { pct, resets_at: m[3] ? parseReset(m[3]) : null, day }
  }
  if (Object.keys(models).length) writeFileSync(MODEL_FILE, JSON.stringify({ models, at: Date.now() }))
}

// Run a free status command in the background at most every 5 minutes; its reading lands on the next poll.
const lastRun = new Map<string, number>()
function inBackground(cmd: string, args: string[], cwd: string, onOut: (out: string) => void) {
  if (process.env.VITEST || Date.now() - (lastRun.get(cmd) ?? 0) < 5 * 60_000) return
  lastRun.set(cmd, Date.now())
  execFile(cmd, args, { cwd, timeout: 30_000 }, (_err, out) => { try { if (out) onOut(out) } catch {} }).stdin?.end()
}

function refreshModelWeeks() {
  const cwd = join(FLEET_DIR, 'ai')
  mkdirSync(cwd, { recursive: true })
  inBackground('claude', ['-p', '/usage', '--no-session-persistence', '--setting-sources', 'project'], cwd, noteUsageText)
}

// a model week without a reset time of its own is assumed to reset with the main week
function modelWeeks(weekReset: number | null): Window[] {
  refreshModelWeeks()
  const d = json(MODEL_FILE)
  return Object.entries<ModelWeek>(d?.models ?? {}).map(([name, m]) => {
    const w = win(`${name} · Week`, m.pct, m.resets_at ?? weekReset)!
    paceWeek(w, m.day.date === today() ? m.day.start : null)
    return w
  })
}

function claude(): Usage {
  const d = json(join(FLEET_DIR, 'claude-usage.json'))
  const rl = d?.rate_limits
  const week = win('Week', rl?.seven_day?.used_percentage, rl?.seven_day?.resets_at)
  // day.start: the weekly % at the status line's first reading today; none yet = now
  if (week) paceWeek(week, d.day?.date === today() ? d.day.start : null)
  // a passed (stale) reset would zero the model's percentage, so only lend a future one
  const weekReset = week?.resets_at && week.resets_at * 1000 > Date.now() ? week.resets_at : null
  const windows = [win('5 hours', rl?.five_hour?.used_percentage, rl?.five_hour?.resets_at), week, ...modelWeeks(weekReset)].filter(Boolean) as Window[]
  return { tool: 'claude', windows, updated: d?.at ? d.at * 1000 : null, note: windows.length ? undefined : 'shows up after Claude Code runs once' }
}

let codexCache: { file: string; size: number; usage: Usage } | null = null

async function codex(): Promise<Usage> {
  const files: [string, number][] = []
  for await (const f of glob(join(homedir(), '.codex', 'sessions', '*', '*', '*', 'rollout-*.jsonl'))) files.push([f, statSync(f).mtimeMs])
  if (!files.length) return { tool: 'codex', windows: [], updated: null, note: 'no Codex sessions yet' }
  files.sort((a, b) => b[1] - a[1])
  const [newest, newestM] = files[0]
  const size = statSync(newest).size
  if (codexCache?.file === newest && codexCache.size === size) return codexCache.usage
  // Once the limit is hit Codex keeps logging rate_limits with primary/secondary null, so walk back
  // (into older sessions if need be) to the last entry that has real windows.
  let rl: any = null
  find: for (const [f] of files.slice(0, 20)) {
    for (const line of readFileSync(f, 'utf8').split('\n').reverse()) {
      if (!line.includes('"rate_limits"')) continue
      try {
        const r = JSON.parse(line).payload?.rate_limits
        if (r?.primary || r?.secondary) { rl = r; break find }
      } catch {}
    }
  }
  const usage: Usage = {
    tool: 'codex', updated: newestM,
    windows: [win('5 hours', rl?.primary?.used_percent, rl?.primary?.resets_at), win('Week', rl?.secondary?.used_percent, rl?.secondary?.resets_at)]
      .filter(Boolean) as Window[],
  }
  codexCache = { file: newest, size, usage }
  return usage
}

const COPILOT_FILE = join(FLEET_DIR, 'copilot-usage.json')

/** Called with every Copilot screen the poller reads. */
export function noteCopilotScreen(screen: string) {
  const m = screen.match(/Plan: (\d+)\/(\d+) \((\d+)% used\)/)
  if (!m) return
  const prev = json(COPILOT_FILE)
  if (prev?.used === Number(m[1]) && prev?.total === Number(m[2])) return
  writeFileSync(COPILOT_FILE, JSON.stringify({ used: Number(m[1]), total: Number(m[2]), at: Date.now() }))
}

// GitHub's own quota endpoint through the signed-in gh CLI: free, and works before any Copilot session has run
export function noteCopilotQuota(out: string) {
  const d = JSON.parse(out), q = d.quota_snapshots?.premium_interactions
  if (!q || q.unlimited || !q.entitlement) return
  const resets = d.quota_reset_date ? Date.parse(`${d.quota_reset_date}T00:00:00Z`) / 1000 : null
  writeFileSync(COPILOT_FILE, JSON.stringify({ used: q.entitlement - q.remaining, total: q.entitlement, resets_at: resets, at: Date.now() }))
}

function copilot(): Usage {
  inBackground('gh', ['api', 'copilot_internal/user'], FLEET_DIR, noteCopilotQuota)
  const d = json(COPILOT_FILE)
  if (!d) return { tool: 'copilot', windows: [], updated: null, note: 'shows up after a Copilot session' }
  return { tool: 'copilot', updated: d.at, windows: [{ label: `Month · ${d.used}/${d.total}`, pct: Math.round((100 * d.used) / d.total), resets_at: d.resets_at ?? null }] }
}

export async function usage(): Promise<Usage[]> {
  return [claude(), await codex(), copilot(),
    { tool: 'cursor', windows: [], updated: null, note: "Cursor doesn't expose its limits" },
    { tool: 'agy', windows: [], updated: null, note: "Antigravity doesn't expose its limits" }]
}

// ---------- how much of the weekly Claude limit the dashboard's own AI uses ----------
// Claude reports the weekly window as a percentage, not dollars. So: add up what every Claude Code session
// cost this window (API-equivalent, from the transcripts' token counts), add the dashboard's one-shot calls
// (which leave no transcript), and give Opti its proportional share of the weekly percentage.

// $ per million tokens: input, output, cache read (cache writes are 1.25x input)
const PRICES: [RegExp, number, number, number][] = [
  [/fable|mythos/, 10, 50, 0.25], [/opus-5-5/, 4, 20, 0.2], [/opus/, 5, 25, 0.5],
  [/sonnet/, 2, 10, 0.2], [/haiku-5-5/, 0.1, 0.5, 0.01], [/haiku/, 1, 5, 0.1],
]

function messageCost(model: string, u: any) {
  const [, input, output, read] = PRICES.find(([re]) => re.test(model)) ?? PRICES[3]
  return ((u.input_tokens ?? 0) * input + (u.output_tokens ?? 0) * output + (u.cache_read_input_tokens ?? 0) * read
    + (u.cache_creation_input_tokens ?? 0) * input * 1.25) / 1e6
}

type FileCost = { offset: number; msgs: Map<string, { at: number; cost: number }> }
const fileCosts = new Map<string, FileCost>()

// one scan at a time: scans share each file's read position
let scanning: Promise<unknown> = Promise.resolve()
const transcriptCost = (sinceS: number) => { const r = scanning.then(() => scanTranscripts(sinceS)); scanning = r.catch(() => 0); return r }

async function scanTranscripts(sinceS: number) {
  const { open } = await import('node:fs/promises')
  let total = 0
  const files: string[] = []
  for (const pattern of ['*/*.jsonl', '*/*/subagents/*.jsonl'])
    for await (const f of glob(join(homedir(), '.claude', 'projects', pattern))) files.push(f)
  for (const f of files) {
    let st
    try { st = statSync(f) } catch { continue }
    if (st.mtimeMs / 1000 < sinceS) continue
    const fc = fileCosts.get(f) ?? { offset: 0, msgs: new Map() }
    if (st.size > fc.offset) {
      // read only what was appended since last time, in 64 MB pieces (one read can't pass 2 GB, and some logs are bigger)
      const fh = await open(f, 'r')
      const buf = Buffer.alloc(Math.min(st.size - fc.offset, 64 << 20))
      while (fc.offset < st.size) {
        const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, st.size - fc.offset), fc.offset)
        const end = buf.subarray(0, bytesRead).lastIndexOf(10) + 1
        // ponytail: a single line longer than 64 MB is skipped; it's never a usage line in practice
        if (!end) { if (bytesRead < buf.length) break; fc.offset += bytesRead; continue }
        for (const line of buf.toString('utf8', 0, end).split('\n')) {
          if (!line.includes('"usage"')) continue
          try {
            const d = JSON.parse(line)
            const m = d.message
            if (d.type !== 'assistant' || !m?.usage) continue
            // one reply is logged once per content block with the same usage: count it once
            fc.msgs.set(m.id ?? d.uuid, { at: Date.parse(d.timestamp) / 1000, cost: messageCost(String(m.model ?? ''), m.usage) })
          } catch {}
        }
        fc.offset += end
      }
      await fh.close()
      fileCosts.set(f, fc)
    }
    for (const { at, cost } of fc.msgs.values()) if (at >= sinceS) total += cost
  }
  return total
}

export type AiBudget = { weekly_pct: number | null; jarvis_pct: number; ai_pct: number; jarvis_usd: number; ai_usd: number; claude_usd: number; warn_pct: number; max_pct: number; since: number }

export async function aiBudget(warnPct = 5, maxPct = 10): Promise<AiBudget> {
  const claudeUsage = json(join(FLEET_DIR, 'claude-usage.json'))?.rate_limits?.seven_day
  const resets = typeof claudeUsage?.resets_at === 'number' ? claudeUsage.resets_at : null
  const since = resets && resets * 1000 > Date.now() ? resets - 7 * 86400 : Math.floor(Date.now() / 1000) - 7 * 86400
  const { db } = await import('./store.ts')
  const sum = (where: string) => (db.prepare(`SELECT coalesce(sum(cost_usd), 0) AS c FROM ai_usage WHERE at >= ? ${where}`).get(since) as { c: number }).c
  const jarvis = sum("AND feature = 'jarvis'")
  const ai = sum('')
  const oneShot = sum('AND persisted = 0') // these leave no transcript, so add them to the total
  const claude = (await transcriptCost(since)) + oneShot
  const weekly = typeof claudeUsage?.used_percentage === 'number' ? claudeUsage.used_percentage : null
  const share = (x: number) => (weekly !== null && claude > 0 ? (weekly * x) / claude : 0)
  return { weekly_pct: weekly, jarvis_pct: share(jarvis), ai_pct: share(ai), jarvis_usd: jarvis, ai_usd: ai, claude_usd: claude, warn_pct: warnPct, max_pct: maxPct, since }
}
