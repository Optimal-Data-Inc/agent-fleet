// Area tags: which part of life or work a note belongs to, one per note. The list says what kind of work it is.
// Each project has its own (the server's /api/areas); this holds the ones of the project that is open.
export const AREAS: { id: number; name: string; color: string; project_id: number | null }[] = []
/** The tags a note can have: its own project's. */
export const areasFor = (i: { project_id: number | null }) => AREAS.filter(a => a.project_id === i.project_id)
export const loadAreas = (xs: typeof AREAS) => { AREAS.splice(0, AREAS.length, ...xs) }
// Who a note came from, for a list that collects reports from several kinds of people (your own notes, people
// trying the product, agents pretending to be people, agents reporting what they found). A note with none is yours.
export const ORIGINS = [
  { name: 'Me', title: 'From me', color: '#ffd60a' },
  { name: 'Real tester', title: 'Real testers', color: '#30d158' },
  { name: 'Virtual tester', title: 'Virtual testers', color: '#bf5af2' },
  { name: 'Agent', title: 'Agents', color: '#8e8e93' },
]
/** Notes split by who they came from, in ORIGINS order; null when none is tagged (an ordinary list stays flat), unless always. */
export function byOrigin<T extends { origin: string | null }>(items: T[], always = false) {
  if (!always && !items.some(i => i.origin)) return null
  const of = (i: T) => (ORIGINS.some(o => o.name === i.origin) ? i.origin : 'Me')
  return ORIGINS.map(o => ({ ...o, items: items.filter(i => of(i) === o.name) })).filter(g => g.items.length)
}
/** What an agent started from a note gets: one tag up front saying where it came from, then the note and its details.
 *  The server folds "from my phone" into this same tag, so a prompt carries at most one. */
export const notePrompt = (i: { text: string; notes: string; list: string; area: string | null; priority: number; origin?: string | null }) =>
  `[from my "${i.list}" list${i.area ? `, area: ${i.area}` : ''}${i.origin && i.origin !== 'Me' ? `, reported by: ${i.origin.toLowerCase()}` : ''}${i.priority ? `, priority: ${['', 'low', 'medium', 'high'][i.priority]}` : ''}] ${i.text}${i.notes ? `\n\n${i.notes}` : ''}`
/** A message that waited while the agent finished a turn: its tag says you wrote it before seeing that reply.
 *  Like the server's tagged(), a leading ! or / is for the tool itself and is left alone. */
export const queuedTag = (text: string) => {
  if (!text.trim() || /^[!/]/.test(text)) return text
  const from = text.match(/^\[from my ([^\]\n]*)\] ?/)
  return `[from my ${from?.[1] ?? 'queue'} · queued while you were working, before I saw your last reply: repeat anything important from it in your next one] ${text.slice(from?.[0].length ?? 0)}`
}
/** What you see of a prompt in Fleet: the agent still gets the opening tag, you don't need to. */
// ponytail: second replace hides the old trailing "(From my … list)" in history from before the tags merged; drop once that history ages out
export const untag = (t: string) => t.replace(/^\[from my [^\]\n]*\] ?/, '').replace(/\n\n\(From my "[^"\n]*" list[^)\n]*\)\s*$/, '')
export const areaColor = (name: string | null) => AREAS.find(a => a.name === name)?.color
