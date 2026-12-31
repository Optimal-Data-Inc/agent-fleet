import { FitAddon } from '@xterm/addon-fit'
import { Terminal, type ITheme } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { useEffect, useRef, useState } from 'react'
import { api } from './api.ts'

// The screen panel stays dark in both themes: agents pick their colors for a dark terminal.
const THEME: ITheme = {
  background: '#16171a', foreground: '#d7d9de', cursor: '#16171a', selectionBackground: '#3a3f4b',
  black: '#2b2d33', brightBlack: '#6b6f78',
}
const FONT = 'ui-monospace, "SF Mono", Menlo, monospace'

/** The plain shell session behind the Terminal button (server/ws.ts starts it on first use); + adds terminal-2, … */
export const SHELL = 'terminal'
const isShell = (n: string) => /^terminal(-\d+)?$/.test(n)
const shellNo = (n: string) => Number(n.slice(9)) || 1

const wsUrl = (path: string) => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${path}`

/** Read-only live view of an agent's screen, laid out at the agent's own width. */
export function ScreenView({ name }: { name: string }) {
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = box.current!
    const term = new Terminal({
      disableStdin: true, cursorBlink: false, cursorInactiveStyle: 'none', fontFamily: FONT,
      fontSize: matchMedia('(max-width: 700px)').matches ? 11 : 12, lineHeight: 1.25, scrollback: 400, theme: THEME,
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(el)
    let cols = 0
    let ws: WebSocket | null = null
    const tell = (m: object) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m))
    const layout = () => {
      const fits = fit.proposeDimensions()
      term.resize(cols || fits?.cols || 100, Math.max(fits?.rows ?? 30, 5))
      if (fits) tell({ size: [fits.cols, fits.rows] }) // a pane nobody has open grows to fill this panel
    }
    layout()
    const ro = new ResizeObserver(layout)
    ro.observe(el)

    // Fullscreen agents (Claude) keep no scrollback, so with nothing to scroll here the wheel or a swipe scrolls the
    // agent's own view instead. Screens that do have scrollback scroll locally as usual.
    let pull = 0
    const scroll = (dy: number) => {
      if (term.buffer.active.baseY > 0) return
      pull += dy
      while (Math.abs(pull) >= 40) { tell({ scroll: pull < 0 ? 'up' : 'down' }); pull -= Math.sign(pull) * 40 }
    }
    const onWheel = (e: WheelEvent) => scroll(e.deltaMode ? e.deltaY * 40 : e.deltaY)
    let touchY = 0
    const onTouchStart = (e: TouchEvent) => { touchY = e.touches[0].clientY }
    const onTouchMove = (e: TouchEvent) => { const y = e.touches[0].clientY; scroll(touchY - y); touchY = y }
    el.addEventListener('wheel', onWheel, { passive: true })
    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', onTouchMove, { passive: true })

    let closed = false
    const connect = () => {
      ws = new WebSocket(wsUrl(`/ws/screen?name=${encodeURIComponent(name)}`))
      ws.onopen = layout
      ws.onmessage = ev => {
        const text = String(ev.data)
        if (text.startsWith('{"cols":')) {
          cols = JSON.parse(text).cols
          return layout()
        }
        // clear and redraw as one synchronized frame: reset() blanked the screen until the new text was parsed,
        // so it blinked on every update (twice a second while the agent works)
        const frame = text.replace(/\n$/, '').replace(/\n/g, '\r\n')
        // keep your place if you've scrolled up to read; only follow the bottom when you're already there
        const buf = term.buffer.active
        const up = buf.baseY - buf.viewportY
        term.write(`\x1b[?2026h\x1b[0m\x1b[H\x1b[2J\x1b[3J${frame}\x1b[?2026l`, () => term.scrollToLine(Math.max(term.buffer.active.baseY - up, 0)))
      }
      // the agent may be restarting or the Mac waking up: retry quietly
      ws.onclose = () => !closed && setTimeout(connect, 2000)
    }
    connect()
    return () => {
      closed = true
      ws?.close()
      ro.disconnect()
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
      term.dispose()
    }
  }, [name])

  return <div className="screen" ref={box} />
}

const ARROWS = { Up: 'A', Down: 'B', Right: 'C', Left: 'D' }
// keys the phone keyboard doesn't have
const KEYBAR: [string, string][] = [['esc', '\x1b'], ['⇥', '\t'], ['⇧⇥', '\x1b[Z'], ['^C', '\x03'], ['←', 'Left'], ['↑', 'Up'], ['↓', 'Down'], ['→', 'Right'], ['⏎', '\r']]

/** A real, typeable terminal attached to the agent's tmux session. Closing it detaches; the agent keeps running.
 *  For shells, tabs switch between the open ones and + starts another; typing exit ends one. */
export function FullTerminal({ name, onClose }: { name: string; onClose: () => void }) {
  const [cur, setCur] = useState(name)
  const shell = isShell(cur)
  const [tabs, setTabs] = useState<string[]>([])
  const loadTabs = () => api.get<string[]>('/api/shells').then(t => { setTabs(t); return t }).catch(() => null)
  const shown = shell ? [...new Set([...tabs, cur])].sort((a, b) => shellNo(a) - shellNo(b)) : []
  const next = () => { let n = 1; while (shown.some(t => shellNo(t) === n)) n++; return n === 1 ? SHELL : `${SHELL}-${n}` }
  const box = useRef<HTMLDivElement>(null)
  const keys = useRef<(k: string) => void>(() => {})
  const [ctrl, setCtrl] = useState(false)
  const ctrlOn = useRef(false)
  ctrlOn.current = ctrl
  // callers pass a fresh onClose each render (the page re-renders on every 2 s poll); depending on it reconnected the
  // terminal, and tmux redrew the whole screen, every 2 s
  const close = useRef(onClose)
  close.current = onClose

  useEffect(() => {
    // smaller on a phone, so a normal-width line fits without wrapping
    const term = new Terminal({ fontFamily: FONT, fontSize: matchMedia('(max-width: 700px)').matches ? 10 : 13, lineHeight: 1.2, theme: THEME, cursorBlink: true })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(box.current!)
    fit.fit()
    const ws = new WebSocket(wsUrl(`/ws/pty?name=${encodeURIComponent(cur)}&cols=${term.cols}&rows=${term.rows}`))
    ws.onopen = () => { if (shell) loadTabs() } // a new shell exists once its socket opens
    ws.onmessage = ev => term.write(typeof ev.data === 'string' ? ev.data : new Uint8Array(ev.data))
    const note = (t: string) => term.write(`\r\n\x1b[2m[${t}]\x1b[0m\r\n`)
    ws.onclose = () => shell
      ? loadTabs().then(t => note(t && !t.includes(cur) ? 'this shell ended · + starts a new one' : 'disconnected — the shell keeps running'))
      : note('disconnected — the agent keeps running')
    const out = (d: string) => ws.readyState === ws.OPEN && ws.send(d)
    // the phone keyboard has no Ctrl: the Ctrl key in the bar turns the next letter typed into its control code
    const input = term.onData(d => {
      if (ctrlOn.current && /^[a-z]$/i.test(d)) { setCtrl(false); return out(String.fromCharCode(d.toUpperCase().charCodeAt(0) & 31)) }
      out(d)
    })
    keys.current = k => {
      const arrow = ARROWS[k as keyof typeof ARROWS]
      out(arrow ? (term.modes.applicationCursorKeysMode ? '\x1bO' : '\x1b[') + arrow : k)
      term.focus()
    }
    const resize = term.onResize(({ cols, rows }) => ws.readyState === ws.OPEN && ws.send(JSON.stringify({ resize: [cols, rows] })))
    const ro = new ResizeObserver(() => fit.fit())
    ro.observe(box.current!)
    term.focus()
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && e.metaKey && close.current()
    addEventListener('keydown', esc)
    return () => {
      removeEventListener('keydown', esc)
      input.dispose()
      resize.dispose()
      ro.disconnect()
      ws.close()
      term.dispose()
    }
  }, [cur])

  return (
    <div className="overlay term-overlay" role="dialog" aria-label={shell ? 'Terminal' : `Terminal for ${cur}`}>
      <div className="term-bar">
        {shell ? (
          <div className="term-tabs" role="tablist">
            {shown.map(t => <button key={t} role="tab" aria-selected={t === cur} className={t === cur ? 'on' : ''} onClick={() => setCur(t)}>Shell {shellNo(t)}</button>)}
            <button onClick={() => setCur(next())} aria-label="New shell" title="New shell">+</button>
          </div>
        ) : <span className="term-title">{cur}</span>}
        <span className="hint">{shell ? 'Shells on your Mac keep running when you close this; type exit to end one' : 'Typing goes straight to the agent'} · ⌘Esc closes</span>
        <button className="btn term-close" onClick={onClose}>Close</button>
      </div>
      <div className="term-full" ref={box} />
      <div className="term-keys">
        {KEYBAR.map(([label, k]) => (
          <button key={label} onMouseDown={e => e.preventDefault()} onClick={() => keys.current(k)}>{label}</button>
        ))}
        <button className={ctrl ? 'on' : ''} onMouseDown={e => e.preventDefault()} onClick={() => setCtrl(c => !c)} title="Then type a letter, e.g. Ctrl then c">Ctrl</button>
      </div>
    </div>
  )
}
