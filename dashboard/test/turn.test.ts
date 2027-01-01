import { describe, expect, it } from 'vitest'
import { events, runTurn, type Event } from '../web/src/turn.ts'

const sse = (evs: Event[]) => {
  const enc = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      // one event split across two chunks, to prove the parser buffers
      const lines = evs.map(e => `data: ${JSON.stringify(e)}\n\n`)
      const all = lines.join('')
      c.enqueue(enc.encode(all.slice(0, 20)))
      c.enqueue(enc.encode(all.slice(20)))
      c.close()
    },
  })
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

const stream: Event[] = [
  { type: 'start', thread_id: 7, message_id: 1 },
  { type: 'working', tool: 'fleet', label: 'looking at the fleet' },
  { type: 'text', text: 'Two agents ' },
  { type: 'text', text: 'are running.' },
  { type: 'audio', url: '/api/opti/audio/abc.m4a', text: 'Two agents are running.', seq: 0 },
  { type: 'card', card: { kind: 'status', id: 'c1', title: 'Fleet', text: '2 running' } },
  { type: 'card', card: { kind: 'chart', id: 'c2', title: 'Spend', chart: 'bar', labels: ['Mon'], series: [{ name: 'usd', values: [3] }] } },
  { type: 'ask', proposal: { id: 3, summary: 'Reply yes to checkout', state: 'pending' } },
  { type: 'done', text: 'Two agents are running.', usd: 0.003, end: false, did: ['looked'], brain: 'claude' },
]

describe('events', () => {
  it('parses server-sent events across chunk boundaries', async () => {
    const got: Event[] = []
    for await (const e of events(sse(stream))) got.push(e)
    expect(got).toEqual(stream)
  })
})

describe('runTurn', () => {
  it('posts the turn and calls one handler per event, in order', async () => {
    const calls: string[] = []
    let sent: any
    const doFetch = (async (_url: string, init: RequestInit) => { sent = JSON.parse(init.body as string); return sse(stream) }) as unknown as typeof fetch
    await runTurn('what is running', { threadId: 7, device: 'mac', voice: true }, {
      start: id => calls.push(`start ${id}`),
      working: l => calls.push(`working ${l}`),
      text: t => calls.push(`text ${t}`),
      audio: (url, t) => calls.push(`audio ${url} ${t}`),
      card: c => calls.push(`card ${c.title}`),
      ask: p => calls.push(`ask ${p.id}`),
      done: e => calls.push(`done ${e.brain} ${e.did.join(',')}`),
    }, new AbortController().signal, doFetch)
    expect(sent).toEqual({ text: 'what is running', thread_id: 7, device: 'mac', voice: true })
    expect(calls).toEqual([
      'start 7', 'working looking at the fleet', 'text Two agents ', 'text are running.',
      'audio /api/opti/audio/abc.m4a Two agents are running.', 'card Fleet', 'card Spend', 'ask 3', 'done claude looked',
    ])
  })
  it('throws the server text on a failed request and stays quiet once aborted', async () => {
    const doFetch = (async () => new Response("didn't catch that", { status: 400 })) as unknown as typeof fetch
    await expect(runTurn('x', { device: 'web' }, {}, new AbortController().signal, doFetch)).rejects.toThrow("didn't catch that")
    const ac = new AbortController()
    const calls: string[] = []
    const slow = (async () => { ac.abort(); return sse(stream) }) as unknown as typeof fetch
    await runTurn('x', { device: 'web' }, { text: t => calls.push(t) }, ac.signal, slow)
    expect(calls).toEqual([])
  })
  it('a turn cut off before the server has it still gets there', async () => {
    const ac = new AbortController()
    let onWay: AbortSignal | undefined, sent: any
    const doFetch = (async (_url: string, init: RequestInit) => { ac.abort(); onWay = init.signal!; sent = { body: JSON.parse(init.body as string), aborted: onWay.aborted }; return sse(stream) }) as unknown as typeof fetch
    await runTurn('x', { device: 'web', voice: true, interrupts: true }, {}, ac.signal, doFetch)
    expect(sent).toMatchObject({ body: { text: 'x', interrupts: true }, aborted: false })
    expect(onWay!.aborted).toBe(true) // then the stream is dropped
  })
})
