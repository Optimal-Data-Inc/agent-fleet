// Small screens agents build to ask the owner things faster than chat (`fleet tool open`). A tool is one HTML page with
// everything inside it. It opens on the agent's page in the app, sealed: it gets the agent's items and can save progress
// and send one answer, nothing else. Tapping Keep saves the page to ~/.fleet/tools/NAME.html for every agent to use.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { db, FLEET_DIR } from './store.ts'

export const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/
const DIR = join(FLEET_DIR, 'tools'), ANSWERS = join(FLEET_DIR, 'answers')
const file = (name: string) => join(DIR, `${name}.html`)
const meta = (html: string, name: string) => {
  const tag = html.match(new RegExp(`<meta\\s+name=["']${name}["'][^>]*>`, 'i'))?.[0] ?? ''
  return (tag.match(/content="([^"]*)"/i) ?? tag.match(/content='([^']*)'/i))?.[1].trim() ?? ''
}

export type Tool = { name: string; about: string; takes: string }
export const html = (name: string) => (NAME.test(name) && existsSync(file(name)) ? readFileSync(file(name), 'utf8') : null)
export const tools = (): Tool[] => (existsSync(DIR) ? readdirSync(DIR) : []).filter(f => f.endsWith('.html') && NAME.test(f.slice(0, -5))).sort()
  .map(f => { const name = f.slice(0, -5), h = html(name)!; return { name, about: meta(h, 'description'), takes: meta(h, 'fleet-data') } })
export const remove = (name: string) => { if (NAME.test(name)) rmSync(file(name), { force: true }) }

type Row = { agent: string; id: string; name: string; why: string; html: string; data: string; count: number; state: string; answered: number }
const byId = (id: string) => db.prepare('SELECT * FROM tool_asks WHERE id = ?').get(id) as Row | undefined

/** How many things it asks about: the data's length, or its `items`'. */
const count = (data: unknown) => { const xs = Array.isArray(data) ? data : (data as { items?: unknown } | null)?.items; return Array.isArray(xs) ? xs.length : 0 }

/** Open a tool on the agent's page, replacing the one it had. `page` is a new tool's HTML; without it, `name` is a kept one. */
export function open(agent: string, name: string, why: string, data: unknown, page?: string) {
  if (!NAME.test(name)) throw new Error('tool name: lowercase letters, digits and -, up to 40')
  const h = page ?? html(name)
  if (!h) throw new Error(`no kept tool named ${name}; see: fleet tool list`)
  if (!meta(h, 'description')) throw new Error('the page needs <meta name="description" content="what this tool is for"> so other agents can find it')
  if (!/\bfleet\s*\.\s*answer\b/.test(h)) throw new Error('the page never calls fleet.answer(…), so nothing would come back')
  if (/type\s*=\s*["']?password/i.test(h)) throw new Error('a tool never asks for a password or key: use fleet sudo or fleet secret ask')
  const id = randomUUID()
  db.prepare('INSERT OR REPLACE INTO tool_asks (agent, id, name, why, html, data, count) VALUES (?, ?, ?, ?, ?, ?, ?)').run(agent, id, name, why, h, JSON.stringify(data ?? null), count(data))
  return { id, count: count(data) }
}

export type ToolAsk = { id: string; name: string; why: string; count: number; started: boolean; answered: boolean; kept: boolean }
/** Every agent's open tool, for its card. `kept`: this name is already in the toolbox (so Keep replaces it). */
export const asks = () => new Map((db.prepare("SELECT agent, id, name, why, count, state != 'null' AS started, answered FROM tool_asks").all() as (Row & { started: number })[])
  .map(r => [r.agent, { id: r.id, name: r.name, why: r.why, count: r.count, started: !!r.started, answered: !!r.answered, kept: existsSync(file(r.name)) } as ToolAsk]))

export const rename = (from: string, to: string) => db.prepare('UPDATE OR REPLACE tool_asks SET agent = ? WHERE agent = ?').run(to, from)

// No network, frames or forms: a page that is only itself. The app and the web version also refuse to leave it.
const POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'"
// Fleet's colors, so tools look alike: var(--text) on var(--bg), cards on var(--card)
const THEME = `:root{color-scheme:light dark;--bg:#f3f4f6;--card:#fff;--text:#1d1d1f;--dim:#5f6168;--line:#e3e3e8;--yes:#16a34a;--no:#dc2626;--accent:#1a2744}
@media(prefers-color-scheme:dark){:root{--bg:#050505;--card:#111418;--text:#f2f2f4;--dim:#a8a9ae;--line:#333336;--yes:#22c55e;--no:#ef4444;--accent:#4b6cb7}}
*{box-sizing:border-box}html,body{height:100%;margin:0}body{font:17px/1.4 -apple-system,system-ui,sans-serif;color:var(--text);background:var(--bg);-webkit-text-size-adjust:100%}
button{font:inherit;color:inherit;min-height:44px}`

const inScript = (v: string) => v.replace(/</g, '\\u003c') // data can't close the script it sits in

/** The sealed page for an open tool, or null when it was answered or replaced. */
export function page(id: string) {
  const r = byId(id)
  if (!r || r.answered) return null
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><style>${THEME}</style><script>
delete window.RTCPeerConnection;
window.fleet = (() => {
  const post = (kind, value) => { const m = { kind, value: JSON.stringify(value === undefined ? null : value) }
    const app = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.fleet
    app ? app.postMessage(m) : parent.postMessage({ fleet: m }, '*') }
  return { data: ${inScript(r.data)}, saved: ${inScript(r.state)}, save: v => post('save', v), answer: v => post('answer', v) }
})()
</script></head>${r.html}`
}

/** Progress so far. False when it was answered or replaced meanwhile. */
export const save = (id: string, state: unknown) => db.prepare('UPDATE tool_asks SET state = ? WHERE id = ? AND answered = 0').run(JSON.stringify(state ?? null), id).changes > 0

/** Takes the answer once; returns the message for the agent, or null when it was already answered or replaced. */
export function answer(id: string, value: unknown) {
  const r = byId(id)
  if (!r || !db.prepare('UPDATE tool_asks SET answered = 1 WHERE id = ? AND answered = 0').run(id).changes) return null
  let said = JSON.stringify(value ?? null)
  if (said.length > 4000) {
    mkdirSync(ANSWERS, { recursive: true, mode: 0o700 })
    const path = join(ANSWERS, `${id}.json`)
    writeFileSync(path, JSON.stringify(value, null, 1), { mode: 0o600 })
    said = `saved in ${path}`
  }
  if (html(r.name) === r.html) db.prepare('DELETE FROM tool_asks WHERE id = ?').run(id) // already kept: nothing left to offer
  return { agent: r.agent, text: `[Fleet] The owner answered your tool "${r.name}" (${r.why}). This is an answer, not approval for anything that needs an exact yes. Answer: ${said}` }
}

/** Save an answered tool for every agent, over the older version if there is one. */
export function keep(id: string) {
  const r = byId(id)
  if (!r?.answered) return false
  mkdirSync(DIR, { recursive: true, mode: 0o700 })
  writeFileSync(file(r.name), r.html)
  db.prepare('DELETE FROM tool_asks WHERE id = ?').run(id)
  return true
}

/** Put the card away. Returns the message for the agent when it was still waiting for an answer. */
export function dismiss(id: string) {
  const r = byId(id)
  db.prepare('DELETE FROM tool_asks WHERE id = ?').run(id)
  return r && !r.answered ? { agent: r.agent, text: `[Fleet] The owner said not now to your tool "${r.name}" (${r.why}). Carry on with what you can do without it.` } : null
}
