// Turns Opti's streamed reply into speech one sentence at a time: each finished sentence goes to the voice engine
// while the next is still being written, and comes out as an `audio` event with a short-lived url.
import { randomBytes } from 'node:crypto'
import { Sentences } from './sentences.ts'
import { speech } from './tts.ts'
import type { Emit } from './opti.ts'

export type Voice = { engine: 'kokoro' | 'mac' | 'device'; voice: string; speed: number }

// audio files by id, so the page never sees a path; dropped after 10 minutes
const AUDIO = new Map<string, { file: string; at: number }>()
const TTL = 10 * 60_000
export const audioFile = (id: string) => { const a = AUDIO.get(id); return a && Date.now() - a.at <= TTL ? a.file : undefined }
function register(file: string) {
  const id = randomBytes(8).toString('hex')
  const now = Date.now()
  for (const [k, v] of AUDIO) if (now - v.at > TTL) AUDIO.delete(k)
  AUDIO.set(id, { file, at: now })
  return id
}

export class Speaker {
  private split = new Sentences()
  private seq = 0
  private chain: Promise<void> = Promise.resolve()
  private emit: Emit
  private signal: AbortSignal
  private voice: Voice
  private synth: (text: string, v: Voice) => Promise<string>
  constructor(emit: Emit, signal: AbortSignal, voice: Voice, synth = (text: string, v: Voice) => speech(text, v.engine, v.voice, v.speed)) {
    this.emit = emit; this.signal = signal; this.voice = voice; this.synth = synth
  }

  push(delta: string) { for (const s of this.split.push(delta)) this.say(s) }

  /** Speak whatever is left, then wait for every sentence to be made. */
  async end() {
    const rest = this.split.flush()
    if (rest) this.say(rest)
    await this.chain
  }

  private say(text: string) {
    const seq = ++this.seq
    // ponytail: one sentence at a time keeps Kokoro from thrashing; parallel synthesis if it's ever the bottleneck
    this.chain = this.chain.then(async () => {
      if (this.signal.aborted) return
      let url = ''
      if (this.voice.engine !== 'device') {
        try { url = `/api/opti/audio/${register(await this.synth(text, this.voice))}.m4a` } catch (e) { console.error('opti speech:', (e as Error).message) }
      }
      if (!this.signal.aborted) this.emit({ type: 'audio', url, text, seq })
    })
  }
}
