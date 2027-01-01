import { expect, it } from 'vitest'
import { flowQueue, projectGroups, turnKey } from '../web/src/groups.ts'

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

it('Flow opens agents that need you, then done ones, if they can be answered and were not skipped this turn', () => {
  const turn = (name: string, status: string, { controllable = true, pid = 1 as number | null, status_since = 1 } = {}) => ({ name, status, controllable, pid, status_since })
  const agents = [turn('finished', 'done'), turn('busy', 'working'), turn('new', 'ready'), turn('exited', 'done', { pid: null }), turn('window', 'done', { controllable: false }), turn('asks', 'needs_you')]
  const names = (xs: typeof agents, skipped: string[] = []) => flowQueue(xs, new Set(skipped)).map(a => a.name)
  expect(names(agents)).toEqual(['asks', 'finished'])
  expect(names(agents, [turnKey(agents[0])])).toEqual(['asks'])
  expect(names([turn('finished', 'done', { status_since: 2 })], [turnKey(agents[0])])).toEqual(['finished']) // done again since the skip
})
