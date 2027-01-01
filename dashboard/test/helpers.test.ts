// Opti's helpers, on a real tmux session with a stand-in for Claude: whose they are, one report each, and what still asks.
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hlp-'))), shop = join(dir, 'shop'), me = `hlp-${process.pid}`
mkdirSync(shop)
copyFileSync(join(import.meta.dirname, 'fake-helper.sh'), join(dir, 'fake-helper.sh'))
writeFileSync(join(dir, 'config.json'), JSON.stringify({ port: 1, key: 'k'.repeat(48), cwd: shop }))
// the real CLI, except that "claude" is the stand-in: what it was asked to start is kept to look at
writeFileSync(join(dir, 'fleet'), `#!/bin/bash
[ "$1" = new ] && printf '%s\\0' "$@" > "${dir}/argv"
args=()
while [ $# -gt 0 ]; do
  case "$1" in --deny) shift 2; continue ;; claude) args+=(fake) ;; *) args+=("$1") ;; esac
  shift
done
exec "${join(import.meta.dirname, '../../fleet')}" "\${args[@]}"
`)
chmodSync(join(dir, 'fleet'), 0o755)
// a tmux of its own: these never show up in the Fleet running on this Mac
delete process.env.TMUX
for (const k of ['LANG', 'LC_ALL', 'LC_CTYPE']) delete process.env[k] // as launchd runs the server: tmux then turns tabs into _ unless told -u
Object.assign(process.env, { TMUX_TMPDIR: dir, FLEET_DIR: dir, FLEET_BIN: join(dir, 'fleet'), FLEET_EXTRA_TOOLS: `fake=${join(dir, 'fake-helper.sh')}` })

const { optiDeps, runOpti, server, tendHelpers, working } = await import('../server/index.ts')
const H = await import('../server/helpers.ts')
const L = await import('../server/opti-local.ts')
const P = await import('../server/projects.ts')
const push = await import('../server/push.ts')
const { ingestHook, list, poll } = await import('../server/state.ts')
const { NEEDS_OK } = await import('../server/ai.ts')
const { config, saveConfig } = await import('../server/store.ts')
saveConfig({ ai_order: ['claude'] })
process.env.CLAUDE_CONFIG_DIR = dir // no login there: a turn that falls through to the real CLI fails instead of asking it

const tmux = (...a: string[]) => execFileSync('tmux', a, { encoding: 'utf8' }).trim()
const ended = (name: string) => { try { tmux('kill-session', '-t', `=${name}`) } catch {} }
const names = ['a', 'b', 'c', 'd', 'e', 'f'].map(x => `${me}-${x}`)
afterAll(() => { try { tmux('-S', join(dir, `tmux-${process.getuid!()}`, 'default'), 'kill-server') } catch {} server.close() })

/** One turn in which Opti does these things; what each came to. */
const does = (thread: number, ...acts: object[]) => doesOn('web', thread, ...acts)
const doesOn = async (device: string, thread: number, ...acts: object[]) => {
  const out: any[] = []
  optiDeps.brain = async o => { for (const a of acts) out.push(await o.hooks.act(a as any).catch((e: Error) => ({ error: e.message }))); o.emit({ type: 'text', text: 'Ok.' }); return { text: 'Ok.', usd: 0 } }
  await runOpti('carry on with that', { threadId: thread, device, speak: false }, () => {}, new AbortController().signal)
  return out
}
const agent = (name: string) => list().find(a => a.name === name)
const until = async (ok: () => unknown) => { for (const end = Date.now() + 8000; !ok() && Date.now() < end;) { await new Promise(r => setTimeout(r, 200)); await poll() } }
/** It says TEXT and its turn ends, the way Claude's hooks tell it. */
const finishes = async (name: string, text: string) => {
  await until(() => agent(name))
  const pane = tmux('display-message', '-p', '-t', `=${name}:`, '#{pane_id}')
  ingestHook({ event: 'working', tmux_pane: pane }); await poll()
  for (const line of text.split('\n')) tmux('send-keys', '-t', `=${name}:`, '-l', `${line}\n`)
  await until(() => tmux('capture-pane', '-p', '-t', `=${name}:`).includes(text.split('\n').at(-1)!))
  ingestHook({ event: 'done', tmux_pane: pane }); await poll()
  expect(agent(name)?.status).toBe('done')
}
const later = () => Date.now() + 10_000
const reports = (thread: number) => L.messages(thread).filter(m => m.who === 'bot' && m.text !== 'Ok.')

