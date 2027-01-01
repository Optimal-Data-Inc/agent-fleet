// Thin tmux wrappers. Sessions are always targeted as `=NAME:` (exact match) and arguments go in as an argv
// array, never through a shell.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileP = promisify(execFile)

export const run = async (cmd: string, args: string[], cwd?: string, timeout?: number) =>
  (await execFileP(cmd, args, { cwd, maxBuffer: 16 << 20, timeout, killSignal: 'SIGKILL' })).stdout

// -u: launchd starts the server with no locale, and tmux then prints every tab as _
const tmux = (...args: string[]) => run('tmux', ['-u', ...args])
const target = (name: string) => `=${name}:`

/** What tells one session from every other, whatever they are called: tmux's own id for it, and when it started (ids begin
 *  again at $0 when tmux itself restarts). */
const KEY = '#{session_id}:#{session_created}'
export const sessionKey = async (name: string) => (await tmux('display-message', '-p', '-t', target(name), KEY)).trim()
/** Close exactly that session; one that is already gone is fine. */
export async function killSession(key: string) {
  if (!(await tmux('list-sessions', '-F', KEY).catch(() => '')).split('\n').includes(key)) return
  await tmux('kill-session', '-t', key.split(':')[0])
}

export type Pane = { session: string; key: string; paneId: string; pid: number; dead: boolean; exitStatus: number | null; signal: string }

export async function panes(): Promise<Pane[]> {
  let out = ''
  try {
    out = await tmux('list-panes', '-a', '-F',
      `#{session_name}\t${KEY}\t#{pane_id}\t#{pane_pid}\t#{pane_dead}\t#{pane_dead_status}\t#{pane_dead_signal}`)
  } catch {
    return [] // no tmux server running
  }
  return out.split('\n').filter(Boolean).map(line => {
    const [session, key, paneId, pid, dead, status, signal] = line.split('\t')
    return { session, key, paneId, pid: Number(pid), dead: dead === '1', exitStatus: status ? Number(status) : null, signal }
  })
}

export const capture = (name: string, ansi = false) =>
  tmux('capture-pane', '-p', ...(ansi ? ['-e'] : []), '-t', target(name), '-S', '-200')

export const paneWidth = async (name: string) =>
  Number((await tmux('display-message', '-p', '-t', target(name), '#{pane_width}')).trim())

/** Size a pane nobody is attached to (a terminal attached elsewhere keeps its own size). resize-window pins the
 *  window to manual sizing; unsetting it right after keeps this size until a real terminal attaches and takes over. */
export async function fitPane(name: string, cols: number, rows: number) {
  if (!(cols >= 20 && cols <= 500 && rows >= 5 && rows <= 300)) return
  const [attached, w, h] = (await tmux('display-message', '-p', '-t', target(name), '#{session_attached} #{window_width} #{window_height}')).trim().split(' ').map(Number)
  if (attached || (w === Math.floor(cols) && h === Math.floor(rows))) return
  await tmux('resize-window', '-t', target(name), '-x', String(Math.floor(cols)), '-y', String(Math.floor(rows)))
  await tmux('set-option', '-w', '-t', target(name), '-u', 'window-size')
}

/** One mouse-wheel notch, sent the way a terminal would, only to an agent that asked for the mouse (Claude's fullscreen
 *  view): that's its only scrollback. Anything else gets nothing, so this can never type into it. */
export async function scrollPane(name: string, dir: 'up' | 'down') {
  if ((await tmux('display-message', '-p', '-t', target(name), '#{mouse_sgr_flag}')).trim() !== '1') return
  const hex = [...Buffer.from(`\x1b[<${dir === 'up' ? 64 : 65};1;1M`)].map(b => b.toString(16))
  await tmux('send-keys', '-t', target(name), '-H', ...hex)
}

// Text goes in as a bracketed paste so multi-line replies land as one message, then Enter submits it.
export async function sendText(name: string, text: string) {
  const load = execFileP('tmux', ['-u', 'load-buffer', '-b', 'fleet-reply', '-']) // on stdin: tmux refuses a command over about 16 KB
  load.child.stdin!.on('error', () => {}) // it quit before reading: `load` says why
  load.child.stdin!.end(text)
  await load
  await tmux('paste-buffer', '-p', '-d', '-b', 'fleet-reply', '-t', target(name))
  await tmux('send-keys', '-t', target(name), 'Enter')
}

export const KEYS = /^(Escape|Enter|Up|Down|Tab|BTab|Space|[1-9]|[a-z])$/

export async function sendKey(name: string, key: string) {
  if (!KEYS.test(key)) throw new Error(`key not allowed: ${key}`)
  return tmux('send-keys', '-t', target(name), key)
}
