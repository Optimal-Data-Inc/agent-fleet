import { listGroups, type List } from './api.ts'

export type HomeRow = { name: string; color: string; count: number; toSort: number; href: string }
/** The phone's Ideas home: your lists, then the ones moved to More, then reports, which have no other way in on a phone. */
export const ideasHome = (lists: List[]): HomeRow[] => listGroups(lists.filter(l => !l.archived && l.kind !== 'checklist')).flat()
  .map(l => ({ name: l.name, color: l.color, count: l.open, toSort: l.unsorted, href: `#/ideas/${encodeURIComponent(l.name)}` }))
