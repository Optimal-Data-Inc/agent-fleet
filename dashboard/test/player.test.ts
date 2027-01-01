import { beforeEach, describe, expect, it, vi } from 'vitest'

// an audio context that plays nothing: each sentence ends when the test says so
const ctx = { state: 'running', started: 0, end: () => {}, destination: {},
  suspend: async () => { ctx.state = 'suspended' }, resume: async () => { ctx.state = 'running' },
  decodeAudioData: async () => ({}),
  createBufferSource: () => { const s = { onended: () => {}, connect() {}, start() { ctx.started++; ctx.end = () => s.onended() }, stop() { s.onended() } }; return s } }
vi.mock('../web/src/extras.tsx', () => ({ audioContext: () => { ctx.resume(); return ctx }, speak: async () => {}, speakOnDevice: async () => {}, stopSpeaking: () => {}, vlog: () => {} }))
vi.stubGlobal('window', globalThis)
vi.stubGlobal('fetch', async () => new Response('x'))
const { Player } = await import('../web/src/player.ts')
const tick = () => new Promise(r => setTimeout(r, 5))

describe('Player', () => {
  beforeEach(() => { ctx.started = 0; ctx.state = 'running' })
  it('waits on your first word, also for a sentence that arrives meanwhile, and goes on', async () => {
    const p = new Player(), quiet = vi.fn()
    p.onQuiet = quiet
    p.enqueue('/a', 'One.'); await tick()
    expect(ctx.started).toBe(1)
    p.hold()
    p.enqueue('/b', 'Two.'); await tick()
    expect(ctx.state).toBe('suspended')
    ctx.end(); await tick()
    expect(ctx.started).toBe(1)
    p.release(); await tick()
    expect([ctx.state, ctx.started, quiet.mock.calls.length]).toEqual(['running', 2, 0])
    ctx.end(); await tick()
    expect(quiet).toHaveBeenCalledTimes(1)
  })
  it('stopped while it waits: nothing more plays, and the next turn does', async () => {
    const p = new Player()
    p.enqueue('/a', 'One.'); await tick()
    p.hold(); p.enqueue('/b', 'Two.'); p.stop(); await tick()
    expect([ctx.state, ctx.started]).toEqual(['running', 1])
    p.enqueue('/c', 'Three.'); await tick()
    expect(ctx.started).toBe(2)
  })
})
