import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Emit, Event, Hooks } from '../server/opti.ts'

process.env.FLEET_DIR = mkdtempSync(join(tmpdir(), 'fleet-opti-'))
writeFileSync(join(process.env.FLEET_DIR, 'config.json'), JSON.stringify({ port: 1, key: 'k', owner: 'Will' }))
const O = await import('../server/opti.ts')
const { brain, serveTools, transcript } = await import('../server/opti-claude.ts')
const { db } = await import('../server/store.ts')

describe('spendByDay', () => {
  it('fills 30 days, buckets opti (any Opti brain) / roles / other and rounds to 3 places', () => {
    const day = (n: number) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - n); return Math.floor(d.getTime() / 1000) }
    const ins = db.prepare('INSERT INTO ai_usage (at, feature, cost_usd, persisted) VALUES (?, ?, ?, 0)')
    ins.run(day(0), 'opti', 1.2623); ins.run(day(0), 'jarvis', 0.0011); ins.run(day(2), 'role:chief', 0.5); ins.run(day(2), 'interview', 0.25); ins.run(day(40), 'opti', 9)
    const { days } = O.spendByDay()
    expect(days).toHaveLength(30)
    expect(days.at(-1)).toMatchObject({ day: new Date().toLocaleDateString('sv'), roles: 0, other: 0 })
    expect(days.at(-1)!.opti).toBeCloseTo(1.263, 3)
    expect(days.at(-3)).toMatchObject({ opti: 0, roles: 0.5, other: 0.25 })
    expect(days[0].day < days[29].day).toBe(true)
    expect(days.reduce((s, d) => s + d.opti, 0)).toBeCloseTo(1.263, 3) // the 40-day-old row is out
  })
})

const L = await import('../server/opti-local.ts')

const noop: Hooks = { fleet: async () => '', act: async () => ({ ran: true, result: '' }), project: async () => '', work: async () => '', docs: async () => '' }
const tool = (name: string, h: Hooks = noop, emit: Emit = () => {}) => O.tools(h, emit).find(t => t.name === name)! as any

