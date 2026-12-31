// The Docs tab: notes in the folders picked in Settings. Plans waiting to be done (each can start an agent), what changed
// lately, a folder list, search, and a map of which notes link to which. A note opens with the notes linking to it, and
// can be edited by hand; saving refuses if an agent changed the file meanwhile.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Markdown } from './agents.tsx'
import { api, usePoll } from './api.ts'
import { ago, BackTo, COLORS } from './components.tsx'
import { FileOpener, FileViewer } from './files.tsx'

export type Doc = { root: string; rel: string; path: string; title: string; mtime: number; plan: boolean }
type Note = Doc & { text: string; linkedFrom: Doc[] }
export const DOC_VIEWS = ['plans', 'recent', 'folders', 'search', 'map'] as const
export type DocView = (typeof DOC_VIEWS)[number]
const LABEL: Record<DocView, string> = { plans: 'Plans', recent: 'Recent', folders: 'Folders', search: 'Search', map: 'Map' }
export const docHash = (view: string, path = '') => `#/docs/${view}${path ? `/${encodeURIComponent(path)}` : ''}`
const where = (d: Doc) => d.rel.split('/').slice(0, -1).join('/') || d.root.split('/').pop()

function Row({ d, on, extra }: { d: Doc; on: boolean; extra?: string }) {
  return (
    <a className={`file-hit doc-row ${on ? 'on' : ''}`} href={docHash(location.hash.split('/')[2] || 'plans', d.path)}>
      <b>{d.title}</b>
      <span>{where(d)} · {ago(d.mtime)} ago</span>
      {extra && <span className="doc-snip">{extra}</span>}
    </a>
  )
}

/** The middle pane: the views along the top, and the list for the one picked. */
export function DocsPane({ view, selected, onError }: { view: DocView; selected: string; onError: (e: Error) => void }) {
  const docs = usePoll<Doc[]>('/api/docs', 15000, onError)
  const all = docs.data ?? []
  return (
    <section className="list ideas docs">
      <div className="lh"><BackTo href="#/more" /><h4>Docs</h4></div>
      <div className="tabs-row" role="tablist">
        {DOC_VIEWS.map(v => <button key={v} role="tab" aria-selected={v === view} onClick={() => (location.hash = docHash(v))}>{LABEL[v]}</button>)}
      </div>
      <div className="scroll">
        {docs.data && !all.length ? <div className="empty">No notes yet. Add a folder of notes under <a href="#/settings">Settings → Docs folders</a>.</div>
          : !docs.data ? <div className="empty">{docs.error || 'Loading…'}</div>
          : view === 'plans' ? <>{all.filter(d => d.plan).map(d => <Row key={d.path} d={d} on={d.path === selected} />)}
              {!all.some(d => d.plan) && <div className="empty">No plans waiting. Plans are notes in a <code>plans/pending/</code> folder.</div>}</>
          : view === 'recent' ? all.slice(0, 100).map(d => <Row key={d.path} d={d} on={d.path === selected} />)
          : view === 'folders' ? <Folders docs={all} selected={selected} />
          : view === 'search' ? <Search selected={selected} onError={onError} />
          : <div className="empty">The map is on the right. Tap a dot to open that note.</div>}
      </div>
    </section>
  )
}

/** Tap through folders that hold notes. */
function Folders({ docs, selected }: { docs: Doc[]; selected: string }) {
  const roots = [...new Set(docs.map(d => d.root))]
  const [at, setAt] = useState(() => selected ? selected.split('/').slice(0, -1).join('/') : '')
  const dir = at && docs.some(d => d.path.startsWith(at + '/')) ? at : roots.length === 1 ? roots[0] : ''
  if (!dir) return <>{roots.map(r => <button key={r} className="file-hit" onClick={() => setAt(r)}><b>📁 {r.split('/').pop()}</b><span>{r}</span></button>)}</>
  const inside = docs.filter(d => d.path.startsWith(dir + '/')).map(d => ({ d, rest: d.path.slice(dir.length + 1) }))
  const subs = [...new Set(inside.filter(x => x.rest.includes('/')).map(x => x.rest.split('/')[0]))].sort()
  const up = roots.includes(dir) ? (roots.length > 1 ? '' : null) : dir.split('/').slice(0, -1).join('/')
  return (
    <>
      <div className="grp">{up !== null && <button className="btn small" onClick={() => setAt(up)}>‹ Up</button>} {dir.split('/').pop()}</div>
      {subs.map(s => <button key={s} className="file-hit" onClick={() => setAt(`${dir}/${s}`)}><b>📁 {s}</b><span>{((c: number) => `${c} note${c === 1 ? '' : 's'}`)(inside.filter(x => x.rest.startsWith(s + '/')).length)}</span></button>)}
      {inside.filter(x => !x.rest.includes('/')).sort((a, b) => a.rest.localeCompare(b.rest)).map(({ d }) => <Row key={d.path} d={d} on={d.path === selected} />)}
    </>
  )
}

