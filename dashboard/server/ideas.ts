// Ideas: checklist lists (Priority, Brain Dump, then yours), recurring items, and Brain Dump sorting suggestions.
import { ORIGINS } from '../web/src/areas.ts'
import { rankIdeas, sortIdeas } from './ai.ts'
import { areas, here, placer, spots, subs, type Sub } from './projects.ts'
import { config, db } from './store.ts'

export type List = { id: number; project_id: number | null; name: string; color: string; position: number; archived: number; kind: string; section: string | null; subs: string; open: number; done: number; unsorted?: number }
export type Idea = {
  id: number; project_id: number | null; list: string; text: string; notes: string; done: number; done_at: number | null; created_at: number
  position: number | null; repeat: string | null; next_due: number | null; agent: string | null; source: string | null
  suggestion: string | null; suggestion_conf: number | null; priority: number; why: string | null; area: string | null; origin: string | null
}

const now = () => Math.floor(Date.now() / 1000)
// Brain Dump is the inbox everything else falls back to, so it can't be renamed or deleted
export const PINNED = ['Brain Dump']
// 'reports': notes that came in rather than ones you thought of (what testers found). Kept out of All notes and the
// Ideas lists, on a page of their own.
export const KINDS = ['ideas', 'checklist', 'reports']
export const SECTIONS = ['More']
// in a checklist, a step written "## Something" is a heading: shown as one, never counted or ranked
const STEP = "i.text NOT LIKE '## %'"

// ---------- recurring ----------

// repeat rules: "daily" | "weekly:<0-6, Sunday = 0>" | "monthly:<1-31>" | "every:<days>"
export const REPEAT = /^(daily|weekly:[0-6]|monthly:([1-9]|[12]\d|3[01])|every:([1-9]\d{0,2}))$/

export function nextDue(rule: string, fromS: number): number {
  const d = new Date(fromS * 1000)
  d.setHours(0, 0, 0, 0)
  const [kind, arg] = rule.split(':')
  const n = Number(arg)
  if (kind === 'daily') d.setDate(d.getDate() + 1)
  if (kind === 'every') d.setDate(d.getDate() + n)
  if (kind === 'weekly') d.setDate(d.getDate() + (((n - d.getDay() + 7) % 7) || 7))
  if (kind === 'monthly') {
    d.setMonth(d.getMonth() + (d.getDate() >= n ? 1 : 0))
    d.setDate(Math.min(n, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())) // the 31st in a 30-day month → the 30th
  }
  return Math.floor(d.getTime() / 1000)
}

/** Checked repeating items whose next date has arrived come back unchecked. */
function reopenDue() {
  db.prepare('UPDATE ideas SET done = 0, done_at = NULL, next_due = NULL WHERE done = 1 AND repeat IS NOT NULL AND next_due <= ?').run(now())
}

// ---------- lists ----------

/** The project's lists. In a sub-project: the ones made for it, plus any holding an open note of its (so none goes missing); counts are of its notes. */
export function lists(sub?: Sub | null): List[] {
  reopenDue()
  const only = sub?.areas
  const rows = db.prepare(`SELECT l.*, coalesce(sum(i.done = 0 AND ${STEP}), 0) AS open, coalesce(sum(i.done = 1 AND ${STEP}), 0) AS done,
      coalesce(sum(i.done = 0 AND l.name = 'Brain Dump' AND i.suggestion IS NULL), 0) AS unsorted
    FROM lists l LEFT JOIN ideas i ON i.list = l.name AND i.project_id IS l.project_id AND (?1 IS NULL OR i.area IN (SELECT value FROM json_each(?1))) WHERE l.archived = 0 AND l.project_id IS ?2 GROUP BY l.id ORDER BY l.position, l.id`).all(only ? JSON.stringify(only) : null, here()) as List[]
  return sub ? rows.filter(l => l.name === 'Brain Dump' || l.open || madeFor(l).includes(sub.id)) : rows
}

