// Test runs: folders with a run.json are listed, newest first; a run is "running" only while its pid lives and it has no report.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { listTests, nightDue, testPerson, testRun, verdict } from '../server/tests.ts'

const dir = mkdtempSync(join(tmpdir(), 'fleet-tests-'))
const put = (p: string, text: string) => { mkdirSync(join(dir, p, '..'), { recursive: true }); writeFileSync(join(dir, p), text) }
put('dana.md', '## Main shop\nBought milk.')
put('a-done/run.json', JSON.stringify({ name: 'Dana', who: 'two kids', list: 'milk', keep: true, night: 'night-1', started: 100, pid: process.pid, visit: 'Main shop', memory: join(dir, 'dana.md') }))
put('a-done/report.md', '# Report\n\n1. **Verdict**: Got it done. Would use again.\n\n2. **Where I got confused**: the map.')
put('a-done/screenshots/001.png', 'x'); put('a-done/screenshots/002.png', 'x')
put('b-live/run.json', JSON.stringify({ name: 'Sam', started: Math.floor(Date.now() / 1000), pid: process.pid }))
// started before this machine booted: its pid is alive, but it belongs to some later process now
put('d-stale/run.json', JSON.stringify({ name: 'Marco', started: 150, pid: process.pid }))
put('b-live/notes.md', '### 001 the first screen\nSaw: x\n\n### 004 a list of stores\nSaw: y')
put('c-dead/run.json', JSON.stringify({ name: 'Joe', started: 50, pid: 999999 }))
put('not-a-run/report.md', 'something else')
put('night-1/night.json', JSON.stringify({ started: 90, pid: 999999, testers: 2, fixes: 1, pr: 'https://example.com/pr/1' }))
put('night-1/morning.md', '## Fixed (1)')

it('lists runs and nights, newest first, and knows which are still going', () => {
  const t = listTests(dir)
  expect(t.runs.map(r => r.name)).toEqual(['Sam', 'Marco', 'Dana', 'Joe'])
  expect(t.runs.map(r => r.running)).toEqual([true, false, false, false])
  expect(t.runs[0].doing).toBe('004 a list of stores')
  expect(t.runs[2]).toMatchObject({ keep: true, night: 'night-1', shots: 2, last_shot: '002.png', verdict: 'Got it done. Would use again.' })
  expect(t.nights).toMatchObject([{ id: 'night-1', running: false, testers: 2, fixes: 1, summary: '## Fixed (1)' }])
  expect(listTests(undefined).runs).toEqual([])
})

it('reads one run in full and refuses ids that are not a run folder', () => {
  expect(testRun(dir, 'a-done')).toMatchObject({ shot_names: ['001.png', '002.png'], notes: '' })
  expect(testRun(dir, '../a-done')).toBeFalsy()
  expect(testRun(dir, 'not-a-run')).toBeFalsy()
})

it('finds the verdict under a heading too', () => {
  expect(verdict('## Verdict\n\nNo. It lost my list.\n\n## Where I got stuck\n...')).toBe('No. It lost my list.')
})

it('groups a returning person\'s runs and reads their memory', () => {
  expect(listTests(dir).runs.map(r => [r.person, r.visit])).toEqual([['', ''], ['', ''], ['dana', 'Main shop'], ['', '']])
  expect(testPerson(dir, 'dana')).toEqual({ id: 'dana', memory: '## Main shop\nBought milk.' })
  expect(testPerson(dir, 'nobody')).toBeNull()
})

it('starts the nightly run at its time, once a day, and not when hours late', () => {
  const at = (h: number, m = 0) => new Date(2026, 11, 6, h, m)
  expect(nightDue('01:00', '', at(0, 59))).toBe(false)
  expect(nightDue('01:00', '', at(1))).toBe(true)
  expect(nightDue('01:00', '2026-12-6', at(1, 5))).toBe(false) // already started today
  expect(nightDue('01:00', '2026-12-5', at(3, 30))).toBe(true) // woke from sleep late
  expect(nightDue('01:00', '', at(4, 1))).toBe(false)
  expect(nightDue('', '', at(1))).toBe(false) // off
})
