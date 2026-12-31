// Following a subagent's own work: Claude's subagent logs (all sidechain) and Codex's spawned threads.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'

const home = mkdtempSync(join(tmpdir(), 'fleet-subchat-'))
process.env.HOME = home // history.ts reads HOME once, at import
const { codexSubagents, transcript } = await import('../server/history.ts')
const line = (o: object) => `${JSON.stringify(o)}\n`

test('a Claude subagent opens as its own chat, though every line in its log is a sidechain', async () => {
  const dir = join(home, '.claude', 'projects', 'p', 'sid-1', 'subagents')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'agent-abc123def.jsonl'),
    line({ type: 'user', isSidechain: true, message: { role: 'user', content: 'Check the search page' } }) +
    line({ type: 'assistant', isSidechain: true, message: { role: 'assistant', content: [{ type: 'text', text: 'Search works.' }] } }))
  expect((await transcript('claude', 'agent-abc123def'))?.messages).toEqual([
    { role: 'user', text: 'Check the search page' }, { role: 'assistant', text: 'Search works.' }])
})

test('Codex subagents: spawned threads of a conversation, running until the turn ends, chat starting at its own task', async () => {
  mkdirSync(join(home, '.codex'), { recursive: true })
  const db = new DatabaseSync(join(home, '.codex', 'state_5.sqlite'))
  db.exec(`CREATE TABLE threads (id TEXT, agent_nickname TEXT, agent_path TEXT, title TEXT, rollout_path TEXT, updated_at_ms INTEGER);
    CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT, status TEXT)`)
  const now = Date.now()
  const add = (id: string, path: string, events: string[], minsAgo: number) => {
    const file = join(home, `${id}.jsonl`)
    writeFileSync(file, line({ type: 'session_meta', payload: { source: { subagent: { thread_spawn: { parent_thread_id: 'parent-1' } } } } }) +
      line({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text: "the parent's earlier chat" }] } }) +
      line({ type: 'response_item', payload: { type: 'agent_message', author: '/root', content: ['Payload:', '{"type":"encrypted_content"}'] } }) +
      line({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ text: 'On it.' }] } }) +
      events.map(t => line({ type: 'event_msg', payload: { type: t } })).join(''))
    db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?)').run(id, id === 'kid-aaaa' ? 'Franklin' : 'Pauli', path, 'Parent title', file, now - minsAgo * 60_000)
    db.prepare("INSERT INTO thread_spawn_edges VALUES ('parent-1', ?, 'open')").run(id)
  }
  add('kid-aaaa', '/root/desktop_nav_qa', ['task_started'], 1)
  add('kid-bbbb', '/root/mobile_nav_qa', ['task_started', 'task_complete'], 5)
  add('kid-cccc', '/root/old', ['task_started'], 13 * 60) // older than 12 h
  db.close()
  expect(codexSubagents('parent-1', now).map(s => [s.id, s.description, s.type, s.running]))
    .toEqual([['kid-aaaa', 'desktop nav qa', 'Franklin', true], ['kid-bbbb', 'mobile nav qa', 'Pauli', false]])
  expect((await transcript('codex', 'kid-aaaa'))?.messages).toEqual([
    { role: 'user', text: 'Message from the main agent (Codex keeps its wording private)' }, { role: 'assistant', text: 'On it.' }])
})
