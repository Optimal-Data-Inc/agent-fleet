// The pure parts of Present mode: chart geometry, elapsed formatting and the "wide" rule. No DOM, so cards.tsx, the
// HUD, the web panel and the tests share it.
import type { Card } from './turn.ts'

export type Layout = {
  ticks: { y: number; label: string }[]
  xlabels: { x: number; label: string }[]
  lines: { name: string; d: string }[]
  bars: { name: string; x: number; y: number; w: number; h: number }[]
  empty: boolean
}
const PAD = { l: 40, r: 8, t: 8, b: 18 }
const LABEL_PX = 60 // room one x label needs
const r1 = (n: number) => Math.round(n * 10) / 10

/** A "nice" step (1, 2 or 5 times a power of ten) giving about `n` intervals across `span`. */
export function niceStep(span: number, n = 2): number {
  const raw = span / n
  const mag = 10 ** Math.floor(Math.log10(raw))
  const f = raw / mag
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * mag
}
export const fmt = (v: number) => (Math.abs(v) >= 1000 ? `${+(v / 1000).toFixed(1)}k` : `${+v.toFixed(2)}`)

export function layout(c: Card, w: number, h: number): Layout {
  const series = (c.series ?? []).filter(s => Array.isArray(s?.values) && s.values.length)
  if (!series.length) return { ticks: [], xlabels: [], lines: [], bars: [], empty: true }
  const labels = c.labels ?? []
  const all = series.flatMap(s => s.values)
  let lo = Math.min(0, ...all), hi = Math.max(0, ...all)
  if (lo === hi) hi = lo + 1
  const step = niceStep(hi - lo)
  lo = Math.floor(lo / step) * step
  hi = Math.ceil(hi / step) * step
  const n = Math.max(labels.length, ...series.map(s => s.values.length))
  const iw = w - PAD.l - PAD.r, ih = h - PAD.t - PAD.b
  const y = (v: number) => PAD.t + ih - ((v - lo) / (hi - lo)) * ih
  const unit = (v: number) => (c.unit === '$' ? `$${fmt(v)}` : `${fmt(v)}${c.unit ?? ''}`)
  const ticks: Layout['ticks'] = []
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push({ y: r1(y(v)), label: unit(v) })
  const bar = c.chart === 'bar'
  const slot = iw / Math.max(1, bar ? n : n - 1)
  const cx = (i: number) => PAD.l + (bar ? (i + 0.5) * slot : n === 1 ? iw / 2 : i * slot)
  const pts = labels.map((label, i) => ({ x: r1(cx(i)), label }))
  const lastX = pts.length ? pts[pts.length - 1].x : 0
  let prev = -Infinity
  const xlabels = pts.filter((p, i) => {
    const keep = i === 0 || i === pts.length - 1 || (p.x - prev >= LABEL_PX && lastX - p.x >= LABEL_PX)
    if (keep) prev = p.x
    return keep
  })
  const lines: Layout['lines'] = []
  const bars: Layout['bars'] = []
  if (bar) {
    const bw = (slot * 0.7) / series.length
    series.forEach((s, k) => s.values.forEach((v, i) => {
      const top = y(Math.max(v, 0)), base = y(Math.min(v, 0))
      bars.push({ name: s.name, x: r1(PAD.l + i * slot + slot * 0.15 + k * bw), y: r1(top), w: r1(bw), h: r1(Math.max(base - top, 1)) })
    }))
  } else {
    for (const s of series) lines.push({ name: s.name, d: s.values.map((v, i) => `${i ? 'L' : 'M'}${r1(cx(i))},${r1(y(v))}`).join(' ') })
  }
  return { ticks, xlabels, lines, bars, empty: false }
}

export const elapsed = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }
export const wantsWide = (cards: Card[]) => cards.length >= 2 || cards.some(c => c.kind === 'chart')
