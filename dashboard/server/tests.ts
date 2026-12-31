// Test runs: agents that try your product the way a person would. A script of yours starts them (Fleet doesn't) and
// keeps one folder per run inside config.tests_folder: run.json (name, who, list, started, pid, optionally sim, keep,
// night, and for someone who comes back: person (their id), visit (what this visit was) and memory (the path of a .md
// file holding what they remember)), screenshots/, notes.md as it goes and report.md at the end. A folder with night.json (started, pid, then
// testers, fixes, pr) groups the runs that name it as their night; its morning.md is the summary.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { uptime } from 'node:os'

const read = (f: string) => { try { return readFileSync(f, 'utf8') } catch { return '' } }
const json = (f: string): any => { try { return JSON.parse(readFileSync(f, 'utf8')) } catch { return null } }
// a run from before the Mac last started can't be alive: after a restart its pid belongs to some other process
// ponytail: catches restarts only, not pid reuse without one (rare: macOS pids go to 99999); compare ps lstart if that bites
const bootedAt = () => Date.now() / 1000 - uptime()
const alive = (pid: unknown, started: unknown) => {
  try { return typeof pid === 'number' && pid > 1 && Number(started) > bootedAt() && (process.kill(pid, 0), true) } catch { return false }
}
const shotsOf = (dir: string) => { try { return readdirSync(join(dir, 'screenshots')).filter(f => /\.(png|jpe?g)$/i.test(f)).sort() } catch { return [] as string[] } }
const s = (v: unknown) => typeof v === 'string' ? v : ''

/** The first words under a report's "Verdict" heading. */
export function verdict(report: string) {
  const m = /^.*verdict.*$/im.exec(report)
  if (!m) return ''
  const rest = report.slice(m.index + m[0].length).split(/^\s*(?:#{1,4}\s|\d+\.\s+\*\*|---)/m)[0]
  return (m[0].replace(/^.*verdict\**:?\**\s*/i, '') + ' ' + rest).replace(/\s+/g, ' ').trim().slice(0, 400)
}

function run(folder: string, id: string) {
  const dir = join(folder, id), meta = json(join(dir, 'run.json'))
  if (!meta) return null
  const report = read(join(dir, 'report.md')), shots = shotsOf(dir), running = !report && alive(meta.pid, meta.started)
  // what it is on right now: the last heading in its diary
  const doing = running ? (read(join(dir, 'notes.md')).match(/^###\s+(.*)$/gm)?.at(-1) ?? '').replace(/^###\s+/, '') : ''
  return { id, path: dir, name: s(meta.name) || id, who: s(meta.who), list: s(meta.list), sim: s(meta.sim), keep: !!meta.keep, night: s(meta.night),
    person: s(meta.person) || (meta.keep ? s(meta.name).toLowerCase() : ''), visit: s(meta.visit),
    started: Number(meta.started) || 0, running, shots: shots.length, last_shot: shots.at(-1) ?? '', verdict: verdict(report), report: !!report, doing }
}

export function listTests(folder?: string) {
  if (!folder || !existsSync(folder)) return { folder: folder ?? '', runs: [], nights: [] }
  const names = readdirSync(folder)
  const runs = names.map(n => run(folder, n)).filter(r => !!r).sort((a, b) => b.started - a.started).slice(0, 300)
  const nights = names.map(id => {
    const n = json(join(folder, id, 'night.json'))
    return n && { id, started: Number(n.started) || 0, running: n.testers === undefined && alive(n.pid, n.started), testers: Number(n.testers) || 0, fixes: Number(n.fixes) || 0, pr: s(n.pr), summary: read(join(folder, id, 'morning.md')) }
  }).filter(n => !!n).sort((a, b) => b.started - a.started).slice(0, 60)
  return { folder, runs, nights }
}

/** One run in full: its report, its diary and its screenshots' names (the pictures come from /api/files/raw). */
export function testRun(folder: string | undefined, id: string) {
  const r = folder && /^[\w.-]+$/.test(id) && !id.startsWith('.') ? run(folder, id) : null
  return r && { ...r, report_text: read(join(r.path, 'report.md')), notes: read(join(r.path, 'notes.md')), shot_names: shotsOf(r.path) }
}

/** What a returning person remembers: the memory file their newest run names. */
export function testPerson(folder: string | undefined, id: string) {
  const mine = listTests(folder).runs.filter(r => r.person === id)
  const file = mine.map(r => s(json(join(r.path, 'run.json'))?.memory)).find(f => f.endsWith('.md')) ?? ''
  return mine.length ? { id, memory: file ? read(file) : '' } : null
}

// ---------- starting them: config.tests_command is the script that starts a night of testers ----------
// Run with --people it prints who can test, one per line: "name" or "name|a note" (shown under the name). Started, it
// gets TESTERS (comma-separated names) when you picked who, else it picks itself, and NO_FIX=1 to skip any fixing.
// config.tests_at ("HH:MM", empty for off) starts it every night; Fleet's server keeps that schedule.

/** Whether the nightly run is due: at or past today's time, not yet started today, and less than 3 h late (a Mac
 *  asleep at the hour starts it on wake, not the next afternoon). */
export function nightDue(at: string | undefined, lastDay: string | undefined, now = new Date()) {
  const m = /^(\d\d):(\d\d)$/.exec(at ?? '')
  if (!m) return false
  const t = new Date(now); t.setHours(Number(m[1]), Number(m[2]), 0, 0)
  const late = now.getTime() - t.getTime()
  return late >= 0 && late < 3 * 3600_000 && lastDay !== dayOf(now)
}
export const dayOf = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`

/** Testing right now: a night or a run still alive. The script shuts every simulator down, so two at once can't work. */
export const busy = (folder?: string) => { const t = listTests(folder); return t.nights.some(n => n.running) || t.runs.some(r => r.running) }
