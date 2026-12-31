// The phone's tabs, in the app's order (app/Shared/Root.swift), and which one each view belongs to.
export type Tab = 'agents' | 'ideas' | 'opti' | 'team' | 'more'
export const TABS: { id: Tab; label: string }[] = [
  { id: 'agents', label: 'Agents' }, { id: 'ideas', label: 'Ideas' }, { id: 'opti', label: 'Opti' }, { id: 'team', label: 'Team' }, { id: 'more', label: 'More' },
]
/** What a screen reader says for a tab with a badge, so it isn't "Agents3". */
export function badgeLabel(tab: Tab, n: number): string | undefined {
  if (!n) return undefined
  const what = tab === 'agents' ? `need${n === 1 ? 's' : ''} you` : tab === 'ideas' ? 'to sort' : `question${n === 1 ? '' : 's'}`
  return `${TABS.find(t => t.id === tab)!.label}, ${n} ${what}`
}
export function tabFor(view: string): Tab {
  if (['ideas', 'idea', 'prioritized', 'everything'].includes(view)) return 'ideas'
  if (['more', 'checklists', 'docs', 'history', 'settings', 'tools'].includes(view)) return 'more'
  return view === 'opti' || view === 'team' ? view : 'agents'
}
