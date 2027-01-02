// Messages to agents out loud, and Flow by voice. The agents are made up and tmux is a list of what would have been typed.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Event } from '../server/opti.ts'

process.env.FLEET_DIR = mkdtempSync(join(tmpdir(), 'fleet-opti-flow-'))
writeFileSync(join(process.env.FLEET_DIR, 'config.json'), JSON.stringify({ port: 1, key: 'k', owner: 'Will' }))
process.env.FLEET_BIN = join(process.env.FLEET_DIR, 'fleet')
const ranFile = join(process.env.FLEET_DIR, 'ran')
writeFileSync(process.env.FLEET_BIN, `#!/bin/sh\necho "$*" >> '${ranFile}'\n`, { mode: 0o755 })
process.env.PATH = mkdtempSync(join(tmpdir(), 'fleet-empty-path-'))

const fake = vi.hoisted(() => ({ agents: [] as any[], typed: [] as [string, string][], keys: [] as [string, string][], screens: {} as Record<string, string>, answered: [] as unknown[], fail: false }))
vi.mock('../server/tmux.ts', async orig => ({
  ...await orig<object>(), capture: async (n: string) => fake.screens[n] ?? '',
  sendText: async (n: string, t: string) => { if (fake.fail) throw new Error('tmux is gone'); fake.typed.push([n, t]) }, sendKey: async (n: string, k: string) => { fake.keys.push([n, k]) },
}))
vi.mock('../server/state.ts', async orig => ({ ...await orig<object>(), list: () => fake.agents, poll: async () => {}, lateAnswer: () => null, answerAsk: (id: string, b: unknown) => { fake.answered.push([id, b]); return '' } }))

const { runOpti, optiDeps, server } = await import('../server/index.ts')
const { config, db, saveConfig } = await import('../server/store.ts')
const L = await import('../server/opti-local.ts')
const F = await import('../server/opti-flow.ts')
saveConfig({ ai_order: ['claude'] })

const agent = (name: string, status = 'done', extra: object = {}) => ({
  name, tmux: `$${name}`, controllable: true, tool: 'claude', pid: 1, cwd: '/', task: '', age_s: 1, session_id: '', status, status_since: 1, quick_replies: [], last_line: '', message: '', exit: '', mode: '', working_line: '', ask: null, limit_reset: 0, subagents: [], ...extra,
})
const YES_NO = [{ key: '1', label: 'Yes' }, { key: '2', label: 'No' }]

let id = 0
type Done = Extract<Event, { type: 'done' }>
const turn = async (said: string, opts: object = {}) => {
  const events: Event[] = []
  await runOpti(said, { threadId: id, voice: true, device: 'phone', speak: false, ...opts }, e => events.push(e), new AbortController().signal)
  const done = events.at(-1) as Done
  return { events, done, text: done.text, cards: events.flatMap(e => e.type === 'card' ? [e.card] : []), asks: events.filter(e => e.type === 'ask').length }
}
const queued = () => (db.prepare('SELECT agent, text FROM queued ORDER BY id').all() as { agent: string; text: string }[]).map(q => [q.agent, q.text])
const macRan = () => readFileSync(ranFile, 'utf8').split('\n').filter(l => l.startsWith('mac ') && l !== 'mac music now') // that one is a first turn looking for music to pause
const replies = (a: string, text: string) => { optiDeps.brain = async o => { await o.hooks.act({ type: 'reply', agent: a, text } as any); return { text: '', usd: 0 } } }

beforeEach(() => {
  id = L.newThread().id
  Object.assign(fake, { agents: [agent('checkout'), agent('billing'), agent('docs', 'working')], typed: [], keys: [], screens: {}, answered: [], fail: false })
  writeFileSync(ranFile, '')
  db.exec('DELETE FROM queued; DELETE FROM opti_drafts')
  saveConfig({ mac_read: false })
  optiDeps.tidy = async (_a, raw) => `Tidy: ${raw.join(' | ')}`
  optiDeps.needs = async name => `${name} wants a decision.`
  optiDeps.brain = async () => { throw new Error('the brain was not wanted here') }
})