describe('tools', () => {
  it('docs searches or reads and says which', async () => {
    const asked: unknown[] = []
    const events: Event[] = []
    const t = tool('docs', { ...noop, docs: async q => { asked.push(q); return 'hit' } }, e => events.push(e))
    expect(await t.run({ query: 'onboarding spec' })).toBe('hit')
    expect(await t.run({ path: '/x/y.md' })).toBe('hit')
    expect(asked).toEqual([{ query: 'onboarding spec' }, { path: '/x/y.md' }])
    expect(events.map(e => (e as any).label)).toEqual(['searching your notes', 'reading a note'])
  })
  it('fleet only runs read-only lookups', async () => {
    const calls: string[][] = []
    const t = tool('fleet', { ...noop, fleet: async argv => { calls.push(argv); return 'ok' } })
    expect(await t.run({ argv: ['kill', 'checkout'] })).toMatch(/not allowed/)
    expect(await t.run({ argv: ['mac', 'music', 'pause'] })).toMatch(/not allowed/)
    expect(await t.run({ argv: ['mac', 'url', 'https://x.com'] })).toMatch(/not allowed/)
    expect(await t.run({ argv: ['read', 'chat', 'checkout', '5'] })).toBe('ok')
    expect(await t.run({ argv: ['mac', 'calendar', 'today'] })).toBe('ok')
    expect(await t.run({ argv: ['mac', 'newest', '@ludwig'] })).toBe('ok')
    expect(await t.run({ argv: ['weather'] })).toBe('ok')
    expect(await t.run({ argv: ['weather', 'Columbus, Ohio'] })).toBe('ok')
    expect(await t.run({ argv: ['weatherman'] })).toMatch(/not allowed/)
    expect(calls).toEqual([['read', 'chat', 'checkout', '5'], ['mac', 'calendar', 'today'], ['mac', 'newest', '@ludwig'], ['weather'], ['weather', 'Columbus, Ohio']])
  })
  it('fleet says what it is doing', async () => {
    const events: Event[] = []
    await tool('fleet', noop, e => events.push(e)).run({ argv: ['mac', 'calendar', 'today'] })
    await tool('fleet', noop, e => events.push(e)).run({ argv: ['weather', 'Columbus, Ohio'] })
    expect(events.map(e => e.type === 'working' && e.label)).toEqual(['checking the calendar', 'checking the weather'])
  })
  it('do reports whether it ran or is waiting', async () => {
    const ran = tool('do', { ...noop, act: async () => ({ ran: true, result: 'added “x”' }) })
    expect(JSON.parse(await ran.run({ type: 'idea', text: 'x' }))).toEqual({ ran: true, result: 'added “x”' })
    const held = tool('do', { ...noop, act: async () => ({ ran: false, proposal_id: 7, card: 'Send', waiting: 'your OK' }) })
    expect(JSON.parse(await held.run({ type: 'reply', agent: 'checkout', text: 'go' }))).toEqual({ ran: false, proposal_id: 7, card: 'Send', waiting: 'your OK' })
  })
  it('work passes the job on, shows the label, and turns a failure into words', async () => {
    const events: Event[] = []
    const t = tool('work', { ...noop, work: async task => `did ${task}` }, e => events.push(e))
    expect(await t.run({ task: 'check sleep', label: 'checking your Mac' })).toBe('did check sleep')
    expect(events).toEqual([{ type: 'working', tool: 'work', label: 'checking your Mac' }])
    expect(await tool('work', { ...noop, work: async () => { throw new Error('out of usage') } }).run({ task: 'x', label: '' })).toBe('failed: out of usage')
  })
  it('show emits a card', async () => {
    const events: Event[] = []
    expect(await tool('show', noop, e => events.push(e)).run({ kind: 'status', id: 'import', title: 'Checkout import', step: '3 of 8' })).toBe('shown')
    expect(events).toEqual([{ type: 'card', card: { kind: 'status', id: 'import', title: 'Checkout import', step: '3 of 8' } }])
  })

  it('show takes stat and chart cards and the schema names them', async () => {
    const events: Event[] = []
    const t = tool('show', noop, e => events.push(e))
    const stat = { kind: 'stat', title: 'Spend', value: '$41.20', label: 'this week', delta: '+12%' }
    const chart = { kind: 'chart', title: 'Spend by day', chart: 'line', labels: ['Mon', 'Tue'], series: [{ name: 'usd', values: [1, 2.5] }], unit: '$' }
    await t.run(stat)
    await t.run(chart)
    expect(events).toEqual([{ type: 'card', card: stat }, { type: 'card', card: chart }])
    expect(O.CARD_SCHEMA.properties.kind.enum).toEqual(['status', 'table', 'stat', 'chart'])
    expect(Object.keys(O.CARD_SCHEMA.properties)).toEqual(expect.arrayContaining(['value', 'label', 'delta', 'chart', 'labels', 'series', 'unit']))
    expect(O.CARD_SCHEMA.additionalProperties).toBe(false)
  })
})

describe('serveTools', () => {
  const call = (url: string, body: object, method = 'POST') => fetch(url, { method, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}) })
  const read = async (r: Response) => JSON.parse((await r.text()).split('data: ')[1])
  it('lists and runs the tools for whoever has the address, and nobody else', async () => {
    const shot: Hooks = { ...noop, fleet: async () => [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } }, { type: 'text', text: 'Your screen right now.' }] }
    const s = await serveTools(O.tools(shot, () => {}))
    try {
      expect((await call(new URL('/', s.url).href, {})).status).toBe(404)
      expect((await call(s.url, {}, 'GET')).status).toBe(405)
      expect((await call(s.url, { jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202)
      expect((await read(await call(s.url, { id: 1, method: 'tools/list' }))).result.tools.map((t: any) => t.name)).toEqual(['fleet', 'do', 'show', 'work', 'project', 'docs'])
      expect(await read(await call(s.url, { id: 2, method: 'tools/call', params: { name: 'show', arguments: { kind: 'stat', title: 'x' } } }))).toEqual({ jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text: 'shown' }] } })
      // a screenshot reaches her as a picture
      expect((await read(await call(s.url, { id: 3, method: 'tools/call', params: { name: 'fleet', arguments: { argv: ['mac', 'screen'] } } }))).result.content[0]).toEqual({ type: 'image', data: 'AAAA', mimeType: 'image/jpeg' })
      expect((await read(await call(s.url, { id: 4, method: 'tools/call', params: { name: 'nope' } }))).error.message).toBe('no tool nope')
    } finally { s.close() }
  })
})