const madeFor = (l: List) => JSON.parse(l.subs) as number[]
const mark = (l: List, ids: number[]) => db.prepare('UPDATE lists SET subs = ? WHERE id = ?').run(JSON.stringify([...new Set(ids)]), l.id)
const named = (name: string) => db.prepare('SELECT * FROM lists WHERE name = ? AND project_id IS ?').get(name, here()) as List | undefined
/** Whether a sub-project has the list to itself: not made for another one, and no open note of anyone else's in it. */
const ownList = (l: List, sub: Sub) => madeFor(l).length === 1 && madeFor(l)[0] === sub.id
  && !db.prepare('SELECT 1 FROM ideas WHERE list = ? AND project_id IS ? AND (area IS NULL OR area NOT IN (SELECT value FROM json_each(?)))').get(l.name, l.project_id, JSON.stringify(sub.areas))
/** This sub-project's notes leave a list for another one; everyone else's stay. */
function leaveList(l: List, sub: Sub, to: string) {
  db.prepare('UPDATE ideas SET list = ?, position = NULL, suggestion = NULL, suggestion_conf = NULL WHERE list = ? AND project_id IS ? AND area IN (SELECT value FROM json_each(?))').run(to, l.name, l.project_id, JSON.stringify(sub.areas))
  mark(l, madeFor(l).filter(x => x !== sub.id))
}

/** Every project side by side: each one's lists that hold something, counting only the notes that are its own. */
export function overview() {
  reopenDue()
  const place = placer(), rows = db.prepare(`SELECT project_id, area, list, done FROM ideas i WHERE ${STEP}`).all() as { project_id: number; area: string | null; list: string; done: number }[]
  const all = db.prepare('SELECT * FROM lists WHERE archived = 0 ORDER BY position, id').all() as List[]
  return spots().map(s => {
    const mine = rows.filter(r => place(r) === s.place)
    const lists = all.filter(l => l.project_id === s.project).map(l => {
      const at = mine.filter(r => r.list === l.name), done = at.filter(r => r.done).length
      return { id: l.id, name: l.name, color: l.color, kind: l.kind, section: l.section, open: at.length - done, done, unsorted: 0 }
    }).filter(l => l.open)
    return { place: s.place, name: s.name, color: s.color, lists, open: lists.filter(l => l.kind === 'ideas').reduce((n, l) => n + l.open, 0) }
  }).filter(p => p.lists.length || p.place !== String(config.opti_project)) // Opti's own is for her helpers, not notes
}
/** The lists of every project, one row per name with the counts added up: for pages that show one kind of list. */
export function listsEverywhere() {
  const by = new Map<string, List & { projects: (number | null)[] }>()
  for (const l of db.prepare(`SELECT l.*, coalesce(sum(i.done = 0 AND ${STEP}), 0) AS open, coalesce(sum(i.done = 1 AND ${STEP}), 0) AS done, 0 AS unsorted
    FROM lists l LEFT JOIN ideas i ON i.list = l.name AND i.project_id IS l.project_id WHERE l.archived = 0 GROUP BY l.id ORDER BY l.position, l.id`).all() as List[]) {
    const had = by.get(l.name)
    if (had) { had.open += l.open; had.done += l.done; had.projects.push(l.project_id) } else by.set(l.name, { ...l, projects: [l.project_id] })
  }
  return [...by.values()]
}

/** A new list. In a sub-project it is made for that one; when another part has a list by that name they share it, each seeing its own notes. */
export function createList(name: string, color?: string, kind = 'ideas', sub?: Sub | null) {
  if (!KINDS.includes(kind)) throw new Error('kind: ideas, checklist or reports')
  const had = sub ? named(name) : undefined
  if (sub && had) {
    if (lists(sub).some(l => l.id === had.id) || had.kind !== kind) throw new Error('there is already a list by that name')
    db.prepare('UPDATE lists SET archived = 0 WHERE id = ?').run(had.id)
    return mark(had, [...madeFor(had), sub.id])
  }
  const pos = (db.prepare('SELECT coalesce(max(position), 0) + 1 AS p FROM lists').get() as { p: number }).p
  db.prepare('INSERT INTO lists (name, color, position, kind, project_id) VALUES (?, ?, ?, ?, ?)').run(name, color ?? '#8e8e93', pos, kind, here())
  if (sub) mark(named(name)!, [sub.id])
}