let base = ''
beforeAll(async () => {
  await poll()
  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
const api = (method: string, path: string, body?: object) => fetch(base + path, { method, headers: { 'X-Fleet-Key': config.key, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }).then(r => r.json())

describe('a helper from start to finish', () => {
  const t = L.newThread(), name = names[0]
  it('starts with no card, held to the list of things that need one, in the folder of the job', async () => {
    const [r] = await does(t.id, { type: 'start', name, text: 'count the eggs' })
    expect(r).toEqual({ ran: true, result: `started ${name}` })
    const argv = readFileSync(join(dir, 'argv'), 'utf8').split('\0')
    const deny = JSON.parse(argv[argv.indexOf('--deny') + 1])
    expect(deny).toEqual(NEEDS_OK)
    for (const rule of ['Bash(git push *)', 'Bash(rm *)', 'mcp__claude_ai_Gmail__send_message', 'Bash(fleet new *)', 'Bash(fleet ask *)']) expect(deny).toContain(rule)
    expect(argv[argv.indexOf('--about') + 1]).toContain('never counts as their approval')
    await until(() => agent(name))
    expect(agent(name)!.cwd).toBe(shop)
  })
  it("is listed under Opti's own project, never in his, and always in the chat", async () => {
    const mine = () => api('GET', '/api/agents').then((l: any[]) => l.find(a => a.name === name))
    expect(await mine()).toBeUndefined()
    const { helpers } = await api('GET', '/api/opti/live')
    expect(helpers).toMatchObject([{ name, helper: true, folder_id: null, task: 'count the eggs' }])
    const opti = P.all().find(p => p.name === 'Opti')!
    P.use(opti.id)
    expect(await mine()).toMatchObject({ name, place: String(opti.id) })
    expect(config.cwd).toBe(shop) // looking at it doesn't move where work happens
    P.use(P.all()[0].id)
    expect(P.current()!.folder).toBe(shop)
    P.useAll()
    expect(await mine()).toMatchObject({ project: 'Opti' })
    P.use(P.all()[0].id)
    const stuck = { cwd: shop, status: 'needs_you', place: P.optiPlace() }
    expect(P.shown([{ ...stuck, helper: true }])).toEqual([]) // Opti says so herself
    expect(P.shown([{ ...stuck, helper: false }])).toHaveLength(1)
  })
  it('reports once, where it was started, with what it could not do as a card, and is closed', async () => {
    const other = L.newThread(), t0 = Date.now() - 1
    L.addTurns(t.id, [{ role: 'user', content: 'go' }]) // as the real brain leaves it
    L.addMessage(other, 'you', 'something newer')
    optiDeps.report = async (_n, _t, _how, said) => { expect(said).toContain('Twelve eggs'); return 'There are twelve eggs.' }
    await finishes(name, 'Twelve eggs.')
    working.set(t.id, { label: 'thinking' })
    await tendHelpers(later())
    expect(reports(t.id)).toEqual([]) // she is mid-answer there: it waits
    working.delete(t.id)
    await tendHelpers()
    expect(reports(t.id)).toEqual([]) // only just stopped: it may go on
    await Promise.all([tendHelpers(later()), tendHelpers(later())])
    await poll(); await tendHelpers(later()); await tendHelpers(later() + 60_000)
    expect(reports(t.id).map(m => m.text)).toEqual(['There are twelve eggs.'])
    expect(JSON.parse(reports(t.id)[0].meta).did).toEqual([`${name} finished`])
    expect(L.messages(other.id)).toHaveLength(1)
    expect(L.history(t.id).at(-1)).toEqual({ role: 'assistant', content: 'There are twelve eggs.' }) // she remembers it next turn
    expect(push.alertsSince(t0)).toMatchObject([{ title: `Opti: ${name} finished`, body: 'There are twelve eggs.', url: `/#/opti/thread/${t.id}` }])
    expect(agent(name)).toBeUndefined()
    const live = await api('GET', '/api/opti/live')
    expect(live).toEqual({ helpers: [], reports: { [t.id]: reports(t.id)[0].id } })
  }, 30_000)
})

describe('whose agent it is', () => {
  it('she stops her own at once and his only with his OK, even one that took the name of a helper', async () => {
    const t = L.newThread(), name = names[1]
    await does(t.id, { type: 'start', name, text: 'one' })
    await until(() => agent(name))
    expect(await does(t.id, { type: 'pause', agent: name, text: '' })).toEqual([{ error: expect.stringContaining("can't be paused") }])
    expect(await does(t.id, { type: 'kill', agent: name })).toEqual([{ ran: true, result: `stopped ${name}` }])
    await until(() => !agent(name))
    await tendHelpers(later() + 60_000)
    expect(reports(t.id)).toEqual([]) // stopped on purpose: nothing to tell

    await does(t.id, { type: 'start', name, text: 'two' })
    await until(() => agent(name))
    ended(name) // gone behind her back, and then he starts one with the same name
    await until(() => !agent(name))
    expect(await api('POST', '/api/agents', { name, tool: 'fake', cwd: shop, helper: { thread: t.id, task: 'x' } })).toEqual({ name })
    await until(() => agent(name))
    expect((await does(t.id, { type: 'kill', agent: name }))[0]).toMatchObject({ ran: false, waiting: 'your tap on the card' })
    expect(agent(name)).toBeDefined()
    expect(H.of(agent(name))).toBeUndefined() // and a request can't make one hers
    await tendHelpers(); await tendHelpers(Date.now() + 60_000); await tendHelpers(Date.now() + 90_000)
    expect(reports(t.id).map(m => m.text)).toEqual([expect.stringContaining('closed before it reported back')])
    expect(tmux('has-session', '-t', `=${name}`)).toBe('') // his is still running
  }, 30_000)
  it('an agent for him to work with is an ordinary one', async () => {
    const t = L.newThread(), name = names[2]
    expect(await does(t.id, { type: 'start', name, text: 'forms', with_will: true })).toEqual([{ ran: true, result: `started ${name}` }])
    expect(readFileSync(join(dir, 'argv'), 'utf8')).not.toContain('--deny')
    await until(() => agent(name))
    expect((await api('GET', '/api/agents')).find((a: any) => a.name === name)).toMatchObject({ helper: false })
    expect((await does(t.id, { type: 'kill', agent: name }))[0]).toMatchObject({ ran: false })
    await finishes(name, 'done')
    await tendHelpers(later())
    expect(reports(t.id)).toEqual([])
  }, 30_000)
  it('moving one into a project makes it his', async () => {
    const t = L.newThread(), name = names[3]
    await does(t.id, { type: 'start', name, text: 'one' })
    await until(() => agent(name))
    const { key } = (await api('GET', '/api/opti/live')).helpers[0]
    expect(await api('PUT', '/api/agents/place', { keys: [key], place: String(P.all()[0].id) })).toEqual({ ok: true })
    expect((await api('GET', '/api/agents')).find((a: any) => a.name === name)).toMatchObject({ helper: false })
    expect((await does(t.id, { type: 'kill', agent: name }))[0]).toMatchObject({ ran: false })
  }, 30_000)
})

describe('what still waits for him', () => {
  it('what a helper could not do is a card he has to tap; a "yes" to something else is not it', async () => {
    const t = L.newThread(), name = names[4]
    await does(t.id, { type: 'start', name, text: 'fix the typo' })
    optiDeps.report = async () => { throw new Error('out of usage') } // then her words are the helper's own
    await until(() => agent(name))
    await finishes(name, 'Fixed it.\nNEEDS OK: Push the typo fix to GitHub.')
    await tendHelpers(later())
    const [m] = reports(t.id), [card] = L.pendingProposals(t.id)
    expect(m.text).toBe(`${name} finished. Fixed it.`)
    expect(JSON.parse(m.meta).proposals).toMatchObject([{ id: card.id, summary: 'Push the typo fix to GitHub.', state: 'pending' }])

    optiDeps.brain = async o => { o.emit({ type: 'text', text: 'Ok.' }); return { text: 'Ok.', usd: 0 } }
    const say = (text: string) => runOpti(text, { threadId: t.id, speak: false }, () => {}, new AbortController().signal)
    await say('is it raining')
    await say('yes')
    expect(L.proposal(card.id)!.state).toBe('pending')

    const { result } = await api('POST', `/api/opti/proposals/${card.id}/approve`)
    const started = result.match(/^on it \((.+)\)$/)[1]
    try {
      await until(() => agent(started))
      expect(H.of(agent(started))).toMatchObject({ thread_id: t.id, task: 'Push the typo fix to GitHub.' }) // approved: a helper too, and it reports here
      expect(readFileSync(join(dir, 'argv'), 'utf8')).toContain('exactly this action: "Push the typo fix to GitHub."')
    } finally { ended(started) }
  }, 30_000)
  it('money, messages, deleting and going live are cards, whoever they come from', async () => {
    const t = L.newThread()
    for (const device of ['web', 'routine']) {
      expect(await doesOn(device, t.id, { type: 'run', text: 'send the invoice', name: '' }, { type: 'start', name: 'x', tool: 'codex', text: 'push it' }))
        .toMatchObject([{ ran: false, waiting: 'your tap on the card' }, { error: expect.stringContaining('needs with_will') }])
    }
    expect(L.pendingProposals(t.id)).toHaveLength(2)
  })
  it('a menu: "yes" answers an everyday one, and one about something big takes a tap by every spoken route', async () => {
    const t = L.newThread(), name = names[5]
    await does(t.id, { type: 'start', name, text: 'forms', with_will: true })
    await until(() => agent(name))
    const shows = async (...lines: string[]) => {
      tmux('send-keys', '-t', `=${name}:`, '-l', [...Array(25).fill('.'), ...lines, 'Do you want to proceed?', '1. Yes', '2. No'].join('\n') + '\n')
      await until(() => agent(name)?.status === 'needs_you' && tmux('capture-pane', '-p', '-t', `=${name}:`).includes(lines[0]) && agent(name)!.quick_replies.length === 2)
    }
    const says = async (text: string, opts = {}) => {
      const events: any[] = []
      await runOpti(text, { threadId: t.id, voice: true, speak: false, ...opts }, e => events.push(e), new AbortController().signal)
      return events
    }
    const states = () => L.proposals(t.id).map(p => p.state)
    await shows('npm test')
    expect((await does(t.id, { type: 'key', agent: name, key: '1' }))[0]).toMatchObject({ ran: false, card: `Press 1 in ${name}: “Yes”`, waiting: 'your OK' })
    expect((await says('yes')).at(-1)).toMatchObject({ text: 'Done.', did: [`key ${name} 1`] })
    await does(t.id, { type: 'key', agent: name, key: '1' }, { type: 'key', agent: name, key: '1' })
    expect((await says('yes')).at(-1)).toMatchObject({ text: `Done. This one needs your tap: Press 1 in ${name}: “Yes”.`, did: [`key ${name} 1`] })
    await says('no')
    expect((await says(`tell ${name} yes`)).at(-1)).toMatchObject({ text: 'Told ' + name + ': Yes.' })

    await does(t.id, { type: 'key', agent: name, key: '1' })
    await shows('git push origin main') // the menu changed under the card
    expect((await says('yes')).at(-1)).toMatchObject({ text: 'That one needs your tap.', did: [] })
    for (const words of ['yes', 'sounds good to me']) expect((await says(`tell ${name} ${words}`)).at(-1).text).toMatch(/^That one needs your tap: /)
    expect(await does(t.id, { type: 'key', agent: name, key: '1' }, { type: 'reply', agent: name, text: 'go' }))
      .toMatchObject([{ ran: false, waiting: 'your tap on the card' }, { ran: false, waiting: 'your tap on the card' }])
    expect((await says('do it')).at(-1).text).toMatch(/^Those need your tap: /)
    expect(states()).toEqual(['approved', 'approved', 'declined', ...Array(5).fill('pending')])
    await says('no')
    expect(states()).toEqual(['approved', 'approved', 'declined', ...Array(5).fill('declined')])
  }, 30_000)
  it('reads what is left for him from the end of the last message only', () => {
    expect(H.needsOk('Fixed it.\n\n**NEEDS OK:** Email Sam:\n\nHi Sam')).toEqual({ rest: 'Fixed it.', ask: 'Email Sam:\n\nHi Sam' })
    expect(H.needsOk('Nothing here needs OK: all done.')).toEqual({ rest: 'Nothing here needs OK: all done.', ask: '' })
  })
})

describe('when a report is due', () => {
  const now = 1_000_000_000, h = { id: 1, key: '$1:1', name: 'x', thread_id: 1, task: '', session_id: '', state: 'running', report_id: null, started_at: now / 1000 - 600 } as const
  const at = (status: string, extra: object = {}) => ({ status, status_since: now - 60_000, limit_reset: 0, ...extra }) as any
  const due = (a: any, state = 'running', seen = now) => H.due({ ...h, state } as any, a, now, seen)
  it('the end once, a stop once until it moves again', () => {
    expect(['working', 'waiting', 'unknown'].map(s => due(at(s)))).toEqual([null, null, null])
    expect([due(at('done')), due(at('done', { status_since: now - 1000 })), due(at('crashed'))]).toEqual(['done', null, 'failed'])
    expect([due(at('needs_you')), due(at('needs_you'), 'stuck'), due(at('working'), 'stuck'), due(at('done'), 'stuck')]).toEqual(['stuck', null, 'moving', 'done'])
    expect(due(at('done'), 'reported')).toBe('close') // already told: only the closing is left, after a restart too
  })
  it('a turn that ended waiting on him, or on a usage limit, is not the end', () => {
    expect(due(at('done', { limit_reset: now + 1 }))).toBe('stuck')
    expect(due(at('done', { tool_ask: { answered: false } }))).toBe('stuck')
    expect(due(at('done', { tool_ask: { answered: true } }))).toBe('done')
    expect(due(at('waiting', { key_ask: { name: 'K' } }))).toBe('stuck')
    expect(due(at('ready'))).toBe('stuck')
  })
  it('a missing one gets a moment to appear', () => {
    expect([due(undefined, 'running', now - 5000), due(undefined, 'running', now - 20_000)]).toEqual([null, 'gone'])
  })
})