/** A `claude` on PATH that notes its arguments, input and keys, prints `lines`, then runs `after`. */
function fakeClaude(lines: object[], after = '') {
  const dir = mkdtempSync(join(tmpdir(), 'fleet-claude-')), bin = join(dir, 'claude')
  writeFileSync(join(dir, 'out'), lines.map(l => JSON.stringify(l) + '\n').join(''))
  writeFileSync(bin, `#!/bin/sh\necho "$@" > ${dir}/args\ncat > ${dir}/in\necho "key=$ANTHROPIC_API_KEY" > ${dir}/env\ncat ${dir}/out\n${after}\n`)
  chmodSync(bin, 0o755)
  process.env.PATH = `${dir}:${path}`
  return (f: string) => readFileSync(join(dir, f), 'utf8')
}
const path = process.env.PATH
const delta = (text: string) => ({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } })
const start = { type: 'stream_event', event: { type: 'message_start' } }
const result = { type: 'result', is_error: false, total_cost_usd: 0.02, usage: { input_tokens: 5, output_tokens: 7 } }
const say = (said: string, t = L.newThread(), signal = new AbortController().signal, voice = false, followup = false) => {
  const events: Event[] = [], addressed = vi.fn()
  return { t, events, addressed, done: brain({ said, thread: t, context: 'Agents: none', memory: 'likes it quiet', hooks: noop, emit: e => events.push(e), signal, voice, followup, addressed }) }
}

