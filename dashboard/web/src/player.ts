import { audioContext, speak, speakOnDevice, stopSpeaking, vlog } from './extras.tsx'

// ---------- audio queue: sentences play back to back, in order, through Web Audio (see extras.tsx for why not <audio>) ----------
// It plays on extras.tsx's AudioContext, the one the Talk/send tap unlocked: a context made later, outside a tap,
// stays silent on iPhones.


export class Player {
  private src: AudioBufferSourceNode | null = null
  private gen = 0
  private draining: Promise<void> = Promise.resolve()
  held = false // paused on your first word
  private go = () => {}
  private gate: Promise<void> | null = null
  onQuiet = () => {} // everything queued so far has played; she may still be working
  spoken = '' // everything Opti has said this turn, to tell her voice from yours (cleared at each new turn)
  enqueue(url: string, text: string) {
    const ctx = audioContext()
    if (this.held) ctx?.suspend().catch(() => {}) // audioContext() just woke it
    const buf = url && ctx ? fetch(url).then(r => r.arrayBuffer()).then(b => ctx.decodeAudioData(b)).catch(() => null) : Promise.resolve(null)
    const gen = this.gen
    // each sentence carries its own turn number, so a stale chain left behind by stop() only ever skips its own items
    this.draining = this.draining.then(() => this.play(buf, text, gen)).catch(() => {})
    const mine = this.draining
    mine.then(() => { if (mine === this.draining) this.onQuiet() })
  }
  private async play(pending: Promise<AudioBuffer | null>, text: string, gen: number) {
    if (gen !== this.gen) return
    const buf = await pending
    await this.gate
    if (gen !== this.gen) return
    this.spoken += ` ${text}`
    const ctx = audioContext()
    if (!ctx) return speak(text) // no Web Audio here: speak() uses the device voice
    // a context that won't resume (iPhone without a fresh tap) must not hold the queue, and plain speak() would wait
    // on that same context: go straight to the device voice
    let timer = 0
    const running = ctx.state === 'running' || await Promise.race([
      ctx.resume().then(() => true, () => false),
      new Promise<boolean>(r => { timer = window.setTimeout(() => r(false), 1500) }),
    ]).finally(() => clearTimeout(timer))
    if (gen !== this.gen) return
    vlog(`sentence ${buf ? 'audio' : 'no audio'} ctx=${ctx.state}${running ? '' : ' → device voice'}`)
    if (!running) return speakOnDevice(text)
    if (!buf) return speak(text) // the sentence's audio didn't come (the context is running): speak() makes it again or falls back
    try {
      await new Promise<void>(resolve => {
        const s = ctx.createBufferSource()
        s.buffer = buf
        s.connect(ctx.destination)
        s.onended = () => resolve()
        this.src = s
        s.start()
      })
    } catch { if (gen === this.gen) return speakOnDevice(text) } // the context just failed: don't go back to it
  }
  /** Resolves when everything queued so far has played. Never rejects. */
  done() { return this.draining }
  /** Waits mid-word for a second word of yours; release() goes on from there. */
  hold() {
    if (this.held) return
    this.held = true
    this.gate = new Promise(r => { this.go = r })
    audioContext()?.suspend().catch(() => {})
    window.speechSynthesis?.pause()
  }
  release() {
    if (!this.held) return
    this.held = false; this.gate = null; this.go()
    audioContext() // wakes it
    window.speechSynthesis?.resume()
  }
  /** Cuts playback and starts a fresh chain, so an item stuck in the old one can't hold up the next turn. */
  stop() { this.gen++; this.draining = Promise.resolve(); try { this.src?.stop() } catch {} ; stopSpeaking(); this.release() }
}
