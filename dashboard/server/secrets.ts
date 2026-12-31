// Keys an agent asks the owner for (`fleet secret ask NAME`). The agent's page in the app shows a box to paste the key
// into; it is written straight to ~/.fleet/secrets/NAME (readable only by this user) and never passes through the chat.
// The agent then uses it with `fleet secret run NAME -- COMMAND` and removes it with `fleet secret rm NAME`.
// ponytail: open requests live in memory, so a server restart drops them and the agent asks again.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FLEET_DIR } from './store.ts'

export type KeyAsk = { name: string; why: string }
export const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const asks = new Map<string, KeyAsk>() // agent name → the key it is waiting for

export const keyAsk = (agent: string) => asks.get(agent) ?? null
export const ask = (agent: string, name: string, why: string) => { asks.set(agent, { name, why }) }
export const cancel = (agent: string) => asks.delete(agent)

/** Save the key; returns the agents that were waiting for it. */
export function save(name: string, value: string, dir = join(FLEET_DIR, 'secrets')): string[] {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeFileSync(join(dir, name), value, { mode: 0o600 })
  const waiting = [...asks].filter(([, k]) => k.name === name).map(([agent]) => agent)
  for (const a of waiting) asks.delete(a)
  return waiting
}
