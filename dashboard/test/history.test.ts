import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { answered, asked, backgroundJobs, claudeMessages, statusOf } from '../server/history.ts'

describe('asked', () => {
  it('shows a question with numbered options and a plan in full', () => {
    const q = asked('AskUserQuestion', { questions: [{ question: 'Which list?', options: [{ label: 'Build', description: 'code work' }, { label: 'Do' }] }] })
    expect(q).toEqual({ role: 'assistant', text: '**Which list?**\n\n- **1.** Build — code work\n- **2.** Do' })
    expect(asked('ExitPlanMode', { plan: '1. Fix it' })?.text).toContain('1. Fix it')
    expect(asked('Bash', { command: 'ls' })).toBeNull()
  })
  it('shows your answers as your own message', () => {
    expect(answered('AskUserQuestion', { answers: { 'Lunch?': 'Sushi', 'Sides?': 'Fries, Soup' } }, '')).toBe('- Lunch? → **Sushi**\n- Sides? → **Fries, Soup**')
    expect(answered('ExitPlanMode', { plan: 'x' }, '')).toBe('Approved the plan')
    expect(answered('ExitPlanMode', 'Error: smaller', 'Use hello')).toBe('Keep planning: Use hello')
    expect(answered('ExitPlanMode', '', "The user doesn't want to proceed with this tool use.")).toBe('Keep planning')
    expect(answered('Bash', {}, '')).toBe('')
  })
})

describe('statusOf', () => {
  const log = (lines: object[]) => { const f = join(mkdtempSync(join(tmpdir(), 'st-')), 'x.jsonl'); writeFileSync(f, lines.map(l => JSON.stringify(l)).join('\n')); return f }
  it("reads Claude's model and context from its last real reply", () => {
    const u = (n: number) => ({ input_tokens: 5, cache_read_input_tokens: n, cache_creation_input_tokens: 10 })
    expect(statusOf('claude', log([
      { type: 'assistant', message: { model: 'claude-opus-5-5', usage: u(1000) } },
      { type: 'assistant', isSidechain: true, message: { model: 'claude-haiku-5-5', usage: u(9) } },
      { type: 'assistant', message: { model: 'claude-opus-5-5', usage: u(150_000) } },
    ]))).toEqual({ model: 'claude-opus-5-5', effort: '', context: 150_015, window: 200_000 })
  })
  it("reads Codex's model, effort, context and window", () => {
    expect(statusOf('codex', log([
      { type: 'turn_context', payload: { model: 'gpt-6', effort: 'high' } },
      { type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 4000 }, model_context_window: 258_400 } } },
    ]))).toEqual({ model: 'gpt-6', effort: 'high', context: 4000, window: 258_400 })
    expect(statusOf('codex', log([]))).toBeNull()
  })
})

describe('claudeMessages', () => {
  it('shows a message sent while Claude was working', () => {
    const f = join(mkdtempSync(join(tmpdir(), 'cm-')), 'x.jsonl')
    writeFileSync(f, [{ type: 'user', message: { role: 'user', content: 'start' } },
      { type: 'attachment', attachment: { type: 'queued_command', prompt: 'and also this' } },
      { type: 'attachment', attachment: { type: 'something_else', prompt: 'not typed by you' } }].map(l => JSON.stringify(l)).join('\n'))
    expect(claudeMessages(f)).toEqual([{ role: 'user', text: 'start' }, { role: 'user', text: 'and also this' }])
  })
  it('keeps a message Claude Code dropped as an unknown /command', () => {
    const f = join(mkdtempSync(join(tmpdir(), 'cm-')), 'x.jsonl')
    const warn = (content: string) => ({ type: 'system', subtype: 'informational', level: 'warning', content })
    writeFileSync(f, [warn('Unknown command: /admin'), warn('Args from unknown skill: for shipping first'), warn('Unknown command: /x')].map(l => JSON.stringify(l)).join('\n'))
    expect(claudeMessages(f)).toEqual([
      { role: 'user', text: '/admin for shipping first' },
      { role: 'tool', text: 'Not sent: Claude Code has no /admin command, so it dropped this message' },
      { role: 'user', text: '/x' },
      { role: 'tool', text: 'Not sent: Claude Code has no /x command, so it dropped this message' },
    ])
  })
})

describe('! commands', () => {
  it('shows the command and its output as one block from you', () => {
    const f = join(mkdtempSync(join(tmpdir(), 'bash-')), 'x.jsonl')
    const user = (content: string) => ({ type: 'user', message: { role: 'user', content } })
    const long = Array.from({ length: 35 }, (_, i) => `line ${i + 1}`).join('\n')
    writeFileSync(f, [
      user('<bash-input> git status</bash-input>'),
      user('<bash-stdout>\x1b[32mclean\x1b[0m\n</bash-stdout><bash-stderr>warn: x</bash-stderr>'),
      user('<bash-input>seq 35</bash-input>'),
      user(`<bash-stdout>${long}</bash-stdout><bash-stderr></bash-stderr>`),
      user('<bash-input>true</bash-input>'),
      user('<bash-stdout></bash-stdout><bash-stderr></bash-stderr>'),
    ].map(l => JSON.stringify(l)).join('\n'))
    const [a, b, c] = claudeMessages(f)
    expect(a).toEqual({ role: 'user', text: '```\n$ git status\nclean\nwarn: x\n```' })
    expect(b.text.split('\n').slice(0, 4)).toEqual(['```', '$ seq 35', '… 5 earlier lines', 'line 6'])
    expect(b.text.endsWith('line 35\n```')).toBe(true)
    expect(c).toEqual({ role: 'user', text: '```\n$ true\n```' })
  })
})

describe('backgroundJobs', () => {
  it('lists background jobs until they report back or are stopped', () => {
    const f = join(mkdtempSync(join(tmpdir(), 'bg-')), 'x.jsonl')
    const use = (id: string, name: string, input: object) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } })
    const result = (id: string, r: object) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] }, toolUseResult: r })
    writeFileSync(f, [
      use('t1', 'Bash', { command: 'sleep 9', description: 'Poll the EAS build', run_in_background: true }), result('t1', { backgroundTaskId: 'a1' }),
      use('t2', 'Monitor', { command: 'tail -f x', description: 'Watch the upload' }), result('t2', { taskId: 'a2' }),
      use('t3', 'Bash', { command: 'make', description: 'Build it', run_in_background: true }), result('t3', { backgroundTaskId: 'a3' }),
      use('t4', 'Bash', { command: 'ls', description: 'not a job' }), result('t4', {}),
      use('t6', 'Bash', { command: 'npm run build', description: 'Build the web app' }), result('t6', { backgroundTaskId: 'a6' }),
      { type: 'user', message: { content: '<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>' } },
      use('t5', 'TaskStop', { task_id: 'a3' }),
    ].map(l => JSON.stringify(l)).join('\n'))
    expect(backgroundJobs(f)).toEqual(['Watch the upload', 'Build the web app'])
  })
})