function Search({ selected, onError }: { selected: string; onError: (e: Error) => void }) {
  const [q, setQ] = useState(() => sessionStorage.getItem('fleet.docsQ') ?? '')
  const [hits, setHits] = useState<(Doc & { snippet: string })[] | null>(null)
  useEffect(() => {
    try { sessionStorage.setItem('fleet.docsQ', q) } catch {}
    if (!q.trim()) { setHits(null); return }
    const t = setTimeout(() => api.get<typeof hits>(`/api/docs/search?q=${encodeURIComponent(q)}`).then(setHits).catch(onError), 250)
    return () => clearTimeout(t)
  }, [q, onError])
  return (
    <>
      <div className="search"><input value={q} onChange={e => setQ(e.target.value)} placeholder="Search inside every note…" autoFocus enterKeyHint="search" /></div>
      {hits?.map(h => <Row key={h.path} d={h} on={h.path === selected} extra={h.snippet} />)}
      {hits && !hits.length && <div className="empty">No notes contain “{q}”.</div>}
    </>
  )
}

/** One note: formatted, with Start agent and Done on a plan, Edit, and the notes that link here. */
export function NoteView({ path, view, onBack, onStart, onError }: {
  path: string; view: DocView; onBack: () => void; onStart: (cwd: string, prompt: string) => void; onError: (e: Error) => void
}) {
  const [n, setN] = useState<Note | null>(null)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const load = () => api.get<Note>(`/api/docs/note?path=${encodeURIComponent(path)}`).then(x => { setN(x); setError('') }).catch(e => setError(e.message))
  useEffect(() => { setN(null); setDraft(null); load() }, [path]) // eslint-disable-line react-hooks/exhaustive-deps
  const save = () => {
    setSaving(true)
    api.put('/api/docs/file', { path: n!.path, text: draft, mtime: n!.mtime }).then(() => { setDraft(null); load() }).catch(onError).finally(() => setSaving(false))
  }
  const dir = path.split('/').slice(0, -1).join('/')
  // a link to another note opens it here; anything else (code, a note outside home's reach) opens in the file viewer
  const [viewer, setViewer] = useState('')
  const open = (p: string) => api.get<{ path: string }>(`/api/files/read?cwd=${encodeURIComponent(dir)}&path=${encodeURIComponent(p)}`)
    .then(f => /\.md$/i.test(f.path) ? (location.hash = docHash(view, f.path)) : setViewer(p)).catch(() => setViewer(p))
  return (
    <main className="det settings note">
      <header className="dh">
        <button className="back" onClick={onBack} aria-label="Back">‹</button>
        <div className="dh-text"><div className="t">{n?.title ?? path.split('/').pop()}</div>{n && <div className="meta">{n.rel} · changed {ago(n.mtime)} ago</div>}</div>
        {n && draft === null && <>
          {n.plan && <button className="btn small primary" onClick={() => onStart(n.root, `Carry out the plan in \`${n.rel}\`. Read the project's agent instructions first. Delete the plan file when it's finished.`)}>Start agent</button>}
          {n.plan && <button className="btn small" title="Move it out of the waiting plans, into plans/done/" onClick={() => api.post('/api/docs/plan/done', { path: n.path }).then(onBack).catch(onError)}>Done</button>}
          {n.root && <button className="btn small" onClick={() => setDraft(n.text)}>Edit</button>}
        </>}
        {draft !== null && <>
          <button className="btn small" onClick={() => setDraft(null)}>Cancel</button>
          <button className="btn small primary" disabled={saving || draft === n?.text} onClick={save}>{saving ? 'Saving…' : 'Save'}</button>
        </>}
      </header>
      <div className="set-scroll">
        {error ? <div className="empty">{error}</div> : !n ? <div className="empty">Opening…</div>
          : draft !== null ? <textarea className="note-edit" value={draft} onChange={e => setDraft(e.target.value)} spellCheck autoFocus />
          : <FileOpener.Provider value={open}><div className="file-md bubble assistant note-md"><Markdown text={n.text} /></div></FileOpener.Provider>}
        {n && draft === null && n.root && <>
          <div className="grp">Linked from {n.linkedFrom.length ? `(${n.linkedFrom.length})` : ''}</div>
          {n.linkedFrom.map(d => <Row key={d.path} d={d} on={false} />)}
          {!n.linkedFrom.length && <p className="hint">No other note links here yet.</p>}
        </>}
      </div>
      {viewer && <FileViewer cwd={dir} path={viewer} onClose={() => setViewer('')} />}
    </main>
  )
}

