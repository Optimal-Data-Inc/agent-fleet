// The agent list by project: what needs you first, then the open project's own, then a heading per project or part.
type Row = { status: string; controllable: boolean; place?: string; project?: string | null }
export type Group<A> = { key: string; title: string; color?: string; agents: A[] }

/** Whether Flow would open this agent: it needs you, you can answer it from here, and it is in the list Flow goes through. */
export const flowOpens = (agents: { name: string; status: string; controllable: boolean }[], name: string) => agents.some(a => a.name === name && a.controllable && a.status === 'needs_you')

/** Null when there is nothing to tell apart (one project with no parts in use): the list then goes by status. */
export function projectGroups<A extends Row>(agents: A[], spots: { key: string; name: string; color: string }[], order: string[]): Group<A>[] | null {
  const needs = (a: A) => a.status === 'needs_you' || a.status === 'crashed'
  const mine = agents.filter(a => a.controllable), rest = mine.filter(a => !needs(a))
  if (!rest.some(a => a.project)) return null
  const sorted = (xs: A[]) => order.flatMap(s => xs.filter(a => a.status === s))
  const known = new Set(spots.map(s => s.key)), at = (a: A) => (known.has(a.place ?? '') ? a.place : '')
  return [
    { key: 'needs', title: 'Needs you', agents: sorted(mine.filter(needs)) },
    { key: '', title: 'No project', agents: sorted(rest.filter(a => at(a) === '')) },
    ...spots.map(s => ({ key: s.key, title: s.name, color: s.color, agents: sorted(rest.filter(a => at(a) === s.key)) })),
  ].filter(g => g.agents.length)
}
