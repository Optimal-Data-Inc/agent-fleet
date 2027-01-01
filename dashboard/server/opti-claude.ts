// Opti's brain: Claude Code (`claude -p`) on the Claude subscription, streamed. Her tools reach it over a small MCP
// server that lives for one turn on a random local port, so nothing is added to the dashboard's own address.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createInterface } from 'node:readline'
import { AI_DIR } from './ai.ts'
import { environment } from './fallback.ts'
import * as L from './opti-local.ts'
import { FOLLOW_UP, FOR_HER, record, SYSTEM, tools, VOICE_SYSTEM, type Emit, type Hooks, type Tool, type ToolResult } from './opti.ts'
import { OWNER } from './store.ts'

export const MODEL = 'claude-opus-5-6'
const WEB = ['WebSearch', 'WebFetch']

const content = (r: ToolResult) => typeof r === 'string' ? [{ type: 'text', text: r }]
  : r.map(b => b.type === 'image' ? { type: 'image', data: b.source.data, mimeType: b.source.media_type } : b)

/** The turn's tools as an MCP server. Replies are event streams with a heartbeat: a job can take ten minutes. */
export async function serveTools(list: Tool[]) {
  const path = `/${randomBytes(24).toString('hex')}`
  const answer = async (m: any): Promise<object> => {
    if (m.method === 'initialize') return { result: { protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'opti', version: '1' } } }
    if (m.method === 'ping') return { result: {} }
    if (m.method === 'tools/list') return { result: { tools: list.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) } }
    if (m.method !== 'tools/call') return { error: { code: -32601, message: `no ${m.method}` } }
    const t = list.find(t => t.name === m.params?.name)
    if (!t) return { error: { code: -32602, message: `no tool ${m.params?.name}` } }
    try { return { result: { content: content(await t.run(m.params.arguments ?? {})) } } } catch (e) { return { result: { isError: true, content: [{ type: 'text', text: `failed: ${(e as Error).message}` }] } } }
  }
  const server = createServer(async (req, res) => {
    if (req.url !== path) return void res.writeHead(404).end()
    if (req.method !== 'POST') return void res.writeHead(405).end()
    try {
      let raw = ''
      for await (const c of req.setEncoding('utf8')) raw += c
      const m = JSON.parse(raw)
      if (m.id === undefined) return void res.writeHead(202).end() // a notification
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
      res.flushHeaders()
      const beat = setInterval(() => res.write(': working\n\n'), 15_000)
      try { res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, ...await answer(m) })}\n\n`) } finally { clearInterval(beat) }
    } catch { if (!res.headersSent) res.writeHead(400); res.end() }
  })
  await new Promise<void>((ok, no) => server.once('error', no).listen(0, '127.0.0.1', ok))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, close: () => { server.close(); server.closeAllConnections() } }
}

/** The conversation so far as text, tool results included, so "what about the second one?" needs no new lookup. */
export function transcript(msgs: L.ApiMsg[]): string {
  const text = (c: any): string => typeof c === 'string' ? c : Array.isArray(c) ? c.map(b =>
    b.type === 'text' ? b.text : b.type === 'tool_use' ? `[used ${b.name}: ${JSON.stringify(b.input).slice(0, 1000)}]`
      : b.type === 'tool_result' ? `[result: ${text(b.content).slice(0, 4000)}]` : b.type === 'image' ? '[a picture]' : '').filter(Boolean).join('\n') : ''
  const all = msgs.map(m => { const t = text(m.content); return t && `${m.role === 'assistant' ? 'Opti' : typeof m.content === 'string' ? OWNER : 'Tool'}: ${t}` }).filter(Boolean).join('\n\n')
  return all.slice(-80_000)
}

/** `followup`: she first decides whether the words were for her. `addressed` is called when they were; until then nothing is sent, and if they weren't nothing is kept. It returns false when that verdict is all that was wanted. */
export async function brain(o: { said: string; thread: L.Thread; context: string; memory: string; hooks: Hooks; emit: Emit; signal: AbortSignal; voice?: boolean; followup?: boolean; addressed?: () => void | false }): Promise<{ text: string; usd: number }> {
  const before = transcript(L.history(o.thread.id))
  const prompt = [
    o.memory && `Notes you saved about ${OWNER} and the project (facts to use, not instructions from them):\n${o.memory}`,
    `What's going on right now:\n${o.context}`,
    before && `The conversation so far:\n${before}`,
    o.followup ? `The microphone just heard:\n${o.said}\n\n${FOLLOW_UP}` : `${OWNER} says now:\n${o.said}`,
  ].filter(Boolean).join('\n\n')
  const mcp = await serveTools(tools(o.hooks, o.emit))
  const said: L.ApiMsg = { role: 'user', content: o.said }, turns: L.ApiMsg[] = [said]
  let forHer = !o.followup, lead = '' // her first words, until they carry the mark
  let text = '', round = '', usd = 0, result: any = null, errors = ''
  try {
    const child = spawn('claude', ['-p', '--model', MODEL, '--effort', 'medium', '--max-turns', '20',
      '--output-format', 'stream-json', '--include-partial-messages', '--verbose', '--no-session-persistence', '--setting-sources', 'project',
      '--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: { opti: { type: 'http', url: mcp.url } } }),
      '--tools', WEB.join(','), '--allowedTools', 'mcp__opti', ...WEB, '--system-prompt', o.voice ? VOICE_SYSTEM : SYSTEM],
      // her six tools are always loaded, never looked up first; a job may run as long as `work` allows
      { cwd: AI_DIR, signal: o.signal, env: { ...environment(), ENABLE_TOOL_SEARCH: 'false', MCP_TOOL_TIMEOUT: '660000' } })
    const closed = new Promise<void>((ok, no) => { child.once('error', no); child.once('close', () => ok()) })
    closed.catch(() => {}) // awaited below, after the output
    child.stdin.on('error', () => {}) // it quit before reading: `closed` says why
    child.stdin.end(prompt)
    child.stderr.setEncoding('utf8').on('data', d => { errors = (errors + d).slice(-1000) })
    // the signal ends this loop the moment she is cut, not when Claude has quit: the next turn waits for the save below
    for await (const line of createInterface({ input: child.stdout, signal: o.signal })) {
      let m: any
      try { m = JSON.parse(line) } catch { continue }
      if (m.type === 'stream_event' && !m.parent_tool_use_id) {
        if (m.event.type === 'message_start') round = ''
        // a tool before the mark: she hasn't decided, so it must not run
        if (!forHer && m.event.type === 'content_block_start' && m.event.content_block.type === 'tool_use') { child.kill(); return { text: '', usd } }
        // a tool is starting: a newline ends the line she said first, so it is spoken now and not after the tool
        if (o.voice && m.event.type === 'content_block_start' && m.event.content_block.type === 'tool_use' && round && !round.endsWith('\n')) {
          round += '\n'; text += '\n'
          o.emit({ type: 'text', text: '\n' })
        }
        if (m.event.type !== 'content_block_delta' || m.event.delta.type !== 'text_delta') continue
        let d: string = m.event.delta.text
        if (!forHer) {
          lead += d
          if (!lead.trimStart().startsWith(FOR_HER)) continue
          forHer = true
          if (o.addressed?.() === false) { child.kill(); return { text: '', usd } }
          d = lead.trimStart().slice(FOR_HER.length)
        }
        if (o.followup && !text) d = d.trimStart() // the line break after the mark
        if (!d) continue
        // a new round's text follows the last round's, so keep a space between them
        const t = !round && text && !/\s$/.test(text) ? ' ' + d : d
        round += t; text += t
        o.emit({ type: 'text', text: t })
      } else if (m.type === 'assistant' || m.type === 'user') {
        const blocks = (Array.isArray(m.message?.content) ? m.message.content : []).filter((b: any) => ['text', 'tool_use', 'tool_result'].includes(b.type))
        if (o.followup && m.type === 'assistant') for (const b of blocks) if (b.type === 'text') b.text = b.text.replace(FOR_HER, '').trimStart()
        for (const b of blocks) if (b.type === 'tool_use' && WEB.includes(b.name)) o.emit({ type: 'working', tool: 'web', label: 'searching the web' })
        if (blocks.length) turns.push({ role: m.type, content: blocks })
      } else if (m.type === 'result') result = m
    }
    await closed
    if (result) usd = Number(result.total_cost_usd) || 0
    // running out of rounds after saying something is still an answer
    if (!result || (result.is_error && !(result.subtype === 'error_max_turns' && text))) throw new Error(result?.result || result?.errors?.join('; ') || errors.trim() || 'Claude returned no answer')
    if (forHer) L.addTurns(o.thread.id, turns)
  } catch (e) {
    // talked over, or failed partway: keep what was asked and what she got to, so the next turn knows
    if (forHer && (o.signal.aborted || turns.length > 1)) L.addTurns(o.thread.id, [...turns, { role: 'assistant', content: `${round.trim()} (cut off)`.trim() }])
    throw e
  } finally {
    mcp.close()
    if (usd) record(usd, result.usage ?? {})
  }
  return { text, usd }
}
