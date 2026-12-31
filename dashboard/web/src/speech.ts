// Text helpers for Opti's voice: pure, so they're tested in test/opti.test.ts.

/** One transcript from a recognition's results. iOS sometimes repeats the whole phrase in each result instead of
 * adding to it, so a result that already contains what came before replaces it. */
export function joinResults(parts: string[]): string {
  return parts.reduce((acc, p) => (p.trim().startsWith(acc.trim()) ? p.trim() : `${acc} ${p.trim()}`), '').trim()
}

/** Sentences grouped into chunks of about 160 characters: the first one is made and playing while the rest are made. */
export function speechChunks(text: string): string[] {
  const sentences = text.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [text]
  const out: string[] = []
  for (const s of sentences) {
    if (out.length && out[out.length - 1].length + s.length <= 160 && out.length > 1) out[out.length - 1] += s
    else out.push(s)
  }
  return out.map(c => c.trim()).filter(Boolean)
}

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(Boolean)

/** True when what the mic heard is just Opti's own voice: every word of it is in what Opti has said this turn.
 * ponytail: word-set containment; a proper echo canceller if the Mac's speakers keep tripping it. */
export function isEcho(heard: string, spoken: string): boolean {
  const said = new Set(words(spoken))
  return words(heard).every(w => said.has(w))
}