/** Spring layout: linked notes pull together, every note pushes the others away, and a light pull to the middle
 *  keeps separate clusters on screen. */
function layout(n: number, edges: [number, number][], tall = 1) {
  const k = 40
  const p = Array.from({ length: n }, (_, i) => [Math.cos(i * 2.4) * 8 * Math.sqrt(i + 1), Math.sin(i * 2.4) * 8 * Math.sqrt(i + 1)])
  // ponytail: all pairs every step, fine for a few hundred notes; a quadtree past that
  for (let step = 0, t = 40; step < 300; step++, t *= 0.985) {
    const d = p.map(() => [0, 0])
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const x = p[i][0] - p[j][0], y = p[i][1] - p[j][1], f = (k * k) / Math.max(x * x + y * y, 0.01)
      d[i][0] += x * f; d[i][1] += y * f; d[j][0] -= x * f; d[j][1] -= y * f
    }
    for (const [a, b] of edges) {
      const x = p[a][0] - p[b][0], y = p[a][1] - p[b][1], f = 0.1 * Math.hypot(x, y) / k // weak springs, or busy notes crush their cluster
      d[a][0] -= x * f; d[a][1] -= y * f; d[b][0] += x * f; d[b][1] += y * f
    }
    for (let i = 0; i < n; i++) {
      d[i][0] -= p[i][0] * 0.5 * Math.sqrt(tall); d[i][1] -= p[i][1] * 0.5 / Math.sqrt(tall)
      const m = Math.hypot(d[i][0], d[i][1]) || 1, s = Math.min(m, t) / m
      p[i][0] += d[i][0] * s; p[i][1] += d[i][1] * s
    }
  }
  return p
}

type Box = { x: number; y: number; w: number; h: number }
const ease = (t: number) => 1 - (1 - t) ** 3
/** Runs frame(0→1, eased) over ms; returns a stop function. */
function tween(ms: number, frame: (e: number) => void) {
  const t0 = performance.now()
  let id = requestAnimationFrame(function tick(now) {
    const t = Math.min(1, (now - t0) / ms)
    frame(ease(t))
    if (t < 1) id = requestAnimationFrame(tick)
  })
  return () => cancelAnimationFrame(id)
}
const folderOf = (d: Doc) => `${d.root}|${d.rel.includes('/') ? d.rel.split('/')[0] : ''}`
const folderName = (key: string) => key.split('|')[1] || key.split('|')[0].split('/').pop() || '~'

/** Every note that links or is linked, as dots joined by lines, colored by top folder. Drag to move, pinch or scroll to
 *  zoom; tap a dot to light up what it links to, tap it again (or Open) to read it. */
