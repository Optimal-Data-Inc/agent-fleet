import { useEffect, useRef, useState } from 'react'
import { api, type LiveAgent } from './api.ts'
import { activity, STATUS_LABEL } from './components.tsx'
import { copyText } from './files.tsx'
import { elapsed, layout } from './present.ts'
import type { Card, Proposal } from './turn.ts'

/** Approve or decline on the server; resolves to the proposal's new state. */
export const approve = (p: Proposal, ok: boolean) => api.post<{ state: Proposal['state']; result: string }>(`/api/opti/proposals/${p.id}/${ok ? 'approve' : 'decline'}`)

const COLORS = ['var(--accent)', 'var(--good)', 'var(--bad)', 'var(--dim)']
const CHART_H = 140

export function CardView({ card: c, onDismiss }: { card: Card; onDismiss?: () => void }) {
  const close = onDismiss && <button className="opti-dismiss" aria-label="Dismiss card" onClick={onDismiss}>×</button>
  if (c.kind === 'stat') {
    return (
      <div className="proposal opti-card opti-stat">
        {close}
        <div className="opti-stat-title">{c.title}</div>
        <div className="opti-stat-value">{c.value}</div>
        {(c.label || c.delta) && (
          <div className="opti-stat-sub">
            {c.label}{c.label && c.delta ? ' ' : ''}
            {c.delta && <span className={`opti-delta ${c.delta.startsWith('-') ? 'bad' : 'good'}`}>{c.delta}</span>}
          </div>
        )}
        {c.text && <div className="proposal-text">{c.text}</div>}
      </div>
    )
  }
  if (c.kind === 'chart') {
    return (
      <div className="proposal opti-card opti-chart">
        {close}
        <div className="proposal-text"><b>{c.title}</b></div>
        {c.text && <div className="proposal-text">{c.text}</div>}
        <Chart card={c} />
      </div>
    )
  }
  // status, table, and anything the page does not know: title, step, text, rows if any
  return (
    <div className={`proposal opti-card ${c.kind === 'table' ? 'opti-tablecard' : ''}`}>
      {close}
      <div className="proposal-text"><b>{c.title}</b>{c.step && <span className="said-done"> · {c.step}</span>}</div>
      {c.text && <div className="proposal-text">{c.text}</div>}
      {c.kind === 'status' && c.text && <div className="opti-copy"><button type="button" className="btn small tap-copy" onClick={e => copyText(c.text!, e.currentTarget)}>Copy</button></div>}
      {c.kind === 'table' && c.rows && (
        <table className="opti-table">
          {c.columns && <thead><tr>{c.columns.map((h, j) => <th key={j}>{h}</th>)}</tr></thead>}
          <tbody>{c.rows.map((r, j) => <tr key={j}>{r.map((v, n) => <td key={n}>{v}{v && <button type="button" className="cell-copy tap-copy" title="Copy" aria-label={`Copy ${v}`} onClick={e => copyText(v, e.currentTarget)}>⧉</button>}</td>)}</tr>)}</tbody>
        </table>
      )}
    </div>
  )
}

/** Inline SVG sized to its box; geometry from present.ts. */
function Chart({ card }: { card: Card }) {
  const box = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(400)
  useEffect(() => {
    const el = box.current
    if (!el || !('ResizeObserver' in window)) return
    const ro = new ResizeObserver(() => setW(el.clientWidth || 400))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const l = layout(card, w, CHART_H)
  const series = card.series ?? []
  return (
    <div ref={box}>
      {l.empty ? <div className="said-done">no data</div> : (
        <svg className="opti-svg" width={w} height={CHART_H} viewBox={`0 0 ${w} ${CHART_H}`} role="img" aria-label={card.title}>
          {l.ticks.map((t, i) => <g key={i}><line className="grid" x1={36} x2={w - 8} y1={t.y} y2={t.y} /><text x={32} y={t.y + 3} textAnchor="end">{t.label}</text></g>)}
          {l.xlabels.map((x, i) => <text key={i} x={x.x} y={CHART_H - 4} textAnchor="middle">{x.label}</text>)}
          {l.bars.map((b, i) => <rect key={i} x={b.x} y={b.y} width={b.w} height={b.h} rx={2} fill={COLORS[series.findIndex(s => s.name === b.name) % COLORS.length]} />)}
          {l.lines.map((p, i) => <path key={i} d={p.d} fill="none" stroke={COLORS[i % COLORS.length]} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />)}
        </svg>
      )}
      {series.length > 1 && <div className="opti-legend">{series.map((s, i) => <span key={i}><i style={{ background: COLORS[i % COLORS.length] }} />{s.name}</span>)}</div>}
    </div>
  )
}

/** The cards on screen in a grid; nothing when there are none. */
export const CardGrid = ({ cards, onDismiss }: { cards: Record<string, Card>; onDismiss: (key: string) => void }) => {
  const list = Object.entries(cards)
  return list.length ? <div className="opti-cards">{list.map(([k, c]) => <CardView key={k} card={c} onDismiss={() => onDismiss(k)} />)}</div> : null
}

/** A step in progress: the plain one-liner for 2 s, then a card with elapsed time and Cancel. `since` is the turn's first working event. */
export function WorkingCard({ label, since, onCancel, className }: { label: string; since: number; onCancel: () => void; className: string }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
  if (now - since < 2000) return <div className={className}>{label}…</div>
  return (
    <div className="proposal opti-card opti-working">
      <div className="proposal-text"><b>Working</b><span className="said-done"> · {label} · {elapsed(now - since)}</span></div>
      <div className="proposal-actions"><button className="btn small" onClick={onCancel}>Cancel</button></div>
    </div>
  )
}

export function ProposalView({ p, decide }: { p: Proposal; decide: (p: Proposal, approve: boolean) => void }) {
  return (
    <div className={`proposal ${p.state}`}>
      <div className="proposal-text">{p.summary}</div>
      {p.state === 'pending' ? (
        <div className="proposal-actions">
          <button className="btn small primary" onClick={() => decide(p, true)}>Approve</button>
          <button className="btn small" onClick={() => decide(p, false)}>No</button>
        </div>
      ) : <div className="said-done">{p.state === 'approved' ? (p.result || 'approved') : 'declined'}</div>}
    </div>
  )
}

/** Opti's helpers while they run: name, what each is doing, its state. Tap one to open it. */
export function HelperStrip({ helpers, open }: { helpers: LiveAgent[]; open: (hash: string) => void }) {
  if (!helpers.length) return null
  return (
    <div className="helpers" role="group" aria-label="Opti's helpers">
      {helpers.map(a => (
        <button key={a.key} onClick={() => open(`#/agent/${encodeURIComponent(a.name)}`)}>
          <i className={`st-inline st-${a.status}`} /><b>{a.name}</b><span className="what">{activity(a)}</span><span className="state">{STATUS_LABEL[a.status]}</span>
        </button>
      ))}
    </div>
  )
}
