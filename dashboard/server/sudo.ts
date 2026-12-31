// A command that needs the owner's Mac password (`fleet sudo "WHY" -- COMMAND`). The agent's page in the app shows the
// exact command and a password box; Run sends the password here, the command runs once, and the agent gets its output.
// The password is only ever written to sudo's stdin: never to disk, a log, or the chat.
// shortcut: requests and running commands live in memory, so a server restart drops them and the agent asks again.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'

export type SudoAsk = { id: string; why: string; command: string }
type Pending = SudoAsk & { argv: string[]; cwd: string }
const asks = new Map<string, Pending>() // agent name → the command it is waiting for

/** The command as the owner reads it: quoted like a shell, with line breaks and invisible characters spelled out. */
export const shown = (argv: string[]) => argv
  .map(a => /^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replaceAll("'", `'\\''`)}'`).join(' ')
  .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, c => c === '\n' ? '\\n' : `\\u{${c.codePointAt(0)!.toString(16)}}`)

export const sudoAsk = (agent: string): SudoAsk | null => {
  const p = asks.get(agent)
  return p ? { id: p.id, why: p.why, command: p.command } : null
}
export const ask = (agent: string, why: string, argv: string[], cwd: string) => {
  asks.set(agent, { id: randomUUID(), why, command: shown(argv), argv, cwd })
}
const find = (id: string) => [...asks].find(([, p]) => p.id === id)
export const cancel = (id: string) => {
  const hit = find(id)
  if (hit) asks.delete(hit[0])
  return hit?.[0] ?? null
}

// -k: always check the password and never remember it, so no agent can ride on it afterwards
const sudo = (bin: string, argv: string[], password: string, cwd?: string) => new Promise<{ code: number; output: string }>(resolve => {
  const child = spawn(bin, ['-k', '-S', '-p', '', '--', ...argv], { cwd })
  let output = ''
  const add = (d: string) => { output = (output + d).slice(-20_000) }
  child.stdout.setEncoding('utf8').on('data', add)
  child.stderr.setEncoding('utf8').on('data', add)
  child.stdin.on('error', () => {}) // it can exit before reading
  child.on('error', e => resolve({ code: 1, output: e.message }))
  child.on('close', code => resolve({ code: code ?? 1, output: output.replaceAll(password, '[password]').trim().slice(-4000) }))
  child.stdin.end(password + '\n')
})

/** Checks the password, then starts the command. 'gone': answered or replaced since the card was drawn. */
export async function approve(id: string, password: string, bin = '/usr/bin/sudo') {
  if (!find(id)) return 'gone'
  if ((await sudo(bin, ['/usr/bin/true'], password)).code !== 0) return 'wrong'
  const hit = find(id) // looked up again: a second tap or a new request may have landed meanwhile
  if (!hit) return 'gone'
  const [agent, p] = hit
  asks.delete(agent)
  return { agent, command: p.command, done: sudo(bin, p.argv, password, p.cwd) }
}