export function updateList(id: number, patch: { name?: string; color?: string; position?: number; archived?: boolean; kind?: string; section?: string | null }, sub?: Sub | null) {
  const list = db.prepare('SELECT * FROM lists WHERE id = ?').get(id) as List | undefined
  if (!list) throw new Error('no such list')
  if (sub && !ownList(list, sub)) { // others use it too: a rename makes this sub-project its own, and nothing else is changed for them
    if (patch.kind !== undefined || patch.section !== undefined || patch.archived !== undefined) throw new Error(`other parts of the project use ${list.name} too: rename it here first, or change it from the whole project`)
    if (patch.name !== undefined && patch.name !== list.name) {
      if (PINNED.includes(list.name)) throw new Error(`${list.name} can't be renamed`)
      createList(patch.name, patch.color ?? list.color, list.kind, sub)
      return leaveList(list, sub, patch.name)
    }
  }
  if (patch.name !== undefined && patch.name !== list.name) {
    if (PINNED.includes(list.name)) throw new Error(`${list.name} can't be renamed`)
    db.prepare('UPDATE lists SET name = ? WHERE id = ?').run(patch.name, id)
    db.prepare('UPDATE ideas SET list = ? WHERE list = ? AND project_id IS ?').run(patch.name, list.name, list.project_id)
    db.prepare('UPDATE ideas SET suggestion = ? WHERE suggestion = ? AND project_id IS ?').run(patch.name, list.name, list.project_id)
  }
  if (patch.kind !== undefined || patch.section !== undefined) {
    if (PINNED.includes(list.name)) throw new Error(`${list.name} stays where it is`)
    if (patch.kind !== undefined && !KINDS.includes(patch.kind)) throw new Error('kind: ideas, checklist or reports')
    if (patch.section && !SECTIONS.includes(patch.section)) throw new Error('section: More or none')
    if (patch.kind !== undefined) db.prepare('UPDATE lists SET kind = ? WHERE id = ?').run(patch.kind, id)
    if (patch.section !== undefined) db.prepare('UPDATE lists SET section = ? WHERE id = ?').run(patch.section, id)
  }
  if (patch.color) db.prepare('UPDATE lists SET color = ? WHERE id = ?').run(patch.color, id)
  if (patch.position !== undefined) db.prepare('UPDATE lists SET position = ? WHERE id = ?').run(patch.position, id)
  if (patch.archived !== undefined) {
    if (PINNED.includes(list.name)) throw new Error(`${list.name} can't be archived`)
    db.prepare('UPDATE lists SET archived = ? WHERE id = ?').run(patch.archived ? 1 : 0, id)
  }
}

/** Deleting an ideas list never deletes its ideas: open ones move to Brain Dump, done ones go with the list.
 *  A checklist's steps mean nothing outside it, so they all go with it. */
export function deleteList(id: number, sub?: Sub | null) {
  const list = db.prepare('SELECT * FROM lists WHERE id = ?').get(id) as List | undefined
  if (!list) return
  if (PINNED.includes(list.name)) throw new Error(`${list.name} can't be deleted`)
  if (sub && !ownList(list, sub)) return leaveList(list, sub, 'Brain Dump') // the others keep it
  const own = [list.name, list.project_id]
  if (list.kind === 'checklist') db.prepare('DELETE FROM ideas WHERE list = ? AND project_id IS ?').run(...own)
  db.prepare("UPDATE ideas SET list = 'Brain Dump', suggestion = NULL WHERE list = ? AND project_id IS ? AND done = 0").run(...own)
  db.prepare('DELETE FROM ideas WHERE list = ? AND project_id IS ? AND done = 1').run(...own)
  db.prepare('DELETE FROM lists WHERE id = ?').run(id)
}

/** Check off every open step in a list at once (headings stay as they are). */
export const checkAll = (id: number) => db.prepare(`UPDATE ideas SET done = 1, done_at = ? WHERE done = 0 AND text NOT LIKE '## %'
  AND (list, coalesce(project_id, 0)) = (SELECT name, coalesce(project_id, 0) FROM lists WHERE id = ?)`).run(now(), id)

