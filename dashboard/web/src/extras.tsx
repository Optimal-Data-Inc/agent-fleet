import { useEffect, useMemo, useState } from 'react'
import { speechChunks } from './speech.ts'
import { api, remember, type Conversation, type Idea, type List, type LiveAgent } from './api.ts'
import { ChatView, ConversationRow } from './agents.tsx'
import { untag } from './areas.ts'
import { activity, ago, Avatar, BackTo, SearchIcon, toolLabel } from './components.tsx'

// ---------- history ----------

export function HistoryPane({ items, q, setQ, selected, onMenu }: {
  items: Conversation[] | null; q: string; setQ: (q: string) => void; selected: string; onMenu: (c: Conversation, x: number, y: number) => void
}) {
  return (
    <section className="list">
      <div className="lh"><BackTo href="#/more" /><h4>History</h4></div>
      <div className="search"><SearchIcon /><input value={q} onChange={e => setQ(e.target.value)} placeholder="Search past conversations" type="search" /></div>
      <div className="scroll">
        {items === null && <div className="empty">Reading conversations…</div>}
        {!!items?.length && <div className="card">{items.map(c => <ConversationRow key={c.id} c={c} on={c.id === selected} onMenu={(x, y) => onMenu(c, x, y)} />)}</div>}
        {items?.length === 0 && <div className="empty">Nothing matches.</div>}
      </div>
    </section>
  )
}

export function ConversationView({ c, onBack, onResume, onMenu }: { c: Conversation; onBack: () => void; onResume: () => void; onMenu: (x: number, y: number) => void }) {
  return (
    <main className="det">
      <header className="dh">
        <button className="back" onClick={onBack} aria-label="Back">‹</button>
        <Avatar tool={c.tool} size="lg" />
        <div className="dh-text">
          <div className="t">{untag(c.title || c.prompt) || 'Untitled'}</div>
          <div className="meta"><span className="ellip">{toolLabel(c.tool)} · {c.cwd.split('/').pop() || '~'} · {ago(c.updated)} ago</span></div>
        </div>
        <div className="acts">
          {c.running ? <a className="btn primary" href={`#/agent/${encodeURIComponent(c.running)}`}>Open {c.running}</a>
            : <button className="btn primary" onClick={onResume}>Resume</button>}
          <button className="btn" aria-label="More" onClick={e => { const r = e.currentTarget.getBoundingClientRect(); onMenu(r.right - 220, r.bottom + 4) }}>⋯</button>
        </div>
      </header>
      <ChatView tool={c.tool} id={c.id} cwd={c.cwd} />
    </main>
  )
}

// ---------- ⌘K ----------

type Hit = { kind: string; label: string; sub: string; go: () => void; tool?: string }

export function Palette({ agents, lists, actions, onClose }: {
  agents: LiveAgent[]; lists: List[]; actions: { label: string; run: () => void }[]; onClose: () => void
}) {
  const [q, setQ] = useState('')
  const [ideas, setIdeas] = useState<Idea[]>([])
  const [history, setHistory] = useState<Conversation[]>([])
  const [i, setI] = useState(0)
  useEffect(() => { api.get<Idea[]>('/api/ideas').then(setIdeas).catch(() => {}) }, [])
  useEffect(() => {
    const t = setTimeout(() => api.get<Conversation[]>(`/api/history?q=${encodeURIComponent(q)}`).then(h => setHistory(h.slice(0, 8))).catch(() => {}), 150)
    return () => clearTimeout(t)
  }, [q])
  const go = (hash: string) => () => { location.hash = hash; onClose() }
  const hits = useMemo(() => {
    const m = (s: string) => s.toLowerCase().includes(q.toLowerCase().trim())
    const out: Hit[] = [
      ...actions.filter(a => m(a.label)).map(a => ({ kind: 'Action', label: a.label, sub: '', go: () => { onClose(); a.run() } })),
      ...agents.filter(a => m(`${a.name} ${a.task} ${a.tool}`)).map(a => ({ kind: 'Agent', label: a.name, sub: activity(a), tool: a.tool, go: go(`#/agent/${encodeURIComponent(a.name)}`) })),
      ...lists.filter(l => m(l.name)).map(l => ({ kind: 'List', label: l.name, sub: `${l.open} open`, go: go(`#/ideas/${encodeURIComponent(l.name)}`) })),
      ...(q.trim() ? ideas.filter(x => m(x.text)).slice(0, 8).map(x => ({ kind: x.done ? 'Done' : 'Idea', label: x.text, sub: x.list, go: go(`#/idea/${x.id}`) })) : []),
      ...history.map(c => ({ kind: 'History', label: untag(c.title || c.prompt), sub: `${c.cwd.split('/').pop()} · ${ago(c.updated)}`, tool: c.tool, go: go(c.running ? `#/agent/${encodeURIComponent(c.running)}` : `#/history/${c.tool}/${c.id}`) })),
    ]
    return out.slice(0, 40)
  }, [q, agents, lists, ideas, history, actions]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setI(0), [q])
  return (
    <div className="overlay palette-overlay" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-label="Search">
        <div className="palette-in"><SearchIcon />
          <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Agents, ideas, past conversations, actions…"
            onKeyDown={e => {
              if (e.key === 'ArrowDown') { setI(Math.min(i + 1, hits.length - 1)); e.preventDefault() }
              if (e.key === 'ArrowUp') { setI(Math.max(i - 1, 0)); e.preventDefault() }
              if (e.key === 'Enter') hits[i]?.go()
              if (e.key === 'Escape') onClose()
            }} />
        </div>
        <div className="palette-hits">
          {hits.map((h, n) => (
            <button key={n} className={`hit ${n === i ? 'on' : ''}`} onMouseEnter={() => setI(n)} onClick={h.go}>
              {h.tool ? <Avatar tool={h.tool} size="sm" /> : <span className="hit-kind">{h.kind[0]}</span>}
              <span className="hit-text"><span className="hit-label">{h.label}</span>{h.sub && <span className="hit-sub">{h.sub}</span>}</span>
              <span className="hit-tag">{h.kind}</span>
            </button>
          ))}
          {!hits.length && <div className="empty">Nothing found.</div>}
        </div>
      </div>
    </div>
  )
}

