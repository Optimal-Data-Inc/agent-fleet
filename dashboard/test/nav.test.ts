import { expect, test } from 'vitest'
import { badgeLabel, tabFor, TABS } from '../web/src/nav.ts'
test('tab order is the app\'s', () => { expect(TABS.map(t => t.label)).toEqual(['Agents', 'Ideas', 'Opti', 'Team', 'More']) })
test('every view lands on a tab', () => {
  const want: Record<string, string> = { all: 'agents', folder: 'agents', agent: 'agents', paused: 'agents',
    ideas: 'ideas', idea: 'ideas', prioritized: 'ideas', everything: 'ideas', opti: 'opti', team: 'team',
    more: 'more', checklists: 'more', docs: 'more', history: 'more', settings: 'more', tools: 'more' }
  for (const [v, t] of Object.entries(want)) expect(tabFor(v), v).toBe(t)
})
test('an unknown view is Agents', () => { expect(tabFor('nope')).toBe('agents') })
test('a badge is read out as words', () => {
  expect([badgeLabel('agents', 3), badgeLabel('agents', 1), badgeLabel('ideas', 7), badgeLabel('team', 2), badgeLabel('team', 1)])
    .toEqual(['Agents, 3 need you', 'Agents, 1 needs you', 'Ideas, 7 to sort', 'Team, 2 questions', 'Team, 1 question'])
  expect(badgeLabel('ideas', 0)).toBeUndefined()
})
