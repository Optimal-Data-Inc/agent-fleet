// Splits streamed text into sentences as it arrives, so each one can be spoken while the next is still being written.
// A sentence ends at . ! ? or : (closing quotes allowed) followed by whitespace, or at a newline.
export class Sentences {
  private buf = ''
  private min: number
  constructor(min = 20) { this.min = min }

  /** Feed a text delta; returns the sentences it completed. */
  push(delta: string): string[] {
    this.buf += delta
    const out: string[] = []
    let from = 0
    for (;;) {
      const m = /[.!?:]["')\]]*(?=\s)|\n/.exec(this.buf.slice(from))
      if (!m) break
      const end = from + m.index + m[0].length
      const s = this.buf.slice(0, end).trim()
      if (m[0] !== '\n' && (s.length < this.min || /\b(Dr|Mr|Mrs|Ms|St|Jr|Sr|vs)\.$/.test(s))) { from = end; continue } // "No." or "Dr." joins what follows
      if (s) out.push(s)
      this.buf = this.buf.slice(end)
      from = 0
    }
    return out
  }

  flush(): string | null {
    const s = this.buf.trim()
    this.buf = ''
    return s || null
  }
}