/** Makes the list in the project you are in, if it has none by that name. */
export const ensureList = (name: string, kind = 'ideas', project = here()) => db.prepare('INSERT OR IGNORE INTO lists (name, position, kind, project_id) VALUES (?, 100, ?, ?)').run(name, kind, project)

// ---------- items ----------

export function ideas(list?: string, every = false): Idea[] {
  reopenDue()
  return db.prepare('SELECT * FROM ideas WHERE (?1 OR project_id IS ?2) AND (?3 IS NULL OR list = ?3) ORDER BY done, coalesce(position, id), id').all(every ? 1 : 0, here(), list ?? null) as Idea[]
}

export const idea = (id: number) => db.prepare('SELECT * FROM ideas WHERE id = ?').get(id) as Idea | undefined

const checkArea = (area: string | null, project = here()) => {
  if (area !== null && !areas(project).some(a => a.name === area)) throw new Error(`area: one of ${areas(project).map(a => a.name).join(', ')}`)
}

const checkOrigin = (origin: string | null) => {
  if (origin !== null && !ORIGINS.some(o => o.name === origin)) throw new Error(`origin: one of ${ORIGINS.map(o => o.name).join(', ')}`)
}

export function addIdea(text: string, list = 'Brain Dump', extra: { source?: string; done?: boolean; notes?: string; agent?: string; area?: string; origin?: string; project?: number } = {}) {
  const project = extra.project ?? here()
  checkArea(extra.area ?? null, project)
  checkOrigin(extra.origin ?? null)
  ensureList(list, 'ideas', project)
  const pos = (db.prepare('SELECT coalesce(max(position), max(id), 0) + 1 AS p FROM ideas WHERE list = ? AND project_id IS ?').get(list, project) as { p: number }).p
  const r = db.prepare('INSERT INTO ideas (project_id, list, text, created_at, position, source, done, done_at, notes, agent, area, origin) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(project, list, text, now(), pos, extra.source ?? null, extra.done ? 1 : 0, extra.done ? now() : null, extra.notes ?? '', extra.agent ?? null, extra.area ?? null, extra.origin ?? null)
  return Number(r.lastInsertRowid)
}

export function updateIdea(id: number, p: Partial<Pick<Idea, 'text' | 'notes' | 'list' | 'repeat' | 'position' | 'agent' | 'priority' | 'area' | 'origin'>> & { done?: boolean; clearSuggestion?: boolean }) {
  const cur = idea(id)
  if (!cur) throw new Error('no such idea')
  if (p.area !== undefined) {
    checkArea(p.area, cur.project_id ?? here())
    db.prepare('UPDATE ideas SET area = ? WHERE id = ?').run(p.area, id)
  }
  if (p.origin !== undefined) {
    checkOrigin(p.origin)
    db.prepare('UPDATE ideas SET origin = ? WHERE id = ?').run(p.origin, id)
  }
  if (p.text !== undefined) db.prepare('UPDATE ideas SET text = ? WHERE id = ?').run(p.text, id)
  if (p.notes !== undefined) db.prepare('UPDATE ideas SET notes = ? WHERE id = ?').run(p.notes, id)
  if (p.list !== undefined && p.list !== cur.list) {
    const project = cur.project_id ?? here() // its own, which need not be the open one
    ensureList(p.list, 'ideas', project)
    db.prepare('UPDATE ideas SET list = ?, project_id = ?, suggestion = NULL, suggestion_conf = NULL, position = NULL WHERE id = ?').run(p.list, project, id)
  }
  if (p.repeat !== undefined) {
    if (p.repeat !== null && !REPEAT.test(p.repeat)) throw new Error('repeat: daily, weekly:0-6, monthly:1-31 or every:N')
    db.prepare('UPDATE ideas SET repeat = ?, next_due = NULL WHERE id = ?').run(p.repeat, id)
  }
  if (p.position !== undefined) db.prepare('UPDATE ideas SET position = ? WHERE id = ?').run(p.position, id)
  if (p.agent !== undefined) db.prepare('UPDATE ideas SET agent = ? WHERE id = ?').run(p.agent, id)
  if (p.priority !== undefined) db.prepare('UPDATE ideas SET priority = ?, why = NULL WHERE id = ?').run(Math.max(0, Math.min(3, Math.round(p.priority))), id)
  if (p.clearSuggestion) db.prepare('UPDATE ideas SET suggestion = NULL, suggestion_conf = NULL WHERE id = ?').run(id)
  if (p.done !== undefined) {
    const repeat = (idea(id) as Idea).repeat
    db.prepare('UPDATE ideas SET done = ?, done_at = ?, next_due = ? WHERE id = ?')
      .run(p.done ? 1 : 0, p.done ? now() : null, p.done && repeat ? nextDue(repeat, now()) : null, id)
  }
  return idea(id)
}

/** Move notes to a project or a sub-project, all or none. Each keeps its list's name (the list is made there if missing; one
 *  put away there would hide it, so then it goes to Brain Dump). Its area decides the sub-project, so that follows. */
export function moveTo(ids: number[], to: { project?: number; sub?: number }) {
  const every = subs(), sub = every.find(s => s.id === to.sub), project = to.sub === undefined ? to.project : sub?.project_id
  const notes = ids.map(id => idea(id))
  if (!db.prepare('SELECT 1 FROM projects WHERE id = ?').get(project ?? 0) || !notes.length || notes.some(n => !n)) throw new Error('no such note or project')
  const known = new Set((db.prepare('SELECT name FROM areas WHERE project_id = ?').all(project!) as { name: string }[]).map(a => a.name))
  const inSub = new Set(every.filter(s => s.project_id === project).flatMap(s => s.areas))
  db.exec('BEGIN')
  try {
    for (const it of notes as Idea[]) {
      const area = sub ? (sub.areas.includes(it.area ?? '') ? it.area : sub.areas[0] ?? null) : it.area && known.has(it.area) && !inSub.has(it.area) ? it.area : null
      if (it.project_id === project) { db.prepare('UPDATE ideas SET area = ? WHERE id = ?').run(area, it.id); continue }
      db.prepare('INSERT OR IGNORE INTO lists (name, color, kind, position, project_id) SELECT name, color, kind, 100, ? FROM lists WHERE name = ? AND project_id IS ?').run(project!, it.list, it.project_id)
      const there = db.prepare('SELECT archived FROM lists WHERE name = ? AND project_id = ?').get(it.list, project!) as { archived: number } | undefined
      db.prepare('UPDATE ideas SET project_id = ?, list = ?, area = ?, position = NULL, suggestion = NULL, suggestion_conf = NULL WHERE id = ?')
        .run(project!, there && !there.archived ? it.list : 'Brain Dump', area, it.id)
    }
    db.exec('COMMIT')
  } catch (e) { db.exec('ROLLBACK'); throw e }
}

export const deleteIdea = (id: number) => db.prepare('DELETE FROM ideas WHERE id = ?').run(id)

// ---------- undo: Opti's changes ----------

/** Record an idea as it was just before Opti changes it (null when Opti just added it). */
export function logChange(turn: number, ideaId: number, before: Idea | null) {
  db.prepare('INSERT INTO idea_history (turn, idea_id, before, at) VALUES (?, ?, ?, ?)').run(turn, ideaId, before ? JSON.stringify(before) : null, now())
}

export const changedIn = (turn: number) => !!db.prepare('SELECT 1 FROM idea_history WHERE turn = ? AND undone = 0').get(turn)

/** Put back everything one Opti turn changed (the latest one by default). Returns how many ideas it touched. */
export function undoTurn(turn?: number) {
  const t = turn ?? (db.prepare('SELECT max(turn) AS t FROM idea_history WHERE undone = 0').get() as { t: number | null }).t
  if (!t) return 0
  const rows = db.prepare('SELECT * FROM idea_history WHERE turn = ? AND undone = 0 ORDER BY id DESC').all(t) as { idea_id: number; before: string | null }[]
  for (const r of rows) {
    if (!r.before) { deleteIdea(r.idea_id); continue }
    const was = JSON.parse(r.before) as Record<string, string | number | null>
    ensureList(String(was.list))
    const cols = Object.keys(was)
    db.prepare(`INSERT OR REPLACE INTO ideas (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map(c => was[c]))
  }
  db.prepare('UPDATE idea_history SET undone = 1 WHERE turn = ?').run(t)
  return rows.length
}

// ---------- sorting ----------

/** Ask Claude where each unsorted Brain Dump note belongs; list suggestions are stored on the items, never applied.
 *  The area is just a tag you can change, so it's filled in on any open note that has none, in any list but a checklist. */
export async function suggestSorting(limit = 40) {
  // ponytail: a note no area fits is asked about again each sort; mark it tried if that wastes calls
  const me = here()
  const pending = db.prepare(`SELECT id, text FROM ideas WHERE done = 0 AND project_id IS ? AND (
      (list = 'Brain Dump' AND suggestion IS NULL)
      OR (area IS NULL AND text NOT LIKE '## %' AND list NOT IN (SELECT name FROM lists WHERE kind = 'checklist' AND project_id IS ?))
    ) ORDER BY (list = 'Brain Dump' AND suggestion IS NULL) DESC, id LIMIT ?`).all(me, me, limit) as { id: number; text: string }[]
  if (!pending.length) return 0
  const targets = lists().filter(l => l.name !== 'Brain Dump' && l.kind !== 'checklist').map(l => ({
    name: l.name,
    examples: (db.prepare('SELECT text FROM ideas WHERE list = ? AND project_id IS ? ORDER BY done, id DESC LIMIT 3').all(l.name, me) as { text: string }[]).map(r => r.text),
  }))
  const { suggestions } = await sortIdeas(pending, targets)
  const suggest = db.prepare("UPDATE ideas SET suggestion = ?, suggestion_conf = ? WHERE id = ? AND list = 'Brain Dump'")
  const tag = db.prepare('UPDATE ideas SET area = coalesce(area, ?) WHERE id = ?')
  for (const s of suggestions) {
    if (!pending.some(p => p.id === s.id)) continue
    suggest.run(s.list, Math.max(0, Math.min(1, s.confidence)), s.id)
    if (areas().some(a => a.name === s.area)) tag.run(s.area, s.id)
  }
  return suggestions.length
}

// ---------- priorities ----------

export const prioritized = (every = false) => {
  reopenDue()
  return db.prepare('SELECT * FROM ideas WHERE done = 0 AND priority > 0 AND (? OR project_id IS ?) ORDER BY priority DESC, coalesce(position, id), id').all(every ? 1 : 0, here()) as Idea[]
}

/** Claude reads every open idea (and what your agents are doing) and sets a priority with a one-line reason. */
export async function rankAll(context: string) {
  // checklist steps are done in order, not ranked
  const me = here()
  const open = db.prepare(`SELECT id, list, text, priority FROM ideas i WHERE done = 0 AND project_id IS ? AND ${STEP}
    AND list NOT IN (SELECT name FROM lists WHERE kind = 'checklist' AND project_id IS ?) ORDER BY id DESC LIMIT 200`).all(me, me) as { id: number; list: string; text: string; priority: number }[]
  if (!open.length) return { summary: 'You have no open ideas to rank.', next: [] as Idea[], counts: [0, 0, 0] }
  const r = await rankIdeas(open, context)
  const set = db.prepare('UPDATE ideas SET priority = ?, why = ? WHERE id = ? AND done = 0')
  const ids = new Set(open.map(o => o.id))
  for (const x of r.ranked) if (ids.has(x.id)) set.run(Math.max(0, Math.min(3, x.priority)), x.reason.slice(0, 200), x.id)
  const next = r.next.filter(id => ids.has(id)).slice(0, 5).map(id => idea(id)!).filter(Boolean)
  const counts = [3, 2, 1].map(p => r.ranked.filter(x => x.priority === p).length)
  return { summary: r.summary, next, counts }
}
