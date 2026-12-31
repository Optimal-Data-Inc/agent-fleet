import { expect, it } from 'vitest'
import { flowOpens, projectGroups } from '../web/src/groups.ts'

const spots = [{ key: '1', name: 'shop', color: '#1' }, { key: 'sub:3', name: 'Kit', color: '#3' }, { key: '2', name: 'game', color: '#2' }]
const order = ['needs_you', 'working', 'done', 'crashed']
const agent = (name: string, status: string, place: string, project: string | null = null, controllable = true) => ({ name, status, place, project, controllable })

it('groups agents by project, what needs you first and the open project before its parts', () => {
  const agents = [agent('kit done', 'done', 'sub:3', 'Kit'), agent('kit busy', 'working', 'sub:3', 'Kit'), agent('own', 'done', '1'), agent('asks', 'needs_you', '2', 'game'),
    agent('stray', 'done', ''), agent('gone', 'done', 'sub:9'), agent('window', 'working', 'sub:3', 'Kit', false)]
  expect(projectGroups(agents, spots, order)!.map(g => [g.title, g.agents.map(a => a.name)])).toEqual([
    ['Needs you', ['asks']], ['No project', ['stray', 'gone']], ['shop', ['own']], ['Kit', ['kit busy', 'kit done']],
  ])
})

it('goes by status when there is only the open project to show', () => {
  expect(projectGroups([agent('own', 'done', '1'), agent('asks', 'needs_you', '2', 'game')], spots, order)).toBeNull()
})

it('Flow opens only an agent in the list that needs you and can be answered', () => {
  const agents = [agent('asks', 'needs_you', '1'), agent('busy', 'working', '1'), agent('window', 'needs_you', '1', null, false)]
  expect(['asks', 'busy', 'window', 'a helper'].map(n => flowOpens(agents, n))).toEqual([true, false, false, false])
})