describe('brain', () => {
  it('streams the words, keeps the exchange with its tools, and never passes on an API key', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-env'
    const saw = fakeClaude([start, delta('Looking.'),
      { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 'a', name: 'WebSearch', input: { query: 'q' } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'Closes at 9' }] } },
      start, delta('It closes '), delta('at nine.'), { type: 'assistant', message: { content: [{ type: 'text', text: 'It closes at nine.' }] } }, result])
    const { t, events, done } = say('when does the park close')
    expect(await done).toEqual({ text: 'Looking. It closes at nine.', usd: 0.02 })
    delete process.env.ANTHROPIC_API_KEY
    expect(events.map(e => e.type === 'text' ? e.text : e.type === 'working' ? e.label : '')).toEqual(['Looking.', 'searching the web', ' It closes ', 'at nine.'])
    expect(saw('env')).toBe('key=\n')
    expect(saw('args')).toContain('--model claude-opus-5-6')
    expect(saw('in')).toMatch(/likes it quiet[^]*Agents: none[^]*Will says now:\nwhen does the park close$/)
    expect(L.history(t.id).map(m => m.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(JSON.stringify(L.history(t.id))).not.toContain('thinking')
    // the next turn gets all of it, what the tool found included
    const next = fakeClaude([start, delta('Yes.'), result])
    await say('sure?', L.thread(t.id)!).done
    expect(next('in')).toContain('Will: when does the park close\n\nOpti: Looking.\n[used WebSearch: {"query":"q"}]\n\nTool: [result: Closes at 9]\n\nOpti: It closes at nine.')
  })
  it('a limit or a crash is an error, with nothing said or saved', async () => {
    fakeClaude([{ type: 'result', is_error: true, result: "You've hit your limit" }])
    const a = say('hi')
    await expect(a.done).rejects.toThrow("You've hit your limit")
    expect(a.events).toEqual([])
    expect(L.history(a.t.id)).toEqual([])
    fakeClaude([], 'echo "no such model" >&2; exit 1')
    await expect(say('hi').done).rejects.toThrow('no such model')
    process.env.PATH = mkdtempSync(join(tmpdir(), 'fleet-empty-'))
    await expect(say('hi').done).rejects.toThrow('ENOENT')
  })
  it('talking over her keeps what she got to', async () => {
    fakeClaude([start, delta('Half of')], 'exec sleep 20')
    const ac = new AbortController()
    const { t, events, done } = say('go on', undefined, ac.signal)
    while (!events.length) await new Promise(r => setTimeout(r, 10))
    ac.abort()
    await expect(done).rejects.toThrow()
    expect(L.history(t.id)).toEqual([{ role: 'user', content: 'go on' }, { role: 'assistant', content: 'Half of (cut off)' }])
  })
  it('is cut at once even when Claude is slow to quit, and when it was cut before it began', async () => {
    fakeClaude([start, delta('Half of')], 'trap "" TERM; sleep 3')
    const ac = new AbortController(), a = say('go on', undefined, ac.signal)
    while (!a.events.length) await new Promise(r => setTimeout(r, 10))
    const t0 = Date.now()
    ac.abort()
    await expect(a.done).rejects.toThrow()
    expect(Date.now() - t0).toBeLessThan(1000)
    const b = say('and this', a.t, ac.signal)
    await expect(b.done).rejects.toThrow()
    expect(L.history(a.t.id).map(m => m.content)).toEqual(['go on', 'Half of (cut off)', 'and this', '(cut off)'])
  })
  it('a voice turn may say a line before a slow tool, and ends that line when the tool starts', async () => {
    const tool = { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name: 'mcp__opti__work' } } }
    const lines = [start, delta('On it.'), tool, tool, start, tool, start, delta('Nine.'), result]
    const texts = (events: Event[]) => events.map(e => e.type === 'text' ? e.text : '')
    const saw = fakeClaude(lines)
    const spoken = say('when does it close', undefined, undefined, true)
    await spoken.done
    expect(texts(spoken.events)).toEqual(['On it.', '\n', 'Nine.'])
    expect(saw('args')).toContain('say one short line first')
    expect(saw('args')).not.toContain('never narrate what you are about to do')
    expect(saw('args')).toContain('answer both together as one request')
    const typed = say('when does it close')
    await typed.done
    expect(texts(typed.events)).toEqual(['On it.', ' Nine.'])
    expect(saw('args')).toContain(O.SYSTEM)
    expect(saw('args')).not.toContain('answer both together as one request')
    expect(O.SYSTEM).toContain('never apologize, never narrate what you are about to do. Use "do"')
  })
  it('a follow-up for her: the mark says so, and is neither spoken nor kept', async () => {
    const saw = fakeClaude([start, delta('<for'), delta('-opti>\n'), delta('\nSunday is '), delta('71.'), { type: 'assistant', message: { content: [{ type: 'text', text: '<for-opti>\n\nSunday is 71.' }] } }, result])
    const a = say('and Sunday', undefined, undefined, true, true)
    expect(await a.done).toEqual({ text: 'Sunday is 71.', usd: 0.02 })
    expect(a.addressed).toHaveBeenCalledOnce()
    expect(a.events.map(e => e.type === 'text' ? e.text : e.type)).toEqual(['Sunday is ', '71.'])
    expect(L.history(a.t.id)).toEqual([{ role: 'user', content: 'and Sunday' }, { role: 'assistant', content: [{ type: 'text', text: 'Sunday is 71.' }] }])
    expect(saw('in')).toContain("or you can't tell, write <not-for-opti> and nothing more")
  })
  it('stops at the verdict when that is all that was wanted', async () => {
    fakeClaude([start, delta('<for-opti> Done, it is stopped.')], 'exec sleep 20')
    const t0 = Date.now(), a = say('yes', undefined, undefined, true, true)
    a.addressed.mockReturnValue(false)
    await a.done
    expect(Date.now() - t0).toBeLessThan(3000)
    expect([a.events, a.addressed.mock.calls.length, L.history(a.t.id)]).toEqual([[], 1, []])
  })
  it('a follow-up without the mark, unsure included, sends and keeps nothing', async () => {
    for (const words of ['<not-for-opti>', 'Hard to say who that was for.', 'That was <for-opti>', '']) {
      fakeClaude([start, delta(words), { type: 'assistant', message: { content: [{ type: 'text', text: words }] } }, result])
      const a = say('wanna go?', undefined, undefined, true, true)
      await a.done
      expect(a.addressed).not.toHaveBeenCalled()
      expect(a.events).toEqual([])
      expect(L.history(a.t.id)).toEqual([])
    }
  })
  it('a follow-up that reaches for a tool before deciding is stopped there', async () => {
    fakeClaude([start, { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name: 'mcp__opti__do' } } }], 'exec sleep 20')
    const t0 = Date.now(), a = say('play', undefined, undefined, true, true)
    await a.done
    expect(Date.now() - t0).toBeLessThan(3000)
    expect([a.events, a.addressed.mock.calls, L.history(a.t.id)]).toEqual([[], [], []])
  })
  it('a transcript stays bounded', () => {
    expect(transcript([{ role: 'user', content: [{ type: 'tool_result', content: 'x'.repeat(9000) }] }]).length).toBeLessThan(4100)
  })
})
