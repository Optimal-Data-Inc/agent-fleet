import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

process.env.FLEET_DIR = mkdtempSync(join(tmpdir(), 'fleet-speaker-'))
const { Speaker, audioFile } = await import('../server/speaker.ts')
type Event = import('../server/opti.ts').Event

const voice = { engine: 'kokoro' as const, voice: 'bm_george', speed: 1 }
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

describe('Speaker', () => {
  it('synthesizes each sentence in order and emits its url', async () => {
    const events: Event[] = []
    const made: string[] = []
    const s = new Speaker(e => events.push(e), new AbortController().signal, voice, async text => { made.push(text); await wait(text.length); return `/tmp/${text.length}.m4a` })
    s.push('Nothing needs you right now. Checkout is')
    s.push(' still importing. Go outside')
    await s.end()
    expect(made).toEqual(['Nothing needs you right now.', 'Checkout is still importing.', 'Go outside'])
    const audio = events.filter(e => e.type === 'audio') as Extract<Event, { type: 'audio' }>[]
    expect(audio.map(a => [a.seq, a.text])).toEqual([[1, 'Nothing needs you right now.'], [2, 'Checkout is still importing.'], [3, 'Go outside']])
    expect(audio.every(a => /^\/api\/opti\/audio\/[a-f0-9]{16}\.m4a$/.test(a.url))).toBe(true)
    expect(audioFile(audio[0].url.split('/').pop()!.replace('.m4a', ''))).toBe('/tmp/28.m4a')
  })
  it('speaks a short line as soon as its newline comes, without waiting for the end', async () => {
    const said: string[] = []
    const s = new Speaker(e => { if (e.type === 'audio') said.push(e.text) }, new AbortController().signal, voice, async () => '/tmp/x.m4a')
    s.push('On it.')
    await wait(5)
    expect(said).toEqual([])
    s.push('\n')
    await wait(5)
    expect(said).toEqual(['On it.'])
    s.push(' Nine.')
    await s.end()
    expect(said).toEqual(['On it.', 'Nine.'])
  })
  it('falls back to the device when synthesis fails, and skips synthesis for the device engine', async () => {
    const events: Event[] = []
    const s = new Speaker(e => events.push(e), new AbortController().signal, voice, async () => { throw new Error('kokoro down') })
    s.push('Something went wrong here. ')
    await s.end()
    expect(events).toEqual([{ type: 'audio', url: '', text: 'Something went wrong here.', seq: 1 }])
    const d = new Speaker(e => events.push(e), new AbortController().signal, { ...voice, engine: 'device' }, async () => { throw new Error('must not be called') })
    d.push('Device only. ')
    await d.end()
    expect(events.at(-1)).toEqual({ type: 'audio', url: '', text: 'Device only.', seq: 1 })
  })
  it('stops synthesizing once aborted', async () => {
    const ac = new AbortController()
    const made: string[] = []
    const s = new Speaker(() => {}, ac.signal, voice, async text => { made.push(text); await wait(20); return '/tmp/x.m4a' })
    s.push('First sentence is here. Second sentence is here. ')
    ac.abort()
    await s.end()
    expect(made.length).toBeLessThanOrEqual(1)
  })
})
