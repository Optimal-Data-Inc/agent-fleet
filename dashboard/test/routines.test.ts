// Opti's routines: saving a phrase, matching what Will said, and the daily schedule.
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'

process.env.FLEET_DIR = mkdtempSync(join(tmpdir(), 'fleet-routines-'))
writeFileSync(join(process.env.FLEET_DIR, 'config.json'), JSON.stringify({ port: 1, key: 'k', owner: 'Will' }))
const R = await import('../server/routines.ts')
const { config, db } = await import('../server/store.ts')

it('seeds the morning brief once, unscheduled', () => {
  expect(config.routines_seeded).toBe(true) // a removed seed stays removed
  const r = R.get('morning brief')!
  expect(r.at).toBe('')
  expect(r.next_run).toBeNull()
  expect(r.prompt).toMatch(/^Morning brief/)
})

it('saves, lower-cases, schedules and removes', () => {
  const r = R.save('Weekly Shop', 'plan the weekly shop from the Shopping list', '07:30')
  expect(r.name).toBe('weekly shop')
  expect(r.at).toBe('07:30')
  expect(new Date(r.next_run! * 1000).getHours()).toBe(7)
  expect(R.save('weekly shop', 'same, but cheaper').at).toBe('07:30') // re-saved without a time: keeps it
  expect(R.save('weekly shop', 'same', '').next_run).toBeNull() // '' clears it
  expect(R.all().map(r => r.name)).toEqual(['morning brief', 'weekly shop'])
  expect(R.remove('weekly shop')).toBe(true)
  expect(R.remove('weekly shop')).toBe(false)
})

it('rejects bad names, empty prompts and bad times', () => {
  expect(() => R.save('', 'x')).toThrow(/name/)
  expect(() => R.save('a'.repeat(41), 'x')).toThrow(/name/)
  expect(() => R.save('ok', '  ')).toThrow(/say what/)
  expect(() => R.save('ok', 'x', '7:30')).toThrow(/HH:MM/)
  expect(() => R.save('ok', 'x', '24:00')).toThrow(/HH:MM/)
})

it('matches the phrase with or without run/do/give me and the/my, ignoring punctuation', () => {
  for (const s of ['morning brief', 'Morning brief.', 'run the morning brief', 'give me my morning brief!', 'do morning brief']) expect(R.match(s)?.name).toBe('morning brief')
  expect(R.match('morning')).toBeNull()
  expect(R.match('what is the morning brief')).toBeNull()
  expect(R.match('')).toBeNull()
  R.save('Run  Club', 'x') // the exact phrase wins over prefix stripping; spaces collapse
  expect(R.match('run club')?.name).toBe('run club')
  expect(R.match('the run club')?.name).toBe('run club')
  expect(R.remove('Run Club')).toBe(true)
  expect(R.expand(R.get('morning brief')!)).toMatch(/^Will said "morning brief", which means: Morning brief/)
})

it('due moves next_run to the next day before running, and survives a failing run', async () => {
  const past = Math.floor(Date.now() / 1000) - 60
  R.save('nightly', 'x', '23:59')
  db.prepare('UPDATE opti_routines SET next_run = ? WHERE name = ?').run(past, 'nightly')
  const ran: string[] = []
  const err = vi.spyOn(console, 'error').mockImplementation(() => {})
  await R.due(async r => { ran.push(r.name); throw new Error('boom') })
  expect(ran).toEqual(['nightly'])
  expect(R.get('nightly')!.next_run!).toBeGreaterThan(past)
  expect(err).toHaveBeenCalledOnce()
  await R.due(async r => { ran.push(r.name) }) // not due again
  expect(ran).toEqual(['nightly'])
  err.mockRestore()
})

it('pushAll keeps the last alerts for the Mac to poll', async () => {
  const push = await import('../server/push.ts')
  const t0 = Date.now()
  await push.pushAll({ title: 'checkout needs you', body: 'Which store?', url: '/#/agent/checkout', tag: 'checkout' })
  const a = push.alertsSince(t0 - 1)
  expect(a).toHaveLength(1)
  expect(a[0]).toMatchObject({ title: 'checkout needs you', body: 'Which store?', url: '/#/agent/checkout', tag: 'checkout' })
  expect(push.alertsSince(a[0].at)).toEqual([])
  await push.pushAll({ title: 'a', body: '', url: '/', tag: 'a' })
  await push.pushAll({ title: 'b', body: '', url: '/', tag: 'b' }) // same millisecond: still after the first
  const [x, y] = push.alertsSince(a[0].at)
  expect(y.at).toBeGreaterThan(x.at)
})