describe('the words, as whole utterances', () => {
  const each = (f: (s: string) => unknown, want: unknown, said: string[]) => { for (const s of said) expect(f(s), s).toBe(want) }
  it('send, exact and scratch', () => {
    each(F.draftWord, 'send', ['send', 'Send it.', 'send that', 'Go ahead', 'okay, send it', 'send it now', 'go ahead and send it', 'Send the message.'])
    each(F.draftWord, 'exact', ['send it as I said it', 'Send it exactly as I said it.', 'send my exact words', 'send it word for word', 'send what I said'])
    each(F.draftWord, 'scratch', ['scratch that', 'Start over.', 'cancel that', 'okay scratch that'])
    each(F.draftWord, null, ['send him the file by Friday', 'send it to staging first', 'go ahead and fix the tests', 'and then send', "don't send it", 'yes', 'yeah', 'ok', 'do it', 'send it as a PDF',
      'scratch that idea about tabs', 'start over with the schema', 'cancel that subscription flow', 'cancel', 'I said send it', ''])
  })
  it('the moves in Flow', () => {
    each(F.flowMove, 'next', ['next', 'Next one.', 'okay next', 'move on'])
    each(F.flowMove, 'skip', ['skip', 'skip it', 'Skip this one.'])
    each(F.flowMove, 'back', ['go back', 'previous', 'Back.', 'previous one'])
    each(F.flowMove, 'done', ['done', "I'm done", 'I’m done.', 'stop flow', 'exit flow'])
    each(F.flowMove, 'read', ['read it', 'Read it to me.'])
    each(F.flowMove, 'all', ['read all of it', 'read the whole thing', 'Read me the whole message.'])
    each(F.flowMove, 'left', ["what's left", 'What’s left?', 'how many are left'])
    each(F.flowMove, null, ['next add a test', 'skip the migration', 'go back to the old layout', 'done means the tests pass', 'stop', 'read it from the config file', 'previous version was better', "what's left is the footer"])
  })
  it('an option of a menu', () => {
    const menu = [{ key: '1', label: 'Yes' }, { key: '2', label: "Yes, and don't ask again" }, { key: '3', label: 'No, keep Postgres' }]
    const key = (s: string) => F.pick(s, menu)?.key
    expect(['pick the second one', 'option 3', 'the first one', 'two', 'yes', 'no', 'No, keep Postgres.', '3'].map(key)).toEqual(['2', '3', '1', '2', '1', '3', '3', '3'])
    for (const s of ['the second one looks wrong', 'yes but rename it', 'option 7', 'next', 'keep Postgres for now']) expect(key(s), s).toBeUndefined()
    expect(F.pick('yes', [])).toBeUndefined()
  })
})

