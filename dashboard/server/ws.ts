// /ws/screen: a read-only live view of an agent's screen. /ws/pty: a real terminal attached to its tmux session,
// or to a plain shell session (terminal, terminal-2, …) the dashboard starts on first use and keeps between visits.
import type { IncomingMessage, Server } from 'node:http'
import { homedir } from 'node:os'
import type { Duplex } from 'node:stream'
import pty from 'node-pty'
import { WebSocketServer, type WebSocket } from 'ws'
import { list } from './state.ts'
import { config } from './store.ts'
import { capture, fitPane, paneWidth, run, scrollPane } from './tmux.ts'

export const isShell = (name: string) => /^terminal(-[2-9]|-[1-9]\d)?$/.test(name)

// has-session fails when it's gone; then start it in the folder agents start in
const ensureShell = (name: string) => run('tmux', ['has-session', '-t', `=${name}`])
  .catch(() => run('tmux', ['new-session', '-d', '-s', name, '-c', config.cwd || homedir()]))

/** The shell sessions open right now, in tab order. */
export const shells = () => run('tmux', ['list-sessions', '-F', '#{session_name}']).catch(() => '')
  .then(out => out.split('\n').filter(isShell).sort((a, b) => (Number(a.slice(9)) || 1) - (Number(b.slice(9)) || 1)))

const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 })

// Frames are the raw screen (with colors); a JSON {"cols": N} message comes first and whenever the pane width
// changes, so the page can lay the screen out at the agent's real width instead of re-wrapping it.
function screen(ws: WebSocket, name: string) {
  let last = ''
  let lastCols = 0
  const tick = async () => {
    const [now, cols] = await Promise.all([capture(name, true).catch(() => null), paneWidth(name).catch(() => 0)])
    if (now === null) return ws.close(4404, 'session gone')
    if (ws.readyState !== ws.OPEN) return
    if (cols && cols !== lastCols) ws.send(JSON.stringify({ cols: (lastCols = cols) }))
    if (now !== last) ws.send((last = now))
  }
  tick()
  const timer = setInterval(tick, 500)
  ws.on('close', () => clearInterval(timer))
  // Typing never reaches the agent from here. Two messages do: the panel's size, so a pane nobody has open grows to
  // fill it (fullscreen agents keep no scrollback, so the pane's size is all there is to see), and wheel scrolls.
  ws.on('message', data => {
    try {
      const m = JSON.parse(data.toString())
      if (Array.isArray(m.size)) fitPane(name, m.size[0], m.size[1]).then(() => { last = '' }).catch(() => {})
      if (m.scroll === 'up' || m.scroll === 'down') scrollPane(name, m.scroll).catch(() => {})
    } catch {}
  })
}

function terminal(ws: WebSocket, name: string, cols: number, rows: number) {
  // ponytail: attaching resizes the tmux window to this client (window-size latest); detaching gives it back
  // -T sync: xterm.js understands synchronized updates, so tmux sends each redraw as one frame instead of the
  // half-drawn pieces that made the terminal flicker (tmux can't tell that from TERM=xterm-256color alone)
  const term = pty.spawn('tmux', ['-T', 'sync', 'attach-session', '-t', `=${name}`], {
    name: 'xterm-256color', cols, rows, cwd: homedir(), env: { ...process.env, TERM: 'xterm-256color' } as Record<string, string>,
  })
  term.onData(d => ws.readyState === ws.OPEN && ws.send(d))
  term.onExit(() => ws.close())
  ws.on('message', (data, isBinary) => {
    const text = data.toString()
    if (!isBinary && text.startsWith('{"resize":')) {
      try {
        const [c, r] = JSON.parse(text).resize
        if (c > 0 && r > 0 && c < 1000 && r < 1000) term.resize(c, r)
        return
      } catch {} // not a resize message after all; treat as typed input
    }
    term.write(text)
  })
  ws.on('close', () => term.kill())
}

export function attach(server: Server, authorized: (req: IncomingMessage) => boolean) {
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const name = url.searchParams.get('name') ?? ''
    const kind = url.pathname === '/ws/screen' ? 'screen' : url.pathname === '/ws/pty' ? 'pty' : ''
    const ok = (kind === 'pty' && isShell(name)) || list().some(a => a.name === name && a.controllable)
    if (!authorized(req) || !ok || !kind) {
      socket.write(`HTTP/1.1 ${authorized(req) ? 404 : 401} \r\n\r\n`)
      return socket.destroy()
    }
    wss.handleUpgrade(req, socket, head, async ws => {
      if (kind === 'screen') return screen(ws, name)
      const num = (k: string, d: number) => Math.min(Math.max(Number(url.searchParams.get(k)) || d, 20), 500)
      if (isShell(name)) await ensureShell(name).catch(e => console.error('terminal:', e))
      terminal(ws, name, num('cols', 120), num('rows', 40))
    })
  })
}
