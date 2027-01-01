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

// ---------- talking over her: the same rules and cases as app/Shared/Opti.swift and dashboard/mac/opti/Speech.swift ----------

const TRAILING = new Set(['and', 'or', 'but', 'so', 'then', 'because', 'like', 'um', 'uh', 'if', 'when', 'that', 'which', 'with', 'to', 'the', 'a'])
export type Patience = { mac_pause_ms: number; mac_think_ms: number; mac_silence_ms: number }
/** How much silence after `text` ends your turn (Settings → Opti on Mac): longer when you trailed off, never past the ceiling. */
export function waitMs(text: string, p: Patience): number {
  const last = text.toLowerCase().match(WORD)?.at(-1) ?? ''
  return Math.min(p.mac_pause_ms + (TRAILING.has(last) ? p.mac_think_ms : 0), p.mac_silence_ms)
}

export const SECOND_WORD_MS = 1000
/** What `count` words that aren't hers mean: while she speaks the first pauses her and a second stops her; silent, it takes three. */
export function yieldTo(count: number, speaking: boolean): 'ignore' | 'pause' | 'stop' {
  if (speaking) return count >= 2 ? 'stop' : count === 1 ? 'pause' : 'ignore'
  return count >= 3 ? 'stop' : 'ignore'
}

const WORD = /[\p{L}\p{M}\p{N}'’]+/gu
/** Which words of `heard` aren't her own voice coming back: her echo keeps her order, so what doesn't line up is you. */
export function notHers(heard: string, spoken: string): number[] {
  const norm = (s: string) => (s.match(WORD) ?? []).map(w => w.toLowerCase().replaceAll('’', "'"))
  const h = norm(heard), s = norm(spoken)
  // longest in-order match: len[i][j] is how many words of h from i line up with s from j
  const len = Array.from({ length: h.length + 1 }, () => new Uint16Array(s.length + 1))
  for (let i = h.length - 1; i >= 0; i--) for (let j = s.length - 1; j >= 0; j--)
    len[i][j] = h[i] === s[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1])
  const out: number[] = []
  for (let i = 0, j = 0; i < h.length;) {
    if (j < s.length && h[i] === s[j]) { i++; j++ }
    else if (j < s.length && len[i][j + 1] >= len[i + 1][j]) j++
    else out.push(i++)
  }
  return out
}
/** The words of `heard` that are yours, without hers in between. */
export function stray(heard: string, spoken: string, first = Infinity): string {
  const w = heard.match(WORD) ?? []
  return notHers(heard, spoken).slice(0, first).map(i => w[i]).join(' ')
}
/** What you said: the strays from before, then all of `heard` from your first word past them. Empty when it is all her. */
export function yours(heard: string, spoken: string, past = 0, kept = ''): string {
  const mine = notHers(heard, spoken)
  if (!mine.length) return ''
  const n = Math.min(past, mine.length - 1) // the recogniser took a word back: what is left still goes
  return [kept, stray(heard, spoken, n), heard.slice([...heard.matchAll(WORD)][mine[n]].index)].filter(Boolean).join(' ')
}

export type Said = { who: 'you' | 'bot'; text: string; cut?: boolean; meta?: { proposals?: unknown[] } }
/** Your message on screen. After a reply you cut off it continues your last bubble and the half-answer goes, unless that
 *  holds a card waiting for your OK. Display only: the server has both parts and joins them itself. */
export function adding<T extends Said>(text: string, lines: T[]): T[] {
  const half = lines.at(-1), mine = lines.at(-2)
  if (!half?.cut || half.meta?.proposals?.length || mine?.who !== 'you') return [...lines, { who: 'you', text } as T]
  return [...lines.slice(0, -2), { ...mine, text: `${mine.text} ${text}` }]
}
