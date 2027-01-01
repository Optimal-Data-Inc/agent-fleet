import { useEffect, useRef, useState } from 'react'
import { adding, joinResults, notHers, SECOND_WORD_MS, stray, waitMs, yieldTo, yours, type Patience } from './speech.ts'
import { api, remember, type OptiLive } from './api.ts'
import { ago, isPhone, MicIcon } from './components.tsx'
import { unlockAudio, vlog, spokenReplies } from './extras.tsx'
import { Player } from './player.ts'
import { approve, CardGrid, HelperStrip, ProposalView, WorkingCard } from './cards.tsx'
import { wantsWide } from './present.ts'
import { putCard, runTurn, type Card, type Proposal } from './turn.ts'
let cardN = 0

const Recognition: any = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition

type Line = { who: 'you' | 'bot'; text: string; cut?: boolean; meta?: { did?: string[]; brain?: string; undo?: number; undone?: boolean; proposals?: Proposal[]; cut?: boolean } }
type Thread = { id: number; title: string; updated_at: number; count?: number }
type Page = { thread: Thread; messages: { id: number; who: 'you' | 'bot'; text: string; meta: string }[]; proposals: Proposal[]; cards?: Card[]; working: string | null }
const IDLE_MS = 2 * 3600 * 1000
type VoiceState = 'off' | 'listening' | 'thinking' | 'speaking' | 'tap'

/** Mounted once for the whole app (see main.tsx): `shown` false hides the panel but keeps the conversation, the mic and
 *  the audio going, and shows a pill instead while anything is happening. `talk` counts #/opti/talk arrivals. */