export function DocsMap({ onBack, onError }: { onBack: () => void; onError: (e: Error) => void }) {
  const [g, setG] = useState<{ nodes: Doc[]; edges: [number, number][]; unlinked: number } | null>(null)
  const [vb, setVb] = useState<Box | null>(null)
  const [grow, setGrow] = useState(0) // 0→1 while the map blooms out from the middle
  const [sel, setSel] = useState(-1)
  const [only, setOnly] = useState('') // one folder lit up, or '' for all
  const svg = useRef<SVGSVGElement>(null)
  const fit = useRef<Box | null>(null)
  const stopFly = useRef<() => void>(() => {})
  useEffect(() => { api.get<typeof g>('/api/docs/graph').then(setG).catch(onError) }, [onError])
  const pos = useMemo(() => (g ? layout(g.nodes.length, g.edges, Math.min(2, Math.max(0.6, innerHeight / innerWidth))) : []), [g])
  const m = useMemo(() => {
    if (!g) return null
    const adj = g.nodes.map(() => new Set<number>())
    for (const [a, b] of g.edges) { adj[a].add(b); adj[b].add(a) }
    const key = g.nodes.map(folderOf), tops = [...new Set(key)]
    const xs = pos.map(p => p[0]), ys = pos.map(p => p[1]), pad = 60
    const x = Math.min(...xs) - pad, y = Math.min(...ys) - pad
    return { adj, key, tops, top4: new Set([...adj.keys()].sort((a, b) => adj[b].size - adj[a].size).slice(0, 4)),
      bounds: { x, y, w: Math.max(...xs) + pad - x, h: Math.max(...ys) + pad - y } }
  }, [g, pos])

  // fit the whole map to the screen, then bloom it out
  useLayoutEffect(() => {
    if (!m || !svg.current) return
    const r = svg.current.getBoundingClientRect(), b = m.bounds, s = Math.max(b.w / r.width, b.h / r.height)
    fit.current = { x: b.x + b.w / 2 - (r.width * s) / 2, y: b.y + b.h / 2 - (r.height * s) / 2, w: r.width * s, h: r.height * s }
    setVb(fit.current)
    return tween(900, setGrow)
  }, [m])

  const zoomAt = (px: number, py: number, f: number) => setVb(v => {
    if (!v || !fit.current || !svg.current) return v
    const r = svg.current.getBoundingClientRect(), s = v.w / r.width, wx = v.x + (px - r.left) * s, wy = v.y + (py - r.top) * s
    const w = Math.min(fit.current.w * 1.5, Math.max(fit.current.w / 15, v.w / f)), k = w / v.w
    return { x: wx - (wx - v.x) * k, y: wy - (wy - v.y) * k, w, h: v.h * k }
  })
  const flyTo = (to: Box) => {
    stopFly.current()
    const from = vb!
    stopFly.current = tween(450, e => setVb({ x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, w: from.w + (to.w - from.w) * e, h: from.h + (to.h - from.h) * e }))
  }
  const focus = (i: number) => {
    setSel(i)
    if (!vb || !fit.current) return
    const w = Math.min(vb.w, fit.current.w / 2.5), h = (vb.h * w) / vb.w
    flyTo({ x: pos[i][0] - w / 2, y: pos[i][1] - h / 2, w, h })
  }

  // scroll / trackpad pinch to zoom (needs a non-passive listener to stop the page scrolling)
  useEffect(() => {
    const el = svg.current
    if (!el) return
    const wheel = (e: WheelEvent) => { e.preventDefault(); stopFly.current(); zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002))) }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [m])

  // one finger drags, two pinch; a touch that barely moved is a tap
  const pts = useRef(new Map<number, [number, number]>())
  const tap = useRef({ moved: 0, node: -1 })
  const down = (e: React.PointerEvent) => {
    stopFly.current()
    e.currentTarget.setPointerCapture(e.pointerId)
    pts.current.set(e.pointerId, [e.clientX, e.clientY])
    const hit = (e.target as Element).closest('[data-i]')
    tap.current = { moved: pts.current.size > 1 ? 99 : 0, node: hit ? Number(hit.getAttribute('data-i')) : -1 }
  }
  const move = (e: React.PointerEvent) => {
    const prev = pts.current.get(e.pointerId)
    if (!prev || !svg.current) return
    const [x, y] = [e.clientX, e.clientY], other = [...pts.current].find(([id]) => id !== e.pointerId)?.[1]
    const share = other ? 0.5 : 1, s = (vb?.w ?? 0) / svg.current.getBoundingClientRect().width
    setVb(v => v && { ...v, x: v.x - (x - prev[0]) * share * s, y: v.y - (y - prev[1]) * share * s })
    if (other) {
      const before = Math.hypot(prev[0] - other[0], prev[1] - other[1]), after = Math.hypot(x - other[0], y - other[1])
      if (before > 0) zoomAt((x + other[0]) / 2, (y + other[1]) / 2, after / before)
    }
    tap.current.moved += Math.abs(x - prev[0]) + Math.abs(y - prev[1])
    pts.current.set(e.pointerId, [x, y])
  }
  const up = (e: React.PointerEvent) => {
    pts.current.delete(e.pointerId)
    if (pts.current.size || tap.current.moved > 8 || !g) return
    const i = tap.current.node
    if (i >= 0 && i === sel) location.hash = docHash('map', g.nodes[i].path)
    else if (i >= 0) focus(i)
    else setSel(-1)
  }

  if (!g) return <main className="det settings"><div className="empty">Drawing the map…</div></main>
  if (!g.nodes.length || !m) return <main className="det settings"><div className="empty">No notes link to each other yet. When a note mentions another note's file name or path, they're joined here.</div></main>
  const color = (i: number) => COLORS[1 + (m.tops.indexOf(m.key[i]) % (COLORS.length - 1))]
  const base = Math.max(m.bounds.w, m.bounds.h) / 70 // dot size, in map units: dots grow as you zoom
  const px = vb && svg.current ? vb.w / svg.current.getBoundingClientRect().width : 1 // one screen pixel, in map units
  const zoom = vb && fit.current ? fit.current.w / vb.w : 1
  const near = sel >= 0 ? m.adj[sel] : null
  const lit = (i: number) => (!near || i === sel || near.has(i)) && (!only || m.key[i] === only)
  const named = (i: number) => i === sel || near?.has(i) || (!near && ((m.top4.has(i) && zoom > 1.3) || zoom > 3.5 || (zoom > 1.8 && m.adj[i].size > 2)))
  const at = (i: number) => [pos[i][0] * grow, pos[i][1] * grow]
  const d = sel >= 0 ? g.nodes[sel] : null
  return (
    <main className="det settings docs-map">
      <header className="dh">
        <button className="back" onClick={onBack} aria-label="Back">‹</button>
        <div className="dh-text"><div className="t">Map</div><div className="meta">{g.nodes.length} linked notes · {g.unlinked} with no links</div></div>
        <input className="map-find" list="map-notes" placeholder="Find a note" aria-label="Find a note"
          onChange={e => { const i = g.nodes.findIndex(n => n.title === e.target.value); if (i >= 0) { focus(i); e.target.value = ''; e.target.blur() } }} />
        <datalist id="map-notes">{g.nodes.map(n => <option key={n.path} value={n.title} />)}</datalist>
      </header>
      <div className="map-legend">
        {m.tops.map(t => (
          <button key={t} className={`chip-f ${only === t ? 'on' : ''}`} onClick={() => setOnly(only === t ? '' : t)}>
            <i style={{ background: COLORS[1 + (m.tops.indexOf(t) % (COLORS.length - 1))] }} />{folderName(t)}
          </button>
        ))}
      </div>
      <div className="map-scroll">
        <svg ref={svg} viewBox={vb ? `${vb.x} ${vb.y} ${vb.w} ${vb.h}` : undefined} role="img" aria-label="Map of linked notes"
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={e => pts.current.delete(e.pointerId)}>
          <defs><filter id="map-glow" x="-1" y="-1" width="3" height="3"><feGaussianBlur stdDeviation={6 * px} /></filter></defs>
          {g.edges.map(([a, b], i) => {
            const on = a === sel || b === sel
            return <line key={i} x1={at(a)[0]} y1={at(a)[1]} x2={at(b)[0]} y2={at(b)[1]} strokeWidth={(on ? 2 : 1) * px}
              className={on ? 'edge on' : lit(a) && lit(b) && !near ? 'edge' : 'edge dim'} />
          })}
          {g.nodes.map((n, i) => {
            const [x, y] = at(i), r = (base * (0.35 + Math.sqrt(m.adj[i].size) * 0.18)) / Math.sqrt(zoom) // dots grow slower than the zoom
            return (
              <g key={n.path} className="node" data-i={i} opacity={lit(i) ? 1 : 0.15}>
                {(i === sel || near?.has(i)) && <circle cx={x} cy={y} r={r * 1.6} fill={color(i)} filter="url(#map-glow)" opacity={0.7} />}
                {i === sel && <circle cx={x} cy={y} r={r * 1.4} fill="none" stroke={color(i)} strokeWidth={1.5 * px} className="ring" />}
                <circle cx={x} cy={y} r={Math.max(r, 5 * px)} fill={color(i)} />
                <circle cx={x} cy={y} r={Math.max(r, 14 * px)} fill="transparent" /* a bigger target for fingers */ />
                {named(i) && <text x={x} y={y - r - 5 * px} fontSize={12 * px} textAnchor="middle" className="map-label">{n.title.length > 34 ? `${n.title.slice(0, 32)}…` : n.title}</text>}
              </g>
            )
          })}
        </svg>
        <button className="btn small map-fit" onClick={() => { setSel(-1); fit.current && flyTo(fit.current) }} aria-label="Show the whole map">Fit</button>
        {d && (
          <div className="map-card">
            <div className="map-card-h">
              <i style={{ background: color(sel) }} />
              <b>{d.title}</b>
              <button className="x" onClick={() => setSel(-1)} aria-label="Close">×</button>
            </div>
            <div className="hint">{where(d)} · {near!.size} link{near!.size === 1 ? '' : 's'} · {ago(d.mtime)} ago</div>
            <div className="map-chips">{[...near!].map(j => <button key={j} className="chip-f" onClick={() => focus(j)}><i style={{ background: color(j) }} />{g.nodes[j].title}</button>)}</div>
            <a className="btn primary" href={docHash('map', d.path)}>Open note</a>
          </div>
        )}
      </div>
    </main>
  )
}
