import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { subagents } from '../server/state.ts'

test('subagents: running until finished or 15 min quiet, newest first, older than 12 h dropped', async () => {
  const home = mkdtempSync(join(tmpdir(), 'fleet-sub-')), dir = join(home, '.claude', 'projects', 'p', 'sid-1', 'subagents')
  mkdirSync(dir, { recursive: true })
  const now = Date.now()
  const add = (id: string, meta: object, minsAgo: number) => {
    writeFileSync(join(dir, `agent-${id}.meta.json`), JSON.stringify(meta))
    writeFileSync(join(dir, `agent-${id}.jsonl`), '{}\n')
    const t = (now - minsAgo * 60_000) / 1000
    utimesSync(join(dir, `agent-${id}.jsonl`), t, t)
  }
  add('a', { description: 'Fix search', agentType: 'general-purpose' }, 1)
  add('b', { description: 'App fixes', finished: true }, 2)
  add('c', { description: 'Stalled' }, 20)
  add('d', { description: 'Yesterday', finished: true }, 13 * 60)
  const old = process.env.HOME
  process.env.HOME = home
  try {
    const got = await subagents('sid-1', now)
    expect(got.map(s => [s.description, s.running])).toEqual([['Fix search', true], ['App fixes', false], ['Stalled', false]])
    expect(await subagents('../etc', now)).toEqual([])
  } finally { process.env.HOME = old }
})