// ---------- voice (Opti's panel is in opti.tsx) ----------

// Fallback when the Mac can't make Opti's voice: British women that ship with macOS/iOS/Chrome, best first
const DEVICE_VOICES = ['Serena (Enhanced)', 'Serena', 'Kate', 'Stephanie', 'Martha', 'Google UK English Female', 'Microsoft Sonia', 'Microsoft Libby']

function voices(): SpeechSynthesisVoice[] {
  return 'speechSynthesis' in window ? speechSynthesis.getVoices().filter(v => v.lang.startsWith('en')) : []
}

function pickVoice(): SpeechSynthesisVoice | undefined {
  const all = voices()
  return DEVICE_VOICES.map(n => all.find(v => v.name.startsWith(n))).find(Boolean) ?? all.find(v => v.lang === 'en-GB')
}

export function speakOnDevice(text: string): Promise<void> {
  if (!('speechSynthesis' in window) || !text) return Promise.resolve()
  speechSynthesis.cancel()
  return new Promise(resolve => {
    const u = new SpeechSynthesisUtterance(text)
    const v = pickVoice()
    if (v) { u.voice = v; u.lang = v.lang }
    u.rate = 1.02
    u.pitch = 0.92
    u.onend = () => resolve()
    u.onerror = () => resolve()
    speechSynthesis.speak(u)
  })
}

// Natural voices are made on the Mac and played here through Web Audio. Not an <audio> element: on iPhones that
// keeps hold of the audio session after it plays, and the next listen then hears nothing (the second turn of a voice
// conversation went dead). iPhones only let a page make sound after a tap, so the first tap in Opti unlocks it.
const AC: typeof AudioContext | undefined = (window as any).AudioContext ?? (window as any).webkitAudioContext
let ctx: AudioContext | null = null
let source: AudioBufferSourceNode | null = null
export function unlockAudio() {
  if (!AC) return
  // iPhone: a page that only plays Web Audio counts as ambient sound and the ring/silent switch mutes it; playback doesn't
  try { (navigator as any).audioSession.type = 'playback' } catch {}
  ctx ??= new AC()
  if (ctx.state !== 'running') ctx.resume().catch(() => {})
}
/** The page's one AudioContext, the one a tap unlocked: Opti's sentence queue plays through it too. */
export const audioContext = () => { unlockAudio(); return ctx }

let speaking = 0 // bumped by stopSpeaking so a reply that's still being made doesn't start playing

export async function speak(text: string): Promise<void> {
  if (!text) return
  const me = ++speaking
  if (!AC) return speakOnDevice(text)
  unlockAudio()
  const ac = ctx!
  const make = (chunk: string) => fetch('/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: chunk }) })
    .then(async res => { if (!res.ok) throw new Error(await res.text()); return ac.decodeAudioData(await res.arrayBuffer()) })
  const chunks = speechChunks(text)
  try {
    window.speechSynthesis?.cancel()
    let next = make(chunks[0])
    for (let i = 0; i < chunks.length; i++) {
      const buf = await next
      if (i + 1 < chunks.length) next = make(chunks[i + 1])
      if (me !== speaking) return
      if (ac.state !== 'running') await ac.resume()
      vlog(`play ${i + 1}/${chunks.length} ctx=${ac.state}`)
      source?.stop()
      await new Promise<void>(resolve => {
        const src = ac.createBufferSource()
        src.buffer = buf
        src.connect(ac.destination)
        src.onended = () => resolve() // finished, or stopSpeaking stopped it
        source = src
        src.start()
      })
      if (me !== speaking) return
    }
  } catch (e) {
    vlog(`play failed: ${(e as Error).message}`)
    if (me === speaking) return speakOnDevice(text) // the Mac voice isn't available right now: still answer out loud
  }
}

export const stopSpeaking = () => { speaking++; try { source?.stop() } catch {} ; window.speechSynthesis?.cancel() }

/** Voice-loop events go to the Mac's server log, so a conversation that dies on the phone can be traced afterwards. */
export const vlog = (event: string) => { api.post('/api/opti/log', { event }).catch(() => {}) }


export const spokenAlerts = { get: () => remember.get('opti.alerts') === '1', set: (on: boolean) => remember.set('opti.alerts', on ? '1' : '') }
export const spokenReplies = { get: () => remember.get('opti.quiet') !== '1', set: (on: boolean) => remember.set('opti.quiet', on ? '' : '1') }
