import { useEffect, useRef, useState } from 'react'
import { api, usePoll, type OptiLive } from './api.ts'
import { approve, CardGrid, HelperStrip, ProposalView, WorkingCard } from './cards.tsx'
import { wantsWide } from './present.ts'
import { Player } from './player.ts'
import { adding, type Said } from './speech.ts'
import { putCard, runTurn, type Card, type Proposal } from './turn.ts'

// The page inside Opti.app's panel: what you said, the reply as it streams, cards. The app hands words in through
// window.opti and hears back through webkit.messageHandlers.opti. In a normal browser (no messageHandlers) it still
// works: open /#/hud?say=hello to run one turn.

type Bridge = { partial(text: string): void; say(text: string, followup?: string): void; stop(): void; interrupt(): void; hold(): void; release(): void; end(): void; listen(): void; note(text: string, link?: string): void }
declare global {
  interface Window { opti?: Bridge; webkit?: { messageHandlers?: { opti?: { postMessage(m: unknown): void } } } }
}
const post = (type: string, extra: Record<string, unknown> = {}) => window.webkit?.messageHandlers?.opti?.postMessage({ type, ...extra })
let cardN = 0

export function Hud() {
  const [you, setYou] = useState('')
  const [live, setLive] = useState(false) // still being recognised
  const [reply, setReply] = useState('')
  const [work, setWork] = useState<{ label: string; since: number } | null>(null) // the step running now; since = the turn's first working event
  const [note, setNote] = useState('')
  const [link, setLink] = useState('') // a button under the note, e.g. System Settings when the mic is denied
  const [cards, setCards] = useState<Record<string, Card>>({})
  const [proposals, setProposals] = useState<Proposal[]>([])
  const thread = useRef<number | null>(null)
  const abort = useRef<AbortController | null>(null)
  const [player] = useState(() => new Player())
  const root = useRef<HTMLDivElement>(null)
  const ran = useRef(false)
  const turn = useRef<Said[]>([]) // what you asked and her reply so far, to show a thought you carried on as one
  const answered = useRef(false) // her whole reply is here, even if she is still reading it out
  const judging = useRef(false) // a follow-up she hasn't taken as hers yet: the server keeps nothing of it
  const cutIn = useRef(false) // your next words talked over her

  const opti = usePoll<OptiLive>('/api/opti/live', 2000, () => {}).data
  const seen = useRef<{ thread: number | null; id: number }>({ thread: null, id: 0 })
  // a helper's report in this conversation, once she isn't mid-answer: read it out like a reply, with its card
  useEffect(() => {
    const id = thread.current, newest = (id && opti?.reports[id]) || 0
    if (!opti || !id || work) return
    if (seen.current.thread !== id) { seen.current = { thread: id, id: newest }; return } // from before this panel opened it
    if (newest <= seen.current.id) return
    api.get<{ messages: { id: number; text: string }[]; proposals: Proposal[] }>(`/api/opti/threads/${id}`).then(r => {
      seen.current = { thread: id, id: newest }
      const m = r.messages.find(x => x.id === newest)
      if (m && thread.current === id) { setReply(m.text); setProposals(r.proposals.filter(p => p.state === 'pending')) }
    }).catch(() => {}) // next poll tries again
  }, [opti, work])

  const showNote = (text: string, l = '') => { setNote(text); setLink(l) }
  /** `followup`: heard after her reply without "Hey Opti". Her last reply stays up until the server says the words were for her. */
  const say = async (text: string, followup?: string) => {
    abort.current?.abort()
    player.stop()
    player.spoken = ''
    const ac = new AbortController()
    abort.current = ac
    const interrupts = cutIn.current && !judging.current
    cutIn.current = false; answered.current = false
    const before = turn.current[0]?.text ?? ''
    turn.current = [...adding(text, turn.current).slice(-1), { who: 'bot', text: '' }]
    if (judging.current) text = turn.current[0].text // you held the key meanwhile: both halves go
    judging.current = !!followup
    setYou(turn.current[0].text); setLive(false); if (!followup) setReply(''); setWork(null); showNote(''); setProposals(x => x.filter(p => p.state === 'pending'))
    player.onQuiet = () => { if (!ac.signal.aborted) post('quiet') }
    try {
      await runTurn(text, { threadId: thread.current, device: 'mac', voice: true, interrupts, followup: !!followup }, {
        start: id => { thread.current = id; judging.current = false; setReply(''); post('start', { thread: id }) },
        text: t => { setWork(null); setReply(r => r + t) },
        working: l => setWork(w => ({ label: l, since: w?.since ?? Date.now() })),
        audio: (url, t) => { post('speaking', { text: t }); player.enqueue(url, t) },
        card: c => { setWork(null); setCards(x => putCard(x, c.id ?? `c${++cardN}`, c)) },
        ask: p => { turn.current[1].meta = { proposals: [p] }; setProposals(x => [...x.filter(z => z.id !== p.id), p]) },
        done: e => {
          judging.current = false
          if (e.ignored) { setYou(before); return post('done', { ignored: true }) }
          answered.current = true; setWork(null); if (e.text) setReply(e.text); post('done', { end: e.end, did: e.did }); refresh()
        },
        error: m => { answered.current = true; setWork(null); showNote(m) }, // idle follows, once she has stopped talking
      }, ac.signal)
      if (!ac.signal.aborted) await player.done()
    } catch (e) {
      if (ac.signal.aborted) return
      setWork(null)
      showNote(/fetch|network/i.test((e as Error).message) ? 'Fleet is not running' : (e as Error).message)
      post('error')
    }
    if (!ac.signal.aborted) post('idle')
  }
  const stop = () => { abort.current?.abort(); player.stop(); setWork(null) }
  const interrupt = () => { stop(); cutIn.current = true; if (turn.current[1]) turn.current[1].cut = !answered.current }
  // Cancel on the working card: the same as talking over Opti, plus a note. Agents already asked to do something keep going.
  const cancel = () => { stop(); showNote('Stopped. Anything Opti already asked an agent to do keeps going.'); post('idle') }
  // music comes back; the thread stays for follow-ups (the server starts a fresh one after its 2 h idle rule)
  const end = () => { stop(); cutIn.current = false; if (thread.current) api.post('/api/opti/end', { thread_id: thread.current }).catch(() => {}) }
  const listen = () => { turn.current = []; judging.current = false; cutIn.current = false; setYou(''); setReply(''); setWork(null); showNote(''); setLive(true) }
  // a card answered by voice ("yes") or in another window stops showing Approve/No
  const refresh = () => {
    if (thread.current) api.get<{ proposals: Proposal[] }>(`/api/opti/threads/${thread.current}`)
      .then(r => setProposals(x => x.map(z => { const q = r.proposals.find(y => y.id === z.id); return q && q.state !== 'pending' ? { ...z, state: q.state, result: q.result } : z })))
      .catch(() => {})
  }
  const decide = (p: Proposal, ok: boolean) => {
    const patch = (q: Partial<Proposal>) => setProposals(x => x.map(z => (z.id === p.id ? { ...z, ...q } : z)))
    patch({ state: ok ? 'approved' : 'declined' })
    approve(p, ok).then(r => patch({ state: r.state, result: r.result }))
      .catch(e => patch({ state: 'pending', result: (e as Error).message }))
  }

  useEffect(() => {
    window.opti = { partial: t => { setYou(adding(t, turn.current).at(-1)!.text); setLive(true); showNote('') }, say, stop, interrupt, hold: () => player.hold(), release: () => player.release(), end, listen, note: showNote }
    post('ready')
    const q = new URLSearchParams(location.hash.split('?')[1] ?? location.search).get('say')
    if (q && !ran.current) { ran.current = true; say(q) }
    return () => { delete window.opti }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // the shell keeps the panel up while a card waits
  useEffect(() => { post('cards', { pending: proposals.filter(p => p.state === 'pending').length }) }, [proposals])
  const wide = wantsWide(Object.values(cards))
  const wideRef = useRef(false)
  wideRef.current = wide
  const postSize = () => { const el = root.current; if (el) post('size', { height: Math.ceil(el.getBoundingClientRect().height), wide: wideRef.current }) }
  useEffect(() => {
    const el = root.current
    if (!el || !('ResizeObserver' in window)) return
    const ro = new ResizeObserver(postSize)
    ro.observe(el)
    return () => ro.disconnect()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(postSize, [wide]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="hud" ref={root}>
      {you ? <div className={`hud-you ${live ? 'live' : ''}`}>{you}</div> : <div className="hud-you live">Listening…</div>}
      {work ? <WorkingCard label={work.label} since={work.since} onCancel={cancel} className="hud-status" /> : reply ? <div className="hud-reply">{reply}</div> : null}
      {note && <div className="hud-note">{note}{link && <> <button className="btn small" onClick={() => { location.href = link }}>Open System Settings</button></>}</div>}
      {proposals.map(p => <ProposalView key={p.id} p={p} decide={decide} />)}
      <CardGrid cards={cards} onDismiss={k => setCards(({ [k]: _, ...rest }) => rest)} />
      <HelperStrip helpers={opti?.helpers ?? []} open={hash => (window.webkit?.messageHandlers?.opti ? post('open', { hash }) : (location.hash = hash))} />
    </div>
  )
}
