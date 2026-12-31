// Projects: a folder on this Mac that owns its lists, agent folders and team. Fleet works in one at a time
// (config.current_project). An install that already had a home folder gets one project made from it, owning everything.
import { mkdirSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import { config, db, FLEET_DIR, saveConfig } from './store.ts'

export type Project = { id: number; name: string; folder: string; color: string; position: number; settings: string }
const OWNED = ['lists', 'ideas', 'folders', 'roles', 'areas'] // tables whose rows belong to one project
const SETTINGS = ['docs_folders', 'docs_skip', 'tests_folder', 'tests_command'] as const

export const all = () => db.prepare('SELECT id, name, folder, color, position, settings FROM projects ORDER BY position, id').all() as Project[]
/** Looking at every project at once. The one open before it stays current: new agents and lists still belong somewhere. */
export const everything = () => config.all_projects === true
export const useAll = () => saveConfig({ all_projects: true, current_sub: undefined })
export const current = () => all().find(p => p.id === config.current_project) ?? null
const inside = (path: string, folder: string) => path === folder || path.startsWith(folder + sep)
/** The project whose folder holds this path (the deepest one when projects nest), or null. */
export const forFolder = (path: string) =>
  all().filter(p => inside(path, p.folder)).sort((a, b) => b.folder.length - a.folder.length)[0] ?? null

// ---------- sub-projects ----------
// A part of a project you can open on its own: a view of the project, so nothing moves. Its notes are the ones with its
// areas, its agents the ones in those areas' agent folders or running in its code folder. The project itself shows it all.

export type Sub = { id: number; project_id: number; name: string; folder: string; color: string; areas: string[] }
export const subs = (): Sub[] => {
  const name = new Map((db.prepare('SELECT id, name FROM areas').all() as { id: number; name: string }[]).map(a => [a.id, a.name]))
  return (db.prepare('SELECT * FROM subprojects ORDER BY id').all() as (Omit<Sub, 'areas'> & { areas: string })[])
    .map(s => ({ ...s, areas: (JSON.parse(s.areas) as number[]).flatMap(id => name.get(id) ?? []) }))
}
/** The sub-project a note is in, if any. */
export const subOf = (n: { project_id: number | null; area: string | null }) => subs().find(s => s.project_id === n.project_id && s.areas.includes(n.area ?? ''))
/** Where a note is, as one word: "sub:3" (its area is that part's) or its project's id. */
export function placer() {
  const every = subs()
  return (n: { project_id: number | null; area: string | null }) => {
    const s = n.area && every.find(s => s.project_id === n.project_id && s.areas.includes(n.area!))
    return s ? `sub:${s.id}` : String(n.project_id)
  }
}
/** Every project and part of one, in the order the menu shows them. */
export const spots = () => all().flatMap(p => [{ place: String(p.id), name: p.name, color: p.color, project: p.id, sub: null as Sub | null },
  ...subs().filter(s => s.project_id === p.id).map(s => ({ place: `sub:${s.id}`, name: s.name, color: s.color, project: p.id, sub: s as Sub | null }))])
/** Each gets a color of its own, once, so you can tell them apart side by side. */
const PALETTE = ['#0a84ff', '#30d158', '#ffcc00', '#bf5af2', '#ff9f0a', '#ff375f', '#00c7be', '#5e5ce6', '#ac8e68', '#64d2ff']
function paint() {
  for (const s of spots()) {
    if (s.color && s.color !== '#8e8e93') continue
    const used = new Set(spots().map(x => x.color)), color = PALETTE.find(c => !used.has(c)) ?? PALETTE[s.project % PALETTE.length]
    db.prepare(`UPDATE ${s.sub ? 'subprojects' : 'projects'} SET color = ? WHERE id = ?`).run(color, s.sub?.id ?? s.project)
  }
}
/** The sub-project that is open, or null for the whole project. */
export const sub = () => (config.current_sub ? subs().find(s => s.id === config.current_sub && s.project_id === config.current_project) ?? null : null)

export function addSub(project: number, name: string, areaNames: string[], folder: string) {
  name = name.trim()
  if (!all().some(p => p.id === project)) throw new Error('no such project')
  if (!name) throw new Error('name: 1-60 characters')
  if (!isAbsolute(folder) || !isDir(folder)) throw new Error(`no such folder: ${folder}`)
  const ids = areaNames.map(a => (db.prepare('SELECT id FROM areas WHERE project_id = ? AND name = ?').get(project, a) as { id: number } | undefined)?.id ?? (() => { throw new Error(`no area called ${a}`) })())
  if (!ids.length) throw new Error('areas: at least one, the first is given to notes you add there')
  if (subs().some(s => s.project_id === project && s.name === name)) throw new Error('there is already a sub-project by that name')
  const id = Number(db.prepare('INSERT INTO subprojects (project_id, name, areas, folder) VALUES (?, ?, ?, ?)').run(project, name, JSON.stringify(ids), folder.replace(/\/+$/, '')).lastInsertRowid)
  paint()
  return id
}
/** Only the view goes: its notes and agents stay in the project. */
export function removeSub(id: number) {
  if (config.current_sub === id) saveConfig({ current_sub: undefined })
  db.prepare('DELETE FROM agent_places WHERE place = ?').run(`sub:${id}`) // sqlite can hand the id to a later one
  db.prepare('DELETE FROM subprojects WHERE id = ?').run(id)
}

type Placed = { cwd: string; folder_id?: number | null; place?: string | null }
type Spot = { project: Project; sub: Sub | null }
/** What a place ("2" or "sub:3") stands for, or null when it is gone. */
export function spotAt(place: string | null | undefined): Spot | null {
  const s = place?.startsWith('sub:') ? subs().find(x => `sub:${x.id}` === place) ?? null : null
  const project = all().find(p => (s ? p.id === s.project_id : String(p.id) === place))
  return project ? { project, sub: s } : null
}
/** The places you moved agents to, by agent key ("sid:…", or "name:…" until its conversation has an id). */
export const agentPlaces = () => new Map((db.prepare('SELECT key, place FROM agent_places').all() as { key: string; place: string }[]).map(r => [r.key, r.place]))
export function placeAgent(key: string, place: string | null) {
  if (place === null) db.prepare('DELETE FROM agent_places WHERE key = ?').run(key)
  else db.prepare('INSERT INTO agent_places (key, place) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET place = excluded.place').run(key, place)
}
/** The place an agent folder stands for: the one its area belongs to. Null for a folder that is no area. */
export function folderPlace(id: number | null | undefined): string | null {
  const f = db.prepare('SELECT f.project_id, f.name AS area FROM folders f JOIN areas a ON a.name = f.name AND a.project_id IS f.project_id WHERE f.id = ?').get(id ?? 0) as { project_id: number; area: string } | undefined
  return f ? placer()(f) : null
}
/** Move agents to a project or a part of one, all or none. The folder one was in goes, unless it belongs there. */
export function moveAgents(keys: string[], place: string) {
  if (!keys.length || !keys.every(k => /^(sid|name):[\w.-]{1,80}$/.test(k))) throw new Error('no such agent')
  if (!spotAt(place)) throw new Error('no such project')
  for (const key of keys) {
    placeAgent(key, place)
    const at = db.prepare('SELECT folder_id FROM placements WHERE key = ?').get(key) as { folder_id: number } | undefined
    if (at && folderPlace(at.folder_id) !== place) db.prepare('DELETE FROM placements WHERE key = ?').run(key)
  }
}
/** The project Opti's own helpers are listed under, made when it is first needed. Only a place to see them: each works in
 *  whatever folder its job needs. */
export function optiPlace(): string {
  if (!all().some(p => p.id === config.opti_project)) {
    const folder = join(FLEET_DIR, 'opti')
    mkdirSync(folder, { recursive: true })
    const id = all().find(p => p.folder === folder)?.id ?? add('Opti', folder)
    db.prepare('UPDATE projects SET settings = ? WHERE id = ?').run('{"docs_folders":[]}', id) // it has no notes to show under Docs
    saveConfig({ opti_project: id })
  }
  return String(config.opti_project)
}
/** What an agent started at the top of a project is told about the part it is for. */
export const about = (s: Spot) => (s.sub ? `This agent was started in Fleet for ${s.sub.name}, a part of the ${s.project.name} project. `
  + `The code for ${s.sub.name} is in ${s.sub.folder}. Before working there, read that folder's own agent instructions (AGENTS.md or CLAUDE.md) and docs, if it has them. `
  + `You start in ${s.project.folder} so that the whole project's rules, docs and tools are there to use when the work needs them.` : '')

/** Which project and sub-project agents are in: where you moved one decides, then the folder you put it in, then where it runs. */
function places() {
  const every = subs(), areaNames = new Set((db.prepare('SELECT name FROM areas').all() as { name: string }[]).map(a => a.name))
  const folders = new Map((db.prepare('SELECT id, name FROM folders').all() as { id: number; name: string }[]).map(f => [f.id, f.name]))
  return (a: Placed) => {
    const picked = a.place ? spotAt(a.place) : null
    if (picked) return { project: picked.project.id as number | null, sub: picked.sub }
    const named = folders.get(a.folder_id ?? 0), byCode = every.find(s => inside(a.cwd, s.folder)) ?? null
    const at = forFolder(a.cwd)?.id ?? byCode?.project_id ?? null // a sub-project's code can sit outside its project's folder
    const byFolder = named && areaNames.has(named) ? every.find(s => s.project_id === at && s.areas.includes(named)) ?? null : byCode
    return { project: at, sub: byFolder }
  }
}
const visible = (at: { project: number | null; sub: Sub | null }, open: Sub | null) =>
  everything() || (open ? at.sub?.id === open.id : at.project === null || at.project === config.current_project)

/** The agents to show while you work in a project: its own, the ones in no project, and any other agent that needs you (so
 *  nothing waits on you unseen; Opti tells you about her helpers). In a sub-project, only that one's; with every project open, all of them, each labelled. `project` is a label: where it is, when that isn't plain; `place` is where it is, always ("" for no project). */
export function shown<A extends Placed & { status: string; helper?: boolean }>(agents: A[]) {
  const place = places(), open = sub(), every = everything(), projectOf = new Map(all().map(p => [p.id, p]))
  return agents.map(a => ({ a, at: place(a) })).filter(({ a, at }) => visible(at, open) || (a.status === 'needs_you' && !a.helper))
    .map(({ a, at }) => {
      const p = at.sub && at.sub.id !== open?.id ? at.sub : at.project !== null && (every || !visible(at, open)) ? projectOf.get(at.project) : null
      return { ...a, place: at.sub ? `sub:${at.sub.id}` : String(at.project ?? ''), project: p?.name ?? null, project_color: p?.color ?? null }
    })
}

/** Paused agents while you work in a project: its own and the ones in no project; in a sub-project, only that one's. */
export function mine<P extends Placed>(paused: P[]) {
  const place = places(), open = sub()
  return paused.filter(p => visible(place(p), open))
}

/** The Docs folders, narrowed to the open sub-project: the ones inside its code folder, else that folder. */
export function docs(): { folders: string[]; skip: string[] } {
  if (everything()) { // each project's own Docs settings; the open one's are in the config
    const each = all().map(p => (p.id === config.current_project ? config : JSON.parse(p.settings || '{}') as typeof config)).map((c, n) => ({ folders: c.docs_folders ?? [all()[n].folder], skip: c.docs_skip ?? [] }))
    return { folders: [...new Set(each.flatMap(e => e.folders))], skip: [...new Set(each.flatMap(e => e.skip))] }
  }
  const open = sub(), folders = config.docs_folders ?? [], skip = config.docs_skip ?? []
  if (!open) return { folders, skip }
  const own = folders.filter(f => inside(f, open.folder))
  if (own.length) return { folders: own, skip }
  // skipped paths are written from the Docs folder's root: rewrite the ones below this sub-project
  const under = folders.filter(f => inside(open.folder, f)).map(f => relative(f, open.folder) + '/')
  return { folders: [open.folder], skip: skip.map(s => { const u = under.find(x => s.startsWith(x)); return u ? s.slice(u.length) : s }) }
}

/** Safe to run at every start: adds what is missing and never moves a row that already has a project. */
export function ensure() {
  for (const t of OWNED) {
    if (!(db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).some(c => c.name === 'project_id')) db.exec(`ALTER TABLE ${t} ADD COLUMN project_id INTEGER`)
  }
  // a list's name is unique in its project, not across them: an older table has to be rebuilt to drop the old rule
  const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'lists'").get() as { sql: string }).sql
  if (/name TEXT NOT NULL UNIQUE/.test(sql)) {
    db.exec(`BEGIN; ${sql.replace(/CREATE TABLE "?lists"?/, 'CREATE TABLE lists_new').replace('name TEXT NOT NULL UNIQUE', 'name TEXT NOT NULL')};
      INSERT INTO lists_new SELECT * FROM lists; DROP TABLE lists; ALTER TABLE lists_new RENAME TO lists; COMMIT`)
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS lists_project_name ON lists (coalesce(project_id, 0), name)')
  if (!all().length && config.cwd) {
    const settings = Object.fromEntries(SETTINGS.filter(k => config[k] !== undefined).map(k => [k, config[k]]))
    db.prepare('INSERT INTO projects (name, folder, settings, created_at) VALUES (?, ?, ?, ?)')
      .run(basename(config.cwd) || config.cwd, config.cwd, JSON.stringify(settings), Math.floor(Date.now() / 1000))
  }
  const first = all().find(p => p.id !== config.opti_project)
  if (first && !current()) saveConfig({ current_project: first.id })
  here()
  // areas were a fixed list in code: an install whose notes used them keeps them, as the areas of its first project
  if (!config.areas_moved) {
    if (db.prepare('SELECT 1 FROM ideas WHERE area IS NOT NULL').get()) {
      const add = db.prepare('INSERT OR IGNORE INTO areas (project_id, name, color, position) VALUES (?, ?, ?, ?)')
      OLD_AREAS.forEach(([name, color], i) => add.run(first?.id ?? null, name, color, i))
    }
    saveConfig({ areas_moved: true })
  }
  if (!(db.prepare('PRAGMA table_info(subprojects)').all() as { name: string }[]).some(c => c.name === 'color')) db.exec("ALTER TABLE subprojects ADD COLUMN color TEXT NOT NULL DEFAULT ''")
  paint()
  inboxes()
  // notes jotted into a list that doesn't exist yet (fleet idea -l NewList) get that list
  db.exec('INSERT OR IGNORE INTO lists (name, position, project_id) SELECT DISTINCT list, 100, project_id FROM ideas')
}

const OLD_AREAS = [['Shopping · Search', '#0a84ff'], ['Shopping · Data', '#5e5ce6'], ['Shopping · Features', '#64d2ff'], ['Growth', '#30d158'], ['Brand & Design', '#ff375f'],
  ['Company', '#ff9f0a'], ['Fleet', '#ffd60a'], ['Setup', '#8e8e93'], ['Personal', '#bf5af2'], ['Other ventures', '#ac8e68']]

// ---------- areas ----------

export type Area = { id: number; name: string; color: string; project_id: number | null }
/** The area tags of the project you are in. */
export const areas = (project = here()) => db.prepare('SELECT id, name, color, project_id FROM areas WHERE project_id IS ? ORDER BY position, id').all(project) as Area[]

export function addArea(name: string, color = '#8e8e93') {
  name = name.trim()
  if (!name || name.includes(',')) throw new Error('area name: 1-40 characters, no comma')
  if (areas().some(a => a.name === name)) throw new Error('there is already an area by that name')
  const pos = (db.prepare('SELECT coalesce(max(position), 0) + 1 AS p FROM areas').get() as { p: number }).p
  const id = Number(db.prepare('INSERT INTO areas (project_id, name, color, position) VALUES (?, ?, ?, ?)').run(here(), name, color, pos).lastInsertRowid)
  const open = sub() // made inside a sub-project: it is that one's
  if (open) db.prepare("UPDATE subprojects SET areas = json_insert(areas, '$[#]', ?) WHERE id = ?").run(id, open.id)
  return id
}

/** The areas to pick from: in a sub-project, only its own. */
export const areasHere = () => { const s = sub(); return everything() ? all().flatMap(p => areas(p.id)) : s ? areas().filter(a => s.areas.includes(a.name)) : areas() }

/** A new name follows onto the notes, the agent folder and the team roles that carry the old one. */
export function updateArea(id: number, patch: { name?: string; color?: string }) {
  const a = areas().find(x => x.id === id)
  if (!a) throw new Error('no such area')
  const name = patch.name?.trim()
  if (name && name !== a.name) {
    if (name.includes(',') || areas().some(x => x.name === name)) throw new Error('area name: not one already used, no comma')
    db.prepare('UPDATE areas SET name = ? WHERE id = ?').run(name, id)
    db.prepare('UPDATE ideas SET area = ? WHERE area = ? AND project_id IS ?').run(name, a.name, here())
    db.prepare('UPDATE folders SET name = ? WHERE name = ? AND project_id IS ?').run(name, a.name, here())
    for (const r of db.prepare('SELECT rowid AS id, areas FROM roles WHERE project_id IS ?').all(here()) as { id: number; areas: string }[]) {
      const next = r.areas.split(',').map(x => (x.trim() === a.name ? name : x)).join(',')
      if (next !== r.areas) db.prepare('UPDATE roles SET areas = ? WHERE rowid = ?').run(next, r.id)
    }
  }
  if (patch.color) db.prepare('UPDATE areas SET color = ? WHERE id = ?').run(patch.color, id)
}

/** The notes stay; they just lose the tag. */
export function removeArea(id: number) {
  const a = areas().find(x => x.id === id)
  if (!a) return
  const owner = subs().find(s => s.project_id === here() && s.areas.length === 1 && s.areas[0] === a.name)
  if (owner) throw new Error(`${a.name} is the only area ${owner.name} has, so its notes would leave it`)
  db.prepare('UPDATE ideas SET area = NULL WHERE area = ? AND project_id IS ?').run(a.name, here())
  db.prepare('DELETE FROM areas WHERE id = ?').run(id)
}

/** Every project has its own Brain Dump: the inbox its quick notes land in. */
const inboxes = () => db.exec("INSERT OR IGNORE INTO lists (name, color, position, project_id) SELECT 'Brain Dump', '#8e8e93', -1, id FROM projects")

/** The project Fleet is working in (null before there is one). Rows made without a project (the CLI's
 *  `fleet idea -l NewList`, an older build) join it first, so a filter on this never hides them. */
export function here(): number | null {
  const id = config.current_project ?? null
  if (id === null) return id
  for (const t of OWNED) db.prepare(`UPDATE OR IGNORE ${t} SET project_id = ? WHERE project_id IS NULL`).run(id)
  db.exec('DELETE FROM lists WHERE project_id IS NULL') // only a name this project already has is left: its notes joined that list above
  return id
}

const settingsNow = () => JSON.stringify(Object.fromEntries(SETTINGS.filter(k => config[k] !== undefined).map(k => [k, config[k]])))

/** Work in another project: its folder becomes the home folder (Opti's is only a list, so looking at it moves nothing), and its Docs and Testers settings load.
 *  What Settings changed while in the old one is kept on the old one first. */
export function use(id: number) {
  const next = all().find(p => p.id === id)
  if (!next) throw new Error('no such project')
  const was = current()
  if (was && was.id !== id && was.id !== config.opti_project) db.prepare('UPDATE projects SET settings = ?, folder = ? WHERE id = ?').run(settingsNow(), config.cwd ?? was.folder, was.id)
  const s = JSON.parse(next.settings || '{}')
  saveConfig({ current_project: id, current_sub: undefined, all_projects: undefined, cwd: id === config.opti_project ? config.cwd : next.folder, ...Object.fromEntries(SETTINGS.map(k => [k, s[k]])) })
}

/** Open one part of a project (and that project, when another was open). */
export function useSub(id: number) {
  const s = subs().find(x => x.id === id)
  if (!s) throw new Error('no such sub-project')
  if (s.project_id !== config.current_project) use(s.project_id)
  saveConfig({ current_sub: id, all_projects: undefined })
}

/** A new project from a folder on this Mac. It starts with an empty Brain Dump and nothing else. */
const isDir = (p: string) => !!statSync(p, { throwIfNoEntry: false })?.isDirectory()
const kids = (p: string) => { try { return readdirSync(p) } catch { return [] } }

/** A bare name: the folder called that in the usual places (or one level inside them), else a new one in ~/Projects. */
function named(name: string) {
  const spots = ['Projects', 'Developer', 'Desktop', 'Documents', 'code', 'src'].map(d => join(homedir(), d))
  for (const dir of [homedir(), ...spots, ...spots.flatMap(s => kids(s).map(k => join(s, k)))]) {
    const hit = kids(dir).find(k => k.toLowerCase() === name.toLowerCase())
    if (hit && isDir(join(dir, hit))) return join(dir, hit)
  }
  const made = join(homedir(), 'Projects', name)
  mkdirSync(made, { recursive: true })
  return made
}

export function add(name: string, folder: string) {
  folder = folder.trim().replace(/\/+$/, '')
  if (folder && !/[\/\\]/.test(folder) && !folder.startsWith('.')) { name ||= folder; folder = named(folder) }
  if (!isAbsolute(folder) || !isDir(folder)) throw new Error('folder: a name, or the full path of a folder on this Mac')
  if (all().some(p => p.folder === folder)) throw new Error('that folder is already a project')
  const pos = (db.prepare('SELECT coalesce(max(position), 0) + 1 AS p FROM projects').get() as { p: number }).p
  const id = Number(db.prepare('INSERT INTO projects (name, folder, position, settings, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(name.trim() || basename(folder), folder, pos, '{}', Math.floor(Date.now() / 1000)).lastInsertRowid)
  inboxes()
  paint()
  return id
}

/** Only a project that owns nothing can go: one added by mistake. */
export function remove(id: number) {
  if (id === config.current_project) throw new Error('switch to another project first')
  for (const t of OWNED) {
    const mine = t === 'lists' ? " AND name != 'Brain Dump'" : '' // its own empty inbox goes with it
    if ((db.prepare(`SELECT count(*) AS n FROM ${t} WHERE project_id = ?${mine}`).get(id) as { n: number }).n) throw new Error(`this project still has ${t}`)
  }
  db.prepare('DELETE FROM lists WHERE project_id = ?').run(id)
  db.prepare("DELETE FROM agent_places WHERE place = ? OR place IN (SELECT 'sub:' || id FROM subprojects WHERE project_id = ?)").run(String(id), id)
  db.prepare('DELETE FROM subprojects WHERE project_id = ?').run(id)
  db.prepare('DELETE FROM projects WHERE id = ?').run(id)
}
ensure()
