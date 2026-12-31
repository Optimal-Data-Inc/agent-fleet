// Live model lists for the New Agent dropdown, so a new release shows up without a code change.
// Claude: hand-kept, since its live list needs an API key and Fleet has none. Codex: the list the Codex CLI keeps fresh in
// ~/.codex/models_cache.json. Cursor: `cursor-agent models`. Copilot has no list command.
// A tool that fails here keeps the hand-kept list in web/src/components.tsx.
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

export type Models = Record<string, [id: string, label: string][]>

// Hand-kept lists for a tool whose live list fails (e.g. logged out), so no client gets an empty dropdown.
// Claude's and Copilot's lines are always hand-kept. "Other…" covers anything missing.
const FALLBACK: Models = {
  claude: [['claude-fable-5-2', 'Fable 5.2'], ['claude-opus-5-6', 'Opus 5.6'], ['claude-sonnet-5-6', 'Sonnet 5.6'], ['claude-haiku-5-5', 'Haiku 5.5']],
  codex: [['gpt-6-astra', 'GPT-6 Astra']],
  cursor: ['auto', 'composer-2.5', 'gpt-5.3-codex', 'gpt-5.3-codex-high', 'claude-opus-5-thinking-high', 'claude-sonnet-5-thinking-high',
    'gpt-5.6-sol-high', 'gemini-3.7-flash-high', 'grok-4.7-medium'].map(m => [m, m]),
  copilot: [['auto', 'auto'], ['gpt-5.6-luna', 'gpt-5.6-luna'], ['mai-code-1.1-flash', 'mai-code-1.1-flash']],
}

async function codex(): Promise<Models[string]> {
  const d = JSON.parse(await readFile(join(homedir(), '.codex/models_cache.json'), 'utf8'))
  return (d.models as { slug: string; display_name: string; visibility: string; priority: number }[])
    .filter(m => m.visibility === 'list').sort((a, b) => a.priority - b.priority).map(m => [m.slug, m.display_name])
}

export function parseCursor(out: string): Models[string] {
  return out.replace(/\x1b\[[0-9;]*m|​/g, '').split('\n').flatMap(l => {
    const m = /^(\S+) - (.+?)(?: \(current, default\))?\s*$/.exec(l)
    return m ? [[m[1], m[2].replace(/\s+/g, ' ')] as [string, string]] : []
  })
}

async function cursor() {
  return parseCursor((await promisify(execFile)('cursor-agent', ['models'], { timeout: 60_000 })).stdout)
}

async function load(c: { ttl: number }): Promise<Models> {
  const got: Models = {}
  const tools = { codex, cursor }
  await Promise.all(Object.entries(tools).map(async ([tool, fn]) => {
    try { const l = await fn(); if (l.length) got[tool] = l } catch { /* keep the hand-kept list */ }
  }))
  if (Object.keys(got).length < 2) c.ttl = 600_000
  return { ...FALLBACK, ...got }
}

// ponytail: refreshed every 6 h (10 min while a tool is failing, e.g. Cursor not logged in yet)
let cache: { at: number; ttl: number; models: Promise<Models> } | null = null
export function models() {
  if (!cache || Date.now() - cache.at > cache.ttl) {
    const c = cache = { at: Date.now(), ttl: 6 * 3600_000, models: null as unknown as Promise<Models> }
    c.models = load(c)
  }
  return cache.models
}