describe('a message to an agent, out loud', () => {
  it('is a draft, tidied and whole on a card; nothing is sent, however many pauses follow', async () => {
    const long = `use the staging key ${'and keep the old one too '.repeat(40)}`.trim()
    const a = await turn(`tell checkout ${long}`)
    expect(a.cards).toEqual([{ kind: 'status', id: expect.stringMatching(/^draft-/), title: 'Draft for checkout', step: 'not sent', text: `Tidy: ${long}` }])
    expect(a.text).toBe('Draft for checkout is on screen. Say send.')
    const b = await turn('oh and the footer is weird, no idea why')
    expect(b.cards[0]).toMatchObject({ id: a.cards[0].id, text: `Tidy: ${long} | oh and the footer is weird, no idea why` })
    await turn('send him the file by Friday')
    expect(F.pending(id)[0].raw).toEqual([long, 'oh and the footer is weird, no idea why', 'send him the file by Friday'])
    expect([fake.typed, queued()]).toEqual([[], []])
  })
  it('"send" sends the tidied text once, as the phone would', async () => {
    await turn('tell checkout um run the tests')
    const r = await turn('send')
    expect(fake.typed).toEqual([['checkout', '[from my phone] Tidy: um run the tests']])
    expect(r.text).toBe('Sent to checkout.')
    expect(r.cards).toMatchObject([{ title: 'Draft for checkout', gone: true }])
    optiDeps.brain = async o => { o.emit({ type: 'text', text: 'Send what?' }); return { text: '', usd: 0 } }
    expect((await turn('send')).text).toBe('Send what?')
    expect(fake.typed).toHaveLength(1)
  })
  it('"send it as I said it" sends every word, in order', async () => {
    await turn('tell checkout um so run the the tests', { device: 'mac' })
    await turn('no wait just the unit ones', { device: 'mac' })
    await turn('send it as I said it', { device: 'mac' })
    expect(fake.typed).toEqual([['checkout', 'um so run the the tests no wait just the unit ones']])
  })
  it('goes in the queue for a busy agent, and for one with something queued', async () => {
    await turn('tell docs fix the typo', { device: 'mac' })
    expect((await turn('send it', { device: 'mac' })).text).toBe("Queued for docs, it's busy.")
    await turn('tell docs and the title', { device: 'mac' })
    await turn('go ahead', { device: 'mac' })
    expect(queued()).toEqual([['docs', 'Tidy: fix the typo'], ['docs', 'Tidy: and the title']])
    expect(fake.typed).toEqual([])
  })
  it('"scratch that" drops it; "yes" does not send it', async () => {
    await turn('tell checkout drop the table')
    for (const w of ['yes', 'ok', 'sure']) expect((await turn(w)).text, w).toBe('Say send when you want it sent, or scratch that.')
    expect(F.pending(id)[0].raw).toEqual(['drop the table'])
    expect((await turn('scratch that')).text).toBe('Scratched.')
    expect([F.pending(id), fake.typed]).toEqual([[], []])
  })
  it('her own reply action makes the same draft, with his words as heard beside hers', async () => {
    replies('checkout', 'Use the staging key.')
    const r = await turn('hey can you get checkout to like use the staging key')
    expect(r.text).toBe('Draft for checkout is on screen. Say send.')
    expect(F.pending(id)).toMatchObject([{ agent: 'checkout', raw: ['hey can you get checkout to like use the staging key'], text: 'Use the staging key.' }])
    expect([fake.typed, r.asks]).toEqual([[], 0])
    await turn('send')
    expect(fake.typed).toEqual([['checkout', '[from my phone] Use the staging key.']])
  })
  it('two agents in one breath are two drafts, each with its own send', async () => {
    optiDeps.brain = async o => { for (const a of ['checkout', 'billing']) await o.hooks.act({ type: 'reply', agent: a, text: `Hi ${a}.` } as any); return { text: '', usd: 0 } }
    expect((await turn('let checkout and billing know')).text).toBe('Drafts for checkout and billing are on screen. First, checkout. Say send.')
    expect((await turn('send')).text).toMatch(/^Sent to checkout\.\s+Draft for billing is on screen\. Say send\.$/)
    await turn('send')
    expect(fake.typed.map(t => t[0])).toEqual(['checkout', 'billing'])
  })
  it('typed, it still goes at once', async () => {
    const r = await turn('tell checkout use the staging key', { voice: false })
    expect([fake.typed, r.text, F.pending(id)]).toEqual([[['checkout', 'use the staging key']], 'Sent to checkout.', []])
    replies('checkout', 'And the docs.')
    await turn('let checkout know about the docs', { voice: false })
    expect(fake.typed).toHaveLength(2)
  })
  it('is read out when the setting is on', async () => {
    saveConfig({ mac_read: true })
    expect((await turn('tell checkout hi')).text).toBe('Draft for checkout is on screen.\nTidy: hi\nSay send.')
  })
  it('words cut off while she tidied are kept, and a send word then shows them first', async () => {
    const ac = new AbortController()
    optiDeps.tidy = async () => { ac.abort(); throw new Error('aborted') }
    await runOpti('tell checkout the first half', { threadId: id, voice: true, device: 'mac' }, () => {}, ac.signal)
    expect(F.pending(id)).toMatchObject([{ raw: ['the first half'], text: '' }])
    optiDeps.tidy = async (_a, raw) => raw.join(' ')
    expect((await turn('send')).text).toBe('Draft for checkout is on screen. Say send.')
    expect(fake.typed).toEqual([])
  })
  it('when nobody can tidy, the draft is his exact words; when the send fails, the draft is kept', async () => {
    optiDeps.tidy = async () => { throw new Error('out of usage') }
    await turn('tell checkout um hi')
    fake.fail = true
    expect((await turn('send')).text).toBe('tmux is gone.')
    fake.fail = false
    await turn('send')
    expect(fake.typed).toEqual([['checkout', '[from my phone] um hi']])
  })
  it('stays when the conversation ends, is offered again next time, and is not added to by other talk', async () => {
    await turn('tell checkout hi')
    const bye = await turn("that's all")
    expect(bye.done).toMatchObject({ end: true, text: expect.stringMatching(/The draft for checkout is still waiting\.$/) })
    expect(fake.typed).toEqual([])
    id = L.newThread().id // tomorrow, in another conversation
    optiDeps.brain = async o => { o.emit({ type: 'text', text: 'Sunny.' }); return { text: 'Sunny.', usd: 0 } }
    const r = await turn("what's the weather")
    expect(r.text).toBe("Sunny.\nThere's still a draft for checkout. Say send, or scratch that.")
    expect(r.cards).toMatchObject([{ title: 'Draft for checkout', text: 'Tidy: hi' }])
    expect((await turn('and tomorrow')).text).toBe('Sunny.') // once
    expect(F.pending(id)[0].raw).toEqual(['hi'])
    await turn('send')
    expect(fake.typed).toHaveLength(1)
  })
  it("Opti.app's next conversation offers what its last one left, said goodbye or not", async () => {
    id = L.voiceThread().id
    await turn('tell checkout hi')
    db.exec(`UPDATE opti_drafts SET at = at - 3600000; UPDATE jarvis_threads SET updated_at = updated_at - 3600 WHERE id = ${id}`)
    const was = id
    id = L.voiceThread().id
    expect(id).not.toBe(was)
    optiDeps.brain = async o => { o.emit({ type: 'text', text: 'Sunny.' }); return { text: 'Sunny.', usd: 0 } }
    expect((await turn("what's the weather")).text).toBe("Sunny.\nThere's still a draft for checkout. Say send, or scratch that.")
    await turn('send')
    expect(fake.typed).toEqual([['checkout', expect.stringContaining('Tidy: hi')]])
  })
  it('one from long ago is shown again before a send word counts', async () => {
    await turn('tell checkout hi')
    db.exec('UPDATE opti_drafts SET at = at - 3600000')
    expect((await turn('send')).text).toMatch(/^There's still a draft for checkout\./)
    expect(fake.typed).toEqual([])
  })
  it('heard without "Hey Opti", neither "send" nor more words count until she judges them his', async () => {
    await turn('tell checkout hi')
    let hers = false, context = ''
    optiDeps.brain = async o => { expect(o.followup).toBe(true); context = o.context; if (hers) o.addressed!(); return { text: '', usd: 0 } }
    for (const w of ['send it', 'are you coming to lunch', 'scratch that']) expect((await turn(w, { followup: true })).done.ignored, w).toBe(true)
    expect(context).toContain('dictating a message to the agent checkout')
    expect([F.pending(id)[0].raw, fake.typed]).toEqual([['hi'], []])
    hers = true
    await turn('and the docs', { followup: true })
    await turn('send it', { followup: true })
    expect(fake.typed).toEqual([['checkout', '[from my phone] Tidy: hi | and the docs']])
  })
  it('a menu is never typed into: it waits, and a question form gets it as the answer', async () => {
    fake.agents = [agent('checkout', 'needs_you', { quick_replies: YES_NO, message: 'Run npm test?' })]
    fake.screens.checkout = 'Run npm test?\n1. Yes\n2. No'
    await turn('tell checkout use the other folder', { device: 'mac' })
    expect((await turn('send', { device: 'mac' })).text).toBe("Queued for checkout. It's showing a menu, so answer that first: 1, Yes; 2, No.")
    expect([fake.typed, queued().length]).toEqual([[], 1])
    fake.agents = [agent('ui', 'needs_you', { ask: { id: 'q', kind: 'question', plan: '', questions: [{ question: 'Which colour?', options: [] }] } })]
    fake.screens.ui = 'Which colour?'
    await turn('tell ui the dark blue', { device: 'mac' })
    await turn('send', { device: 'mac' })
    expect(fake.answered).toEqual([['q', { answers: { 'Which colour?': 'Tidy: the dark blue' } }]])
  })
  it('an answer to something big takes a tap, and the draft is kept until then', async () => {
    fake.agents = [agent('checkout', 'needs_you', { message: 'Should I push to production?' })]
    fake.screens.checkout = 'Should I push to production?'
    await turn('tell checkout fine by me')
    const r = await turn('send')
    expect(r.text).toBe('checkout is asking about something big, so that one needs your tap.')
    expect([r.asks, fake.typed, F.pending(id).length]).toEqual([1, [], 1])
  })
})

describe('Flow by voice', () => {
  beforeEach(() => { fake.agents = [agent('a'), agent('b', 'needs_you', { message: 'Which one?' }), agent('busy', 'working'), agent('c'), agent('gone', 'done', { pid: null }), agent('crash', 'crashed')] })
  const at = () => F.flow(id)?.current

  it('goes in the order of the app: questions and crashes, then the finished ones', () => {
    expect(F.waiting(fake.agents).map(a => a.name)).toEqual(['b', 'crash', 'a', 'c'])
  })
  it('opens in a voice turn only; the phone stays on Opti with the agent on a card', async () => {
    const r = await turn('open flow')
    expect(r.text).toBe('4 waiting. b needs you: Which one.')
    expect(r.cards).toMatchObject([{ id: 'flow', title: 'b', step: 'needs you', text: 'Which one?' }])
    expect([r.done.screen, macRan()]).toEqual([undefined, []])
    id = L.newThread().id
    expect((await turn('open flow', { voice: false })).done.screen).toBe('flow')
    expect(F.flow(id)).toBeUndefined()
  })
  it('the Mac shows the agent itself', async () => {
    await turn('start flow', { device: 'mac' })
    await turn('next', { device: 'mac' })
    expect(macRan()).toEqual(['mac show agent/b', 'mac show agent/crash'])
  })
  it('her screen action starts it too, after her own words', async () => {
    optiDeps.brain = async o => { expect(await o.hooks.act({ type: 'screen', screen: 'flow' } as any)).toMatchObject({ ran: true }); o.emit({ type: 'text', text: 'Music is on.' }); return { text: '', usd: 0 } }
    expect((await turn('put some music on and then walk me through my agents')).text).toBe('Music is on.\n4 waiting. b needs you: Which one.')
    expect(at()).toBe('b')
  })
  it('next, skip, go back, and around again', async () => {
    await turn('open flow')
    const went: (string | undefined)[] = []
    for (const w of ['next', 'skip', 'go back', 'next', 'next', 'next', 'go back']) { await turn(w); went.push(at()) }
    expect(went).toEqual(['crash', 'a', 'crash', 'a', 'c', 'b', 'c'])
    expect(macRan()).toEqual([]) // no song changed
    expect((await turn("what's left")).text).toBe('3 waiting: b, a, c.')
    fake.agents.find(a => a.name === 'crash')!.status_since = 2 // it moved and stopped again: the skip is over
    expect((await turn("what's left")).text).toBe('4 waiting: b, crash, a, c.')
  })
  it('what he says is a draft to the one on screen, and sending it brings up the next', async () => {
    await turn('open flow')
    const d = await turn('the second of those, I think, but ask me before you touch the schema')
    expect(d.cards).toMatchObject([{ title: 'Draft for b', text: 'Tidy: the second of those, I think, but ask me before you touch the schema' }])
    expect([fake.typed, at()]).toEqual([[], 'b'])
    fake.screens.b = 'Which one?'
    const r = await turn('send')
    expect(fake.typed).toEqual([['b', 'Tidy: the second of those, I think, but ask me before you touch the schema']])
    expect(r.text).toBe('Sent to b. crash crashed.')
    expect(at()).toBe('crash')
  })
  it('leaving an agent keeps its draft for when he comes back', async () => {
    await turn('open flow')
    await turn('one thought')
    await turn('next')
    expect((await turn('send')).text).toBe('Nothing to send to crash yet.')
    const r = await turn('go back')
    expect(r.text).toMatch(/Your draft for it is still here\. Say send\.$/)
    expect(r.cards).toMatchObject([{ id: 'flow' }, { title: 'Draft for b', text: 'Tidy: one thought' }])
    expect(fake.typed).toEqual([])
  })
  it('a command that names the music is the Mac\'s, and the draft stays as it was; "pause" alone is for the agent', async () => {
    await turn('open flow')
    await turn('use the staging key')
    for (const s of ['pause the music', 'turn it down', 'volume 30', "what's playing", 'next song']) expect((await turn(s)).cards, s).toEqual([])
    expect(macRan()).toEqual(['mac music pause', 'mac music volume down', 'mac music volume 30', 'mac music next']) // what's playing is filtered out above
    expect(F.pending(id)[0].raw).toEqual(['use the staging key'])
    expect(at()).toBe('b')
    for (const s of ['pause', 'pause the music when the modal opens']) await turn(s)
    expect(F.pending(id)[0].raw).toEqual(['use the staging key', 'pause', 'pause the music when the modal opens'])
    await turn('skip')
    expect(at()).toBe('crash')
    expect(macRan()).toHaveLength(4)
  })
  it('the same for a draft outside Flow, and heard without "Hey Opti" she decides', async () => {
    await turn('tell checkout run the tests')
    await turn('pause the music')
    optiDeps.brain = async () => ({ text: '', usd: 0 })
    expect((await turn('turn it down', { followup: true })).done.ignored).toBe(true)
    expect([macRan(), F.pending(id)[0].raw]).toEqual([['mac music pause'], ['run the tests']])
  })
  it('"done" closes Flow, not the conversation; then "next" is the music again', async () => {
    await turn('open flow')
    const r = await turn("I'm done")
    expect(r.done).toMatchObject({ end: false, text: 'Flow is done.' })
    expect(at()).toBeUndefined()
    await turn('next')
    expect(macRan()).toEqual(['mac music next'])
  })
  it('the last one answered closes it, and nobody waiting never opens it', async () => {
    fake.agents = [agent('a')]
    await turn('open flow')
    expect((await turn('next')).text).toBe('a is the only one left.')
    await turn('looks good')
    expect((await turn('send')).text).toBe("Sent to a. That's everyone. Flow is done.")
    expect(at()).toBeUndefined()
    fake.agents = [agent('busy', 'working')]
    expect((await turn('open flow')).text).toBe('Nobody is waiting on you.')
    expect(at()).toBeUndefined()
  })
  it('a menu: an everyday answer by voice, a big one by tap', async () => {
    fake.agents = [agent('a', 'needs_you', { quick_replies: YES_NO }), agent('b', 'needs_you', { quick_replies: YES_NO })]
    fake.screens = { a: 'Run npm test?\n1. Yes\n2. No', b: 'Run git push origin main?\n1. Yes\n2. No' }
    await turn('open flow')
    const r = await turn('pick the first one')
    expect([fake.keys, r.text, at()]).toEqual([[['a', '1']], expect.stringMatching(/^Told a: Yes\. b needs you/), 'b'])
    expect((await turn('yes')).text).toBe('That one needs your tap: Press 1 in b: “Yes”.')
    expect([fake.keys.length, at()]).toEqual([1, 'b'])
  })
  it('reads a summary, or all of it, whatever the setting', async () => {
    fake.screens.b = 'Long story.\nWhich one?'
    await turn('open flow')
    expect((await turn('read it')).text).toBe('b wants a decision.')
    expect((await turn('read all of it')).text).toBe('Long story.\nWhich one?')
    saveConfig({ mac_read: true })
    expect((await turn('go to the previous one')).text).toBe('This is the first one.')
    expect((await turn('next')).text).toBe('crash.\ncrash wants a decision.'.replace('\n', ' '))
  })
  it('moves by a swipe', async () => {
    await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok))
    const post = (body: object, key = config.key) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/opti/flow`, { method: 'POST', headers: { 'X-Fleet-Key': key }, body: JSON.stringify(body) })
    try {
      expect((await post({ thread_id: id, move: 'next' })).status).toBe(409)
      await turn('open flow', { device: 'mac' })
      expect(await (await post({ thread_id: id, move: 'next' })).json()).toMatchObject({ agent: 'crash', left: 4, card: { title: 'crash' } })
      expect(await (await post({ thread_id: id, move: 'back' })).json()).toMatchObject({ agent: 'b' })
      expect(macRan().slice(-2)).toEqual(['mac show agent/crash', 'mac show agent/b'])
      expect([(await post({ thread_id: id, move: 'send' })).status, (await post({ thread_id: id, move: 'next' }, 'x')).status]).toEqual([400, 401])
    } finally { server.close() }
  })
})