export function Opti({ live, onClose, onOpen, onChanged, asPage, shown, talk, threadId: wanted }: { live: OptiLive | null; onClose: () => void; onOpen: () => void; onChanged: () => void; asPage: boolean; shown: boolean; talk: number; threadId?: number }) {
  const [threadId, setThreadId] = useState<number | null>(null)
  const [title, setTitle] = useState('')
  const [lines, setLines] = useState<Line[]>([])
  const [proposals, setProposals] = useState<Record<number, Proposal>>({})
  const [cards, setCards] = useState<Record<string, Card>>({})
  const [list, setList] = useState<Thread[] | null>(null)
  const [work, setWork] = useState<{ label: string; since: number } | null>(null) // the step running now; since = the turn's first working event
  const [busy, setBusy] = useState(false) // a turn is streaming or still being spoken
  const status = work?.label ?? '' // the orb's caption
  const [draft, setDraft] = useState('')
  const [muted, setMuted] = useState(!spokenReplies.get())
  const [voice, setVoiceState] = useState<VoiceState>('off')
  const [caption, setCaption] = useState('')
  const voiceRef = useRef<VoiceState>('off')
  const mutedRef = useRef(muted)
  mutedRef.current = muted
  const threadRef = useRef<number | null>(null)
  threadRef.current = threadId
  const rec = useRef<any>(null)
  const box = useRef<HTMLDivElement>(null)
  const quiet = useRef(0)
  const ended = useRef(false)
  const abort = useRef<AbortController | null>(null)
  const turnN = useRef(0) // which voice turn is current: an older one that was talked over must not touch the state
  const [player] = useState(() => new Player())
  // the open mic. strays: words of yours in `heard` that didn't stop her; kept: the same from the recognisers before this one
  const mic = useRef({ heard: '', strays: 0, kept: '', doubt: 0, hear: () => {}, close: () => {} })
  const reached = useRef(false) // the server has this turn: before that, talking over her waits
  const answered = useRef(false) // her whole reply is here, even if she is still reading it out
  const cutIn = useRef(false) // your next words talked over her
  const patience = useRef<Patience>({ mac_pause_ms: 2000, mac_think_ms: 8000, mac_silence_ms: 10000 })
  const setVoice = (v: VoiceState) => { voiceRef.current = v; setVoiceState(v) }

  const lastId = useRef(0) // the newest message this page has loaded
  /** `quiet`: a report came in on its own, so never disturb a turn that began meanwhile, or lose the page to a dropped connection. */
  const openThread = (id: number, quiet = false) => { const was = abort.current; return api.get<Page>(`/api/opti/threads/${id}`)
    .then(r => {
      if (quiet && (abort.current !== was || threadRef.current !== id)) return
      lastId.current = r.messages.at(-1)?.id ?? 0
      abort.current?.abort()
      setBusy(false)
      setWork(null)
      setThreadId(r.thread.id)
      setTitle(r.thread.title)
      remember.set('opti.thread', String(r.thread.id))
      setLines(r.messages.map(m => { const meta = JSON.parse(m.meta || '{}'); return { who: m.who, text: m.text, meta: { ...meta, did: meta.did ?? meta.done, brain: meta.brain ?? meta.mode } } })) // rows from before Opti say done/mode
      setProposals(Object.fromEntries(r.proposals.map(p => [p.id, p])))
      const same = r.thread.id === threadRef.current // catching up on the same conversation keeps its cards
      setCards(x => ({ ...(same ? x : {}), ...Object.fromEntries((r.cards ?? []).map(c => [c.id!, c])) })) // and drafts not sent yet are always there
      setList(null)
      if (r.working) follow(id, r.working)
    }).catch(() => { if (!quiet) fresh() }) }
  /** She is still answering in this conversation, but not to this page (it was closed or lost its connection): show that, then the reply. */
  const follow = async (id: number, label: string) => {
    const ac = new AbortController()
    abort.current = ac
    setBusy(true)
    setLines(l => [...l, { who: 'bot', text: '' }])
    setWork({ label, since: Date.now() })
    while (!ac.signal.aborted) {
      await new Promise(r => setTimeout(r, 2000))
      const r = await api.get<Page>(`/api/opti/threads/${id}`).catch(() => null) // out of reach for a moment: keep asking
      if (ac.signal.aborted || !r) continue
      if (!r.working) return openThread(id)
      setWork(w => ({ label: r.working!, since: w?.since ?? Date.now() }))
    }
  }
  useEffect(() => { if (threadId && !busy && !list && (live?.reports[threadId] ?? 0) > lastId.current) openThread(threadId, true) }, [live, busy]) // eslint-disable-line react-hooks/exhaustive-deps
  const fresh = () => { setThreadId(null); setTitle(''); setLines([]); setProposals({}); setCards({}); setList(null); remember.set('opti.thread', '') }

  useEffect(() => {
    if (wanted) { openThread(wanted); history.replaceState(null, '', '#/opti'); return } // a push or link named the conversation; the hash goes back to plain so a reload or the tab doesn't reopen it
    const id = Number(remember.get('opti.thread'))
    if (id) api.get<{ thread: Thread }>(`/api/opti/threads/${id}`).then(r => (Date.now() - r.thread.updated_at * 1000 < IDLE_MS ? openThread(id) : fresh())).catch(fresh)
  }, [wanted]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { box.current?.scrollTo(0, box.current.scrollHeight) }, [lines, status, proposals, cards, shown])
  useEffect(() => () => { voiceRef.current = 'off'; try { rec.current?.abort() } catch {} ; abort.current?.abort(); player.stop(); endOnServer() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!talk) return
    history.replaceState(null, '', '#/opti')
    const t = setTimeout(() => startVoice(), 400)
    return () => clearTimeout(t)
  }, [talk]) // eslint-disable-line react-hooks/exhaustive-deps

  const patchLast = (f: (l: Line) => Line) => setLines(l => l.length ? [...l.slice(0, -1), f(l[l.length - 1])] : l)

  // the conversation is over for now: the server puts back music it paused for it
  const endOnServer = () => { if (threadRef.current) api.post('/api/opti/end', { thread_id: threadRef.current }).catch(() => {}) }

  /** One turn over the stream. Talking again mid-reply aborts this one (and never touches a pending card). */
  const ask = async (text: string, voiceTurn = false): Promise<void> => {
    if (!text.trim()) return
    abort.current?.abort()
    player.stop()
    const ac = new AbortController()
    abort.current = ac
    ended.current = false; reached.current = false; answered.current = false
    const interrupts = voiceTurn && cutIn.current
    cutIn.current = false
    setBusy(true)
    player.spoken = ''
    if (!mutedRef.current) unlockAudio()
    setLines(l => [...adding(text, l), { who: 'bot', text: '' }])
    setWork({ label: 'thinking', since: Date.now() })
    try {
      await runTurn(text, { threadId: threadRef.current, device: isPhone() ? 'phone' : 'web', voice: voiceTurn, interrupts, speak: !mutedRef.current }, {
        start: id => { if (id !== threadRef.current) { setThreadId(id); remember.set('opti.thread', String(id)); setTitle(t => t || text.slice(0, 70)) } reached.current = true; overhear() },
        text: t => { setWork(null); patchLast(l => ({ ...l, text: l.text + t })) },
        working: l => setWork(w => ({ label: l, since: w?.since ?? Date.now() })),
        audio: (url, t) => { if (!mutedRef.current) { if (voiceRef.current === 'thinking') { mic.current.strays = notHers(mic.current.heard, player.spoken).length; setVoice('speaking') } player.enqueue(url, t) } },
        card: c => { setWork(null); setCards(x => putCard(x, c.id ?? `c${++cardN}`, c)) },
        ask: p => { setProposals(x => ({ ...x, [p.id]: p })); patchLast(l => ({ ...l, meta: { ...l.meta, proposals: [...(l.meta?.proposals ?? []), p] } })) },
        done: e => {
          answered.current = true
          setWork(null)
          patchLast(l => ({ ...l, text: e.text || l.text, meta: { ...l.meta, did: e.did, undo: e.undo, brain: e.brain } }))
          ended.current = e.end
          if (e.did.length) onChanged()
          if (e.screen) { onClose(); location.hash = `#/${e.screen}` } // the conversation goes on behind it
        },
        error: m => { answered.current = true; setWork(null); patchLast(l => ({ ...l, text: `${l.text} (${m})`.trim() })) },
      }, ac.signal)
    } catch (e) {
      // the connection dropped, not the turn: if the server got the message, pick the conversation up from there
      const id = threadRef.current
      const r = !ac.signal.aborted && id ? await api.get<Page>(`/api/opti/threads/${id}`).catch(() => null) : null
      if (r && !ac.signal.aborted && text.trim().startsWith(r.messages.filter(m => m.who === 'you').at(-1)?.text ?? '\0')) return void openThread(id!)
      if (!ac.signal.aborted) { setWork(null); patchLast(l => ({ ...l, text: l.text || `That didn't work: ${(e as Error).message}` })) }
    }
    if (!ac.signal.aborted) await player.done()
    if (abort.current === ac) setBusy(false) // a newer turn owns the flag now
  }

  // Cancel on the working card: stop this turn, say so in the log. Agents already asked to do something keep going.
  const cancel = () => {
    if (threadRef.current) api.post('/api/opti/stop', { thread_id: threadRef.current }).catch(() => {})
    abort.current?.abort()
    setBusy(false)
    player.stop()
    setWork(null)
    patchLast(l => ({ ...l, text: `${l.text}\nStopped. Anything Opti already asked an agent to do keeps going.`.trim() }))
    if (herTurn()) yourTurn()
  }

  const undo = (i: number, turn: number) => api.post('/api/opti/undo', { turn })
    .then(() => { setLines(l => l.map((x, j) => (j === i ? { ...x, meta: { ...x.meta, undone: true } } : x))); onChanged() })
    .catch(e => setLines(l => [...l, { who: 'bot', text: `Couldn't undo: ${(e as Error).message}` }]))

  const decide = (p: Proposal, ok: boolean) => {
    setProposals(x => ({ ...x, [p.id]: { ...p, state: ok ? 'approved' : 'declined' } }))
    approve(p, ok)
      .then(r => { setProposals(x => ({ ...x, [p.id]: { ...p, state: r.state, result: r.result } })); onChanged() })
      .catch(e => setProposals(x => ({ ...x, [p.id]: { ...p, state: 'pending', result: (e as Error).message } })))
  }

  // ---------- voice: the mic stays open while Opti thinks and speaks, so you can talk over it ----------
  // iPhone notes carried over: keep what was heard even if it never went final, decide "done talking" on a pause
  // ourselves, and when the mic won't come back wait for a tap instead of giving up.
  // Talking over her: while she speaks your first word pauses her and a second within a second stops her; while she is
  // silent it takes three. Words that didn't stop her go in front of what you say next.
  const talked = useRef(false)
  const herTurn = () => voiceRef.current === 'thinking' || voiceRef.current === 'speaking'
  const overhear = () => {
    if (!herTurn()) return
    const m = mic.current, speaking = voiceRef.current === 'speaking'
    const count = notHers(m.heard, player.spoken).length
    m.strays = Math.min(m.strays, count) // the recogniser took a word back
    const y = yieldTo(count - m.strays, speaking)
    if (y === 'stop') {
      clearTimeout(m.doubt)
      if (reached.current) barge() // else the moment it gets there: `start` calls this again
    } else if (y === 'pause') { if (!player.held) { player.hold(); settle(SECOND_WORD_MS) } }
    else if (!speaking && count > m.strays) settle(patience.current.mac_pause_ms)
  }
  /** Nothing followed: she goes on, and those words wait for what you say next. */
  const settle = (ms: number) => {
    const m = mic.current
    clearTimeout(m.doubt)
    m.doubt = window.setTimeout(() => { m.strays = notHers(m.heard, player.spoken).length; player.release() }, ms)
  }
  const barge = () => {
    abort.current?.abort(); player.stop()
    cutIn.current = true; ended.current = false
    setBusy(false); setWork(null); setVoice('listening')
    const cut = !answered.current
    patchLast(l => ({ ...l, cut, text: l.text || '(stopped)' }))
    mic.current.hear()
  }
  /** This recogniser is over while it's her turn: your words in it are kept. */
  const keep = () => { const m = mic.current; m.kept = [m.kept, stray(m.heard, player.spoken)].filter(Boolean).join(' '); m.heard = ''; m.strays = 0 }
  /** She's done: everything from here is you, on a fresh recogniser. */
  const yourTurn = () => { keep(); clearTimeout(mic.current.doubt); player.release(); setVoice('listening'); mic.current.close(); listenOnce() }
  player.onQuiet = () => { if (voiceRef.current === 'speaking') setVoice('thinking') } // perhaps for as long as a tool runs
  const listenOnce = () => {
    if (voiceRef.current === 'off') return
    let r: any
    try { r = new Recognition() } catch { return endVoice("Voice input isn't available here. Use the keyboard's mic key to dictate instead.") }
    r.lang = navigator.language || 'en-US'
    r.interimResults = true
    r.continuous = true
    const m = mic.current
    m.heard = ''; m.strays = 0
    if (!herTurn()) player.spoken = '' // a fresh recogniser in your turn hears only you
    let finished = false
    let started = false
    let pause = 0
    const timers: number[] = []
    const said = () => yours(m.heard, player.spoken, m.strays, m.kept)
    m.close = () => {
      finished = true
      timers.forEach(clearTimeout)
      clearTimeout(pause)
      try { r.abort() } catch {}
      setCaption('')
    }
    const finish = () => {
      if (finished) return
      m.close()
      if (herTurn()) { keep(); listenOnce() } // it just ended: never go deaf to you
      else if (voiceRef.current === 'listening') turn(said())
    }
    const stopSoon = (ms: number) => { clearTimeout(pause); pause = window.setTimeout(() => { try { r.stop() } catch {} ; timers.push(window.setTimeout(finish, 300)) }, ms) }
    r.onstart = () => { started = true; vlog('mic open') }
    m.hear = () => { const text = said(); if (text) { setCaption(text); stopSoon(waitMs(text, patience.current)) } }
    r.onresult = (e: any) => {
      if (finished) return // a replaced recogniser still hands over its last words
      m.heard = joinResults(Array.from(e.results as ArrayLike<any>).map(x => x[0].transcript as string))
      if (herTurn()) overhear(); else m.hear()
    }
    r.onerror = (e: any) => {
      const err = e?.error ?? ''
      vlog(`mic error ${err}`)
      if (err === 'no-speech' || err === 'aborted') return
      if ((err === 'not-allowed' || err === 'service-not-allowed') && !talked.current)
        return (finished = true, endVoice("I can't use the microphone here. Allow it in Settings, or type instead."))
      if (finished) return
      if (herTurn() && !err.includes('not-allowed')) { // listen again in half a second, unless something else already did
        keep(); m.close()
        return void setTimeout(() => { if (rec.current === r && (herTurn() || voiceRef.current === 'listening')) listenOnce() }, 500)
      }
      if (said()) return // onend follows and sends what you said
      finished = true
      needTap()
    }
    r.onend = () => { vlog(`mic end, heard ${m.heard.length} chars`); finish() }
    rec.current = r
    try { r.start() } catch (e) { vlog(`mic start threw ${(e as Error).message}`); return needTap() }
    timers.push(window.setTimeout(() => { if (!started && !finished) { vlog('mic never opened'); finished = true; try { r.abort() } catch {} ; needTap() } }, 2500))
    timers.push(window.setTimeout(() => { if (!m.heard) stopSoon(0) }, 9000))
  }
  const turn = async (said: string) => {
    if (!said) {
      if (++quiet.current >= 2) { mic.current.kept = ''; return needTap() } // you said nothing more
      return listenOnce()
    }
    quiet.current = 0
    talked.current = true
    mic.current.kept = '' // gone with this message
    setVoice('thinking')
    const me = ++turnN.current
    listenOnce() // keep hearing you while Opti works (to just stop it, tap the orb)
    await ask(said, true)
    if (me !== turnN.current || voiceRef.current === 'off') return
    if (ended.current) return endVoice()
    if (herTurn()) yourTurn()
  }
  const needTap = () => { vlog('needs a tap'); if (herTurn()) keep(); if (voiceRef.current !== 'off') { setCaption(''); setVoice('tap') } }
  const startVoice = () => {
    if (voiceRef.current !== 'off') return // the autoTalk timer and a tap must not open two mics
    if (!Recognition) return setLines(l => [...l, { who: 'bot', text: "Voice conversations aren't available in this browser. Type, or use the keyboard's mic key." }])
    unlockAudio()
    player.stop()
    api.get<Patience>('/api/settings').then(s => { patience.current = s }).catch(() => {})
    quiet.current = 0
    setVoice('listening')
    listenOnce()
  }
  const endVoice = (why?: string) => {
    setVoice('off')
    setCaption('')
    clearTimeout(mic.current.doubt); mic.current.kept = ''; mic.current.heard = ''; cutIn.current = false
    try { rec.current?.abort() } catch {}
    abort.current?.abort()
    player.stop()
    endOnServer()
    if (why) setLines(l => [...l, { who: 'bot', text: why }])
  }
  const tapOrb = () => {
    if (voice === 'speaking' || voice === 'thinking') { abort.current?.abort(); player.stop(); yourTurn() } // cut it off; a pending card stays pending
    else if (voice === 'listening') { try { rec.current?.stop() } catch {} }
    else if (voice === 'tap') { unlockAudio(); quiet.current = 0; setVoice('listening'); listenOnce() }
  }
  const close = () => { endVoice(); onClose() }
  const toggleMute = () => { const m = !muted; setMuted(m); spokenReplies.set(!m); if (m) player.stop() }

  if (!shown) { // on another tab: a conversation that's still going shows as a pill; tap it to come back
    if (voice === 'off' && !busy) return null
    const text = voice === 'listening' ? caption || 'Listening…' : voice === 'speaking' ? 'Speaking…' : voice === 'tap' ? 'Opti: tap to talk' : (status || 'Working') + '…'
    return <button className="opti-pill" onClick={onOpen} aria-label="Back to Opti"><span className={`orb ${voice === 'off' ? 'thinking' : voice}`}><span /><span /><span /></span><span className="txt">{text}</span></button>
  }
  return (
    <>
    {!asPage && <div className="jarvis-backdrop" onClick={close} />}
    <div className={`${asPage ? 'jarvis page' : 'jarvis'}${wantsWide(Object.values(cards)) ? ' wide' : ''}`} role={asPage ? undefined : 'dialog'} aria-label="Opti">
      <div className="jarvis-h">
        <button className="jarvis-title" onClick={() => (list ? setList(null) : api.get<Thread[]>('/api/opti/threads').then(setList))} aria-expanded={!!list}>
          <b>Opti</b><span>{title || 'New conversation'} ▾</span>
        </button>
        <button className={`icon-btn ${muted ? 'off' : ''}`} onClick={toggleMute} aria-label={muted ? 'Unmute Opti' : 'Mute Opti'} title={muted ? 'Muted: replies are text only' : 'Speaking replies'}>
          {muted ? <SpeakerOffIcon /> : <SpeakerIcon />}
        </button>
        <button className="jarvis-done" onClick={close}>{asPage ? 'Close' : 'Done'}</button>
      </div>
      {list ? (
        <div className="jarvis-threads">
          <button className="thread new" onClick={fresh}>＋ New conversation</button>
          {list.map(t => (
            <button key={t.id} className={`thread ${t.id === threadId ? 'on' : ''}`} onClick={() => openThread(t.id)}>
              <span className="thread-title">{t.title || 'Untitled'}</span>
              <span className="thread-meta">{ago(t.updated_at * 1000) === 'now' ? 'just now' : `${ago(t.updated_at * 1000)} ago`} · {t.count} messages</span>
            </button>
          ))}
          {!list.length && <div className="hint">No conversations yet.</div>}
          <a className="hint" href="#/settings" onClick={() => !asPage && onClose()}>Settings ›</a>
        </div>
      ) : (
        <div className="jarvis-log" ref={box}>
          {!lines.length && (isPhone()
            ? <div className="opti-empty"><MicIcon /><b>Ask Opti</b><p>Tap the mic and talk, or type. Opti can check on agents, add notes, read your calendar and more.</p></div>
            : <div className="hint">Tap <b>Talk</b> or type. Instant: “what needs me?”, “tell api yes”, “pause api until 18:30”, “idea: …”, “remember …”. Ask anything else; Opti reads your agents, calendar, project and the web, does things right away, and only asks first before touching an agent.</div>)}
          {lines.map((m, i) => (
            <div key={i} className={`said ${m.who}`}>
              {m.text}
              {(m.meta?.did?.length || m.meta?.brain === 'instant' || m.meta?.brain === 'offline') ? <div className="said-done">{[m.meta?.brain === 'instant' && 'instant', m.meta?.brain === 'offline' && 'offline brain', m.meta?.cut && 'cut off', ...(m.meta?.did ?? [])].filter(Boolean).join(' · ')}</div> : null}
              {m.meta?.undo && (m.meta.undone ? <div className="said-done">undone</div>
                : <button className="btn small" onClick={() => undo(i, m.meta!.undo!)}>Undo</button>)}
              {m.meta?.proposals?.map(x => <ProposalView key={x.id} p={proposals[x.id] ?? x} decide={decide} />)}
            </div>
          ))}
          <CardGrid cards={cards} onDismiss={k => setCards(({ [k]: _, ...rest }) => rest)} />
          {work && <WorkingCard label={work.label} since={work.since} onCancel={cancel} className="said bot dim" />}
        </div>
      )}
      <HelperStrip helpers={live?.helpers ?? []} open={h => { location.hash = h; if (!asPage) onClose() }} />
      {voice !== 'off' ? (
        <div className="voice-mode">
          <button className={`orb ${voice}`} onClick={tapOrb} aria-label={voice === 'speaking' ? 'Interrupt' : voice === 'listening' ? 'Done talking' : voice === 'tap' ? 'Talk' : 'Cancel'}>
            <span /><span /><span />
          </button>
          <div className="voice-state">{voice === 'listening' ? (caption || 'Listening…') : voice === 'thinking' ? (status || 'Working') + '…' : voice === 'tap' ? 'Tap to talk' : caption || 'Talk over it any time'}</div>
          <button className="btn" onClick={() => endVoice()}>End</button>
        </div>
      ) : (
        <form className="jarvis-in" onSubmit={e => { e.preventDefault(); const t = draft; setDraft(''); ask(t) }}>
          <input value={draft} onChange={e => setDraft(e.target.value)} placeholder="Message Opti" enterKeyHint="send" autoComplete="off" />
          {draft.trim()
            ? <button type="submit" className="send" aria-label="Send"><SendIconSmall /></button>
            : Recognition && <button type="button" className="talk" onClick={startVoice}><MicIcon />Talk</button>}
        </form>
      )}
    </div>
    </>
  )
}

const SpeakerIcon = () => <svg width="17" height="17" viewBox="0 0 16 16" aria-hidden><path d="M2.5 6h2.2L8 3.2v9.6L4.7 10H2.5z" fill="currentColor" /><path d="M10.5 5.5a3.5 3.5 0 0 1 0 5M12.3 3.8a6 6 0 0 1 0 8.4" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" /></svg>
const SpeakerOffIcon = () => <svg width="17" height="17" viewBox="0 0 16 16" aria-hidden><path d="M2.5 6h2.2L8 3.2v9.6L4.7 10H2.5z" fill="currentColor" /><path d="m10.5 6 3.5 4M14 6l-3.5 4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
const SendIconSmall = () => <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
