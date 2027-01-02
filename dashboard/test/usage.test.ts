// Claude's weekly spend is summed from transcripts, read in pieces so a log bigger than one read still counts.
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'

process.env.FLEET_DIR = mkdtempSync(join(tmpdir(), 'fleet-usage-'))
process.env.HOME = mkdtempSync(join(tmpdir(), 'fleet-home-'))
const { aiBudget, noteCopilotQuota, noteUsageText, parseReset, usage } = await import('../server/usage.ts')

it('counts usage on both sides of a 64 MB piece, once per reply', async () => {
  const dir = join(process.env.HOME!, '.claude', 'projects', 'p')
  mkdirSync(dir, { recursive: true })
  const f = join(dir, 's.jsonl')
  const reply = (id: string) => `${JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { id, model: 'claude-sonnet-5-5', usage: { output_tokens: 1e6 } } })}\n`
  appendFileSync(f, reply('a') + reply('a'))
  appendFileSync(f, `${JSON.stringify({ type: 'user', pad: 'x'.repeat(1 << 20) })}\n`.repeat(70))
  appendFileSync(f, reply('b'))
  const once = (await aiBudget()).claude_usd
  expect(once).toBeGreaterThan(0)
  const [a, b] = await Promise.all([aiBudget(), aiBudget()]) // concurrent checks don't skip or double count
  expect([a.claude_usd, b.claude_usd]).toEqual([once, once])
  appendFileSync(f, reply('c'))
  expect((await aiBudget()).claude_usd).toBeCloseTo(once * 1.5)
})

it('paces the Claude week: even-pace mark, use since today\'s first reading, and a budget that absorbs over/under use', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 10, 1, 12)) // local noon
  const now = Date.now() / 1000, today = new Date().toLocaleDateString('sv')
  const write = (pct: number, date: string, start: number, resets: number) => writeFileSync(join(process.env.FLEET_DIR!, 'claude-usage.json'),
    JSON.stringify({ rate_limits: { seven_day: { used_percentage: pct, resets_at: resets } }, at: now, day: { date, start } }))
  const week = async () => (await usage())[0].windows.find(w => w.label === 'Week')!
  write(43, today, 40, now + 3.5 * 86400) // 4 days left counting today: 60% left / 4
  expect(await week()).toMatchObject({ pct: 43, pace: 50, today: 3, budget: 15 })
  write(43, '2000-01-01', 40, now + 3.5 * 86400) // no reading yet today: now is the start
  expect(await week()).toMatchObject({ today: 0, budget: 14 })
  write(92, today, 90, now + 9 * 3600) // reset tonight: the rest, not more than the rest
  expect(await week()).toMatchObject({ today: 2, budget: 10 })
  write(43, today, 40, now - 60) // window already reset
  expect(await week()).toMatchObject({ pct: 0, pace: 0, today: 0, budget: 14 })
  vi.useRealTimers()
})

it('adds a paced weekly meter per model from /usage (e.g. Fable), keeping the day\'s first reading as the baseline', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 10, 19, 12)) // Thu Nov 19, local noon
  const text = (all: number, fable: number) => `Current week (all models): ${all}% used · resets Nov 25 at 9pm (America/New_York)\nCurrent week (Fable): ${fable}% used · resets Nov 25 at 9pm (America/New_York)\n`
  const fable = async () => (await usage())[0].windows.find(w => w.label === 'Fable · Week')!
  noteUsageText(text(17, 16))
  expect((await usage())[0].windows.filter(w => w.label.endsWith('Week')).map(w => w.label)).toContain('Fable · Week')
  expect((await usage())[0].windows.some(w => w.label === 'all models · Week')).toBe(false)
  expect(await fable()).toMatchObject({ pct: 16, resets_at: new Date(2026, 10, 25, 21).getTime() / 1000, today: 0 })
  noteUsageText(text(20, 19)) // later the same day: 3 points used today
  expect(await fable()).toMatchObject({ pct: 19, today: 3, pace: Math.round(100 - (100 * 6.375) / 7) })
  vi.useRealTimers()
})

it('paces a model week with no reset time against the main week\'s reset, unless that one is stale', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 10, 19, 12))
  const now = Date.now() / 1000
  const main = (resets: number) => writeFileSync(join(process.env.FLEET_DIR!, 'claude-usage.json'),
    JSON.stringify({ rate_limits: { seven_day: { used_percentage: 30, resets_at: resets } }, at: now }))
  const fable = async () => (await usage())[0].windows.find(w => w.label === 'Fable · Week')!
  noteUsageText('Current week (Fable): 40% used\n')
  main(now + 3.5 * 86400)
  expect(await fable()).toMatchObject({ pct: 40, resets_at: now + 3.5 * 86400, pace: 50, today: expect.any(Number), budget: expect.any(Number) })
  main(now - 60)
  expect(await fable()).toMatchObject({ pct: 40, resets_at: null })
  vi.useRealTimers()
})

it('reads /usage reset times in local time, rolling into next year near New Year', () => {
  expect(parseReset('Nov 25 at 9pm (America/New_York)', new Date(2026, 10, 19))).toBe(new Date(2026, 10, 25, 21).getTime() / 1000)
  expect(parseReset('Dec 1 at 10:30am', new Date(2026, 10, 30))).toBe(new Date(2026, 11, 1, 10, 30).getTime() / 1000)
  expect(parseReset('Jan 2 at 12am', new Date(2026, 11, 29))).toBe(new Date(2027, 0, 2, 0).getTime() / 1000)
  expect(parseReset('soon')).toBeNull()
})

it('keeps the last real Codex reading after the limit is hit (Codex then logs null windows)', async () => {
  const dir = join(process.env.HOME!, '.codex', 'sessions', '2026', '11', '01')
  mkdirSync(dir, { recursive: true })
  const later = Date.now() / 1000 + 3600
  const line = (primary: unknown, secondary: unknown) => `${JSON.stringify({ payload: { type: 'token_count', rate_limits: { primary, secondary } } })}\n`
  writeFileSync(join(dir, 'rollout-a.jsonl'), line({ used_percent: 98, resets_at: later }, { used_percent: 15, resets_at: later }) + line(null, null))
  expect((await usage())[1].windows.map(w => w.pct)).toEqual([98, 15])
})

it('reads Copilot\'s monthly quota from GitHub\'s endpoint, skipping unlimited ones', async () => {
  const q = (p: object) => JSON.stringify({ quota_reset_date: '2026-12-01', quota_snapshots: { premium_interactions: p } })
  noteCopilotQuota(q({ unlimited: false, entitlement: 200, remaining: 150 }))
  expect((await usage())[2].windows).toEqual([{ label: 'Month · 50/200', pct: 25, resets_at: Date.UTC(2026, 11, 1) / 1000 }])
  noteCopilotQuota(q({ unlimited: true, entitlement: 0, remaining: 0 }))
  expect((await usage())[2].windows[0].pct).toBe(25)
})
