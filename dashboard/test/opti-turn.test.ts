import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Event } from '../server/opti.ts'

// a throwaway Fleet home; `fleet` only notes what it was asked and nothing else is on PATH, so a turn can't reach the Mac, tmux or `claude -p`
process.env.FLEET_DIR = mkdtempSync(join(tmpdir(), 'fleet-opti-turn-'))
writeFileSync(join(process.env.FLEET_DIR, 'config.json'), JSON.stringify({ port: 1, key: 'k', owner: 'Will' }))
process.env.FLEET_BIN = join(process.env.FLEET_DIR, 'fleet')
const ranFile = join(process.env.FLEET_DIR, 'ran')
writeFileSync(process.env.FLEET_BIN, `#!/bin/sh\necho "$*" >> '${ranFile}'\n`, { mode: 0o755 })
process.env.PATH = mkdtempSync(join(tmpdir(), 'fleet-empty-path-'))
const { runOpti, runCollected, runRoutine, optiDeps, server, working } = await import('../server/index.ts')
const { db, saveConfig } = await import('../server/store.ts')
const L = await import('../server/opti-local.ts')
const R = await import('../server/routines.ts')

const synth = vi.fn(async () => '/nowhere/sentence.m4a')
optiDeps.synth = synth
saveConfig({ ai_order: ['claude'] }) // and with PATH empty the offline fallback can't reach a real CLI

const turn = async (said: string, threadId = L.newThread().id) => {
  const events: Event[] = []
  await runOpti(said, { threadId }, e => events.push(e), new AbortController().signal)
  return { events, threadId }
}

beforeEach(() => synth.mockClear())

describe('runOpti', () => {
  it('an instant turn streams start, text, audio, done', async () => {
    const { events } = await turn('undo')
    expect(events.map(e => e.type)).toEqual(['start', 'text', 'audio', 'done'])
    expect(events[2]).toMatchObject({ type: 'audio', text: 'Nothing of mine to undo.', url: expect.stringMatching(/^\/api\/opti\/audio\/[a-f0-9]{16}\.m4a$/) })
    expect(synth).toHaveBeenCalledOnce()
  })

  it('an instant turn lands in the API history, so the next turn can see it', async () => {
    const { threadId } = await turn('undo')
    expect(L.history(threadId)).toEqual([{ role: 'user', content: 'undo' }, { role: 'assistant', content: 'Nothing of mine to undo.' }])
  })

  it('tells the brain where the turn came from', async () => {
    let context = ''
    optiDeps.brain = async o => { context = o.context; return { text: '', usd: 0 } }
    const ctx = async (device: string) => { await runOpti('how is it going?', { threadId: L.newThread().id, device }, () => {}, new AbortController().signal); return context }
    expect(await ctx('phone')).toMatch(/\nWill is on their phone, away from the Mac: keep it short, nothing about their Mac's screen or windows\.$/)
    expect(await ctx('routine')).toMatch(/\nNobody is listening: this is a scheduled routine .* Cards are not kept, so put everything in words\.$/)
    expect(await ctx('web')).toMatch(/\nTime: [^\n]+$/)
  })

  it('never falls back to the offline brain once a tool acted, and the cut save keeps the card and Undo', async () => {
    optiDeps.brain = async o => {
      await o.hooks.act({ type: 'idea', text: 'buy milk', list: '' } as any)
      await o.hooks.act({ type: 'run', text: 'fix the pagination' } as any) // waits for an OK: a card
      throw new Error('overloaded')
    }
    const { events, threadId } = await turn('add milk and start a fixer')
    expect(events.map(e => e.type)).toEqual(['start', 'ask', 'error'])
    const saved = L.messages(threadId).at(-1)!
    expect(saved.who).toBe('bot')
    const meta = JSON.parse(saved.meta)
    expect(meta).toMatchObject({ brain: 'claude', cut: true, undo: expect.any(Number), proposals: [{ summary: expect.stringContaining('fix the pagination'), state: 'pending' }] })
    expect(meta.proposals[0].id).toBe(L.pendingProposals(threadId)[0].id)
  })

  it('a routine asks before starting an agent for Will to work with', async () => { // a helper it may start: test/helpers.test.ts
    let r: unknown
    optiDeps.brain = async o => { r = await o.hooks.act({ type: 'start', text: 'look again', with_will: true } as any); return { text: '', usd: 0 } }
    await runOpti('report', { threadId: L.newThread().id, device: 'routine' }, () => {}, new AbortController().signal)
    expect(r).toMatchObject({ ran: false, waiting: 'your OK' })
  })

  it('runCollected makes no speech and still answers', async () => {
    optiDeps.brain = async o => { o.emit({ type: 'text', text: 'All quiet. Nothing needs you.' }); return { text: 'All quiet. Nothing needs you.', usd: 0 } }
    const r = await runCollected('how is the importer doing?', { threadId: L.newThread().id })
    expect(r).toMatchObject({ say: 'All quiet. Nothing needs you.', mode: 'claude', end: false })
    expect(synth).not.toHaveBeenCalled()
  })
})

describe("opening one of Fleet's screens", () => {
  const on = async (device: string | undefined, said: string, extra = {}) => {
    writeFileSync(ranFile, '')
    const events: Event[] = []
    await runOpti(said, { threadId: L.newThread().id, device, ...extra }, e => events.push(e), new AbortController().signal)
    return { done: events.at(-1) as Extract<Event, { type: 'done' }>, ran: readFileSync(ranFile, 'utf8').split('\n').filter(l => l.startsWith('mac ')).join(), asked: events.some(e => e.type === 'ask') } // mac only: the agent poll runs it too
  }
  it('the Mac opens it; a phone or a browser is told where to go', async () => {
    const mac = await on('mac', 'open flow')
    expect(mac).toMatchObject({ ran: 'mac show flow', done: { text: 'Opening Flow.', did: ['opened flow'], brain: 'instant' } })
    expect(mac.done).not.toHaveProperty('screen')
    for (const device of ['phone', 'web']) expect(await on(device, 'open flow'), device).toMatchObject({ ran: '', done: { text: 'Opening Flow.', screen: 'flow' } })
  })
  it('with no screen to show it on, it says so', async () => {
    const { done, ran } = await on(undefined, 'open flow')
    expect([done.text, ran, done.screen]).toEqual(["There's no screen here to show it on", '', undefined])
  })
  it('her own action runs at once, and an unknown agent comes back as words', async () => {
    let refused = ''
    optiDeps.brain = async o => {
      await o.hooks.act({ type: 'screen', screen: 'agent', agent: 'paywall' } as any).catch(e => { refused = e.message })
      expect(await o.hooks.act({ type: 'screen', screen: 'team' } as any)).toEqual({ ran: true, result: 'opened team' })
      return { text: '', usd: 0 }
    }
    expect(await on('phone', 'put the team up')).toMatchObject({ asked: false, done: { screen: 'team' } })
    expect(refused).toBe("I don't see an agent called paywall")
    expect((await on('mac', 'put the team up')).ran).toBe('mac show team')
  })
  it('a follow-up is hers to judge first', async () => {
    optiDeps.brain = async () => ({ text: '', usd: 0 })
    expect(await on('mac', 'open flow', { voice: true, followup: true })).toMatchObject({ ran: '', done: { ignored: true } })
  })
})

describe('a voice turn', () => {
  let url = ''
  beforeAll(async () => {
    await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok))
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/opti/turn`
  })
  afterAll(() => { server.close() })
  const post = (body: object) => fetch(url, { method: 'POST', headers: { 'X-Fleet-Key': 'k' }, body: JSON.stringify(body) })
  const sent = async (r: Response) => (await r.text()).split('\n\n').filter(Boolean).map(l => JSON.parse(l.slice(6)) as Event)

  it('tells the brain, and only for a voice turn', async () => {
    const voices: unknown[] = []
    optiDeps.brain = async o => { voices.push(o.voice); o.emit({ type: 'text', text: 'Ok.' }); return { text: 'Ok.', usd: 0 } }
    await sent(await post({ text: 'how is it going?', thread_id: L.newThread().id, voice: true }))
    await sent(await post({ text: 'how is it going?', thread_id: L.newThread().id }))
    expect(voices).toEqual([true, false])
  })

  it('tells the brain he cut in, for that voice turn only', async () => {
    const told: boolean[] = [], thread_id = L.newThread().id
    optiDeps.brain = async o => { told.push(o.context.includes('Will cut in before hearing all of your last reply')); return { text: '', usd: 0 } }
    await sent(await post({ text: 'and the weather', thread_id, voice: true, interrupts: true }))
    await sent(await post({ text: 'how is it going?', thread_id, voice: true }))
    await sent(await post({ text: 'how is it going?', thread_id, interrupts: true }))
    expect(told).toEqual([true, false, false])
  })

  it("keeps Opti.app's conversations and the typed ones apart", async () => {
    const contexts: string[] = []
    optiDeps.brain = async o => { contexts.push(o.context); return { text: '', usd: 0 } }
    const where = async (body: object) => ((await sent(await post(body)))[0] as Extract<Event, { type: 'start' }>).thread_id
    const typed = await where({ text: 'how is it going?' })
    const spoken = await where({ text: 'how is it going?', thread_id: 'voice', device: 'mac', voice: true })
    expect(spoken).not.toBe(typed)
    expect(await where({ text: 'and now?', thread_id: 'voice', device: 'mac', voice: true })).toBe(spoken)
    expect(await where({ text: 'and now?' })).toBe(typed)
    expect(contexts.map(c => c.includes('separate from the ones Will types'))).toEqual([false, true, true, false])
  })

  it('speaks the line before a tool while the tool still runs', async () => {
    const events: Event[] = []
    let during: string[] = []
    optiDeps.brain = async o => {
      o.emit({ type: 'text', text: 'On it.' }); o.emit({ type: 'text', text: '\n' }) // as the real brain marks a tool's start
      await new Promise(r => setTimeout(r, 20))
      during = events.flatMap(e => e.type === 'audio' ? [e.text] : [])
      return { text: '', usd: 0 }
    }
    await runOpti('look it up', { threadId: L.newThread().id, voice: true }, e => events.push(e), new AbortController().signal)
    expect(during).toEqual(['On it.'])
    expect(events.at(-1)).toMatchObject({ type: 'done', text: 'On it.' }) // the mark is not part of the reply
  })

  it('takes a long ramble whole, and says so when it is too long', async () => {
    const heard: string[] = []
    optiDeps.brain = async o => { heard.push(o.said); return { text: '', usd: 0 } }
    const thread_id = L.newThread().id, ramble = 'a'.repeat(12_000)
    await sent(await post({ text: ramble, thread_id, voice: true }))
    const events = await sent(await post({ text: ramble + 'a', thread_id, voice: true }))
    expect(heard).toEqual([ramble])
    const line = 'That was too long for me, say it in two parts.'
    expect(events.map(e => e.type)).toEqual(['start', 'text', 'audio', 'done'])
    expect(events[2]).toMatchObject({ text: line })
    expect(L.messages(thread_id).slice(-2).map(m => m.text)).toEqual([ramble + 'a', line]) // what he said is kept
  })

  it('takes a big typed message whole, and says so when it is too long', async () => {
    const heard: string[] = []
    optiDeps.brain = async o => { heard.push(o.said); return { text: '', usd: 0 } }
    const thread_id = L.newThread().id, pasted = 'a'.repeat(100_000)
    await sent(await post({ text: pasted, thread_id }))
    const r = await post({ text: pasted + 'a', thread_id })
    expect(r.status).toBe(200)
    expect((await sent(r)).at(-1)).toMatchObject({ type: 'done', text: 'That was too long for me, send it in two parts.' })
    expect(heard).toEqual([pasted])
  })

  it('talking over her again and again: each turn sees everything said before it', async () => {
    const t = L.newThread(), saw: Record<string, unknown[]> = {}
    // saves a moment after it is cut, as the real brain does
    optiDeps.brain = async o => {
      saw[o.said] = L.history(t.id).filter(m => m.role === 'user').map(m => m.content)
      if (o.said !== 'three') {
        if (!o.signal.aborted) await new Promise(r => o.signal.addEventListener('abort', r))
        await new Promise(r => setTimeout(r, 50))
      }
      L.addTurns(t.id, [{ role: 'user', content: o.said }])
      if (o.signal.aborted) throw new Error('aborted')
      return { text: '', usd: 0 }
    }
    const one = post({ text: 'one', thread_id: t.id, voice: true })
    await vi.waitFor(() => expect(saw.one).toBeDefined())
    const two = post({ text: 'two', thread_id: t.id, voice: true })
    await new Promise(r => setTimeout(r, 20)) // "two" is still waiting for "one" to be saved
    const three = post({ text: 'three', thread_id: t.id, voice: true })
    await Promise.all([one, two, three].map(async r => sent(await r)))
    expect(saw).toEqual({ one: [], two: ['one'], three: ['one', 'two'] })
    expect(L.messages(t.id).filter(m => m.who === 'you').map(m => m.text)).toEqual(['one', 'two', 'three'])
  })
})

describe('a follow-up: heard after her reply, without "Hey Opti"', () => {
  const ignored = { type: 'done', text: '', usd: 0, end: false, did: [], brain: 'claude', ignored: true }
  const overhear = async (said: string, thread: ReturnType<typeof L.newThread>, opts = {}) => {
    const events: Event[] = []
    await runOpti(said, { threadId: thread.id, device: 'mac', voice: true, followup: true, ...opts }, e => events.push(e), new AbortController().signal)
    return events
  }
  const asked = () => { const t = L.newThread(); L.addMessage(t, 'you', "what's the weather"); L.addMessage(t, 'bot', '68 degrees.'); return t }

  it('is answered like any turn when it is for her', async () => {
    const t = asked()
    optiDeps.brain = async o => { expect(o.followup).toBe(true); o.addressed!(); o.emit({ type: 'text', text: 'Sunday is 71.' }); return { text: 'Sunday is 71.', usd: 0 } }
    const events = await overhear('ok and what about Sunday', t)
    expect(events.map(e => e.type)).toEqual(['start', 'text', 'audio', 'done'])
    expect(events.at(-1)).not.toHaveProperty('ignored')
    expect(L.messages(t.id).slice(2).map(m => m.text)).toEqual(['ok and what about Sunday', 'Sunday is 71.'])
  })

  it('is silent, does nothing and leaves no trace when it is not, whatever the brain tries', async () => {
    const t = asked(), before = L.messages(t.id)
    const tried: unknown[] = []
    optiDeps.brain = async o => {
      o.emit({ type: 'text', text: 'Have fun out there, both of you. ' }); o.emit({ type: 'working', tool: 'work', label: 'looking' })
      for (const f of [() => o.hooks.act({ type: 'idea', text: 'go outside', list: '' } as any), () => o.hooks.fleet(['mac', 'music', 'now']), () => o.hooks.work('x')]) tried.push(await f().catch(e => e.message))
      return { text: '', usd: 0 }
    }
    expect(await overhear("all right, it's gonna be 68, do you wanna go?", t)).toEqual([ignored])
    expect(tried).toEqual(['not for you', 'not for you', 'not for you'])
    expect(synth).not.toHaveBeenCalled()
    expect(L.messages(t.id)).toEqual(before)
    expect(L.history(t.id)).toEqual([])
  })

  it('is silent when the brain fails before deciding, and when it runs too long to read', async () => {
    const t = asked(), brain = vi.fn(async () => { throw new Error('overloaded') })
    optiDeps.brain = brain
    expect(await overhear('so I told him', t)).toEqual([ignored])
    expect(await overhear('a'.repeat(12_001), t)).toEqual([ignored])
    expect(brain).toHaveBeenCalledOnce()
    expect(L.messages(t.id)).toHaveLength(2)
  })

  it('never fires an instant command on its own: she decides first', async () => {
    const t = asked(), heard: string[] = []
    optiDeps.brain = async o => { heard.push(o.said); return { text: '', usd: 0 } }
    const words = ['next', 'stop', 'play', 'thanks', 'open the door', 'put it back', 'note to self', 'what should I do next?', 'what do you need from me', 'yes']
    L.propose(t.id, { type: 'kill', agent: 'nobody' } as any) // a card from earlier, not with her last message
    for (const w of words) expect(await overhear(w, t)).toEqual([ignored])
    expect(heard).toEqual(words)
    expect(L.pendingProposals(t.id)).toHaveLength(1)
  })

  it('"undo" stays instant', async () => {
    const t = asked(), brain = vi.fn(async () => ({ text: '', usd: 0 }))
    optiDeps.brain = brain
    expect((await overhear('undo that', t)).at(-1)).toMatchObject({ type: 'done', brain: 'instant', text: expect.stringMatching(/^(Undone|Nothing of mine)/) }) // earlier tests left an idea to undo
    expect(brain).not.toHaveBeenCalled()
  })

  it('a yes or no to the card she just showed counts once she judges it was for her', async () => {
    const t = asked(), card = (type: string) => {
      const p = L.propose(t.id, { type, agent: 'nobody', text: '' } as any)
      L.addMessage(t, 'bot', 'That is waiting.', { proposals: [p] })
      return () => L.proposal(p.id)!.state
    }
    const pause = card('pause')
    let context = ''
    optiDeps.brain = async o => { context = o.context; await o.hooks.act({ type: 'idea', text: 'x', list: '' } as any).catch(() => {}); return { text: '', usd: 0 } }
    for (const w of ['yes', 'no']) expect(await overhear(w, t)).toEqual([ignored])
    expect(context).toContain('Waiting on a card you showed with your last reply: Pause nobody.')
    expect(pause()).toBe('pending')
    optiDeps.brain = async o => { expect(o.addressed!()).toBe(false); return { text: '', usd: 0 } }
    const events = await overhear('yes', t, { interrupts: true })
    expect(events.map(e => e.type)).toEqual(['start', 'text', 'audio', 'done'])
    expect(events.at(-1)).toMatchObject({ brain: 'instant', text: 'Done.' })
    expect(pause()).toBe('approved')
    const kill = card('kill')
    expect((await overhear('yes', t)).at(-1)).toMatchObject({ text: 'That one needs your tap.' })
    expect(kill()).toBe('pending')
    expect((await overhear('no', t)).at(-1)).toMatchObject({ text: 'Cancelled.' })
    expect(kill()).toBe('declined')
  })

  it('words that cut in on her are judged too, and she is told they did', async () => {
    const t = asked(), told: string[] = []
    optiDeps.brain = async o => { expect(o.followup).toBe(true); told.push(o.context); return { text: '', usd: 0 } }
    expect(await overhear('hey did you eat yet', t, { interrupts: true })).toEqual([ignored])
    expect(told[0]).toContain('If they are for you, they continue or redirect')
    expect(told[0]).not.toContain('Will cut in before')
    expect(L.messages(t.id)).toHaveLength(2)
  })

  it('a turn that is not a follow-up is never held back', async () => {
    optiDeps.brain = async o => { expect(o.followup).toBeFalsy(); o.emit({ type: 'text', text: 'Hi.' }); return { text: 'Hi.', usd: 0 } }
    expect((await overhear('hello there', asked(), { followup: undefined })).map(e => e.type)).toEqual(['start', 'text', 'audio', 'done'])
  })
})

describe('a yes', () => {
  const kill = { type: 'kill', agent: 'importer', text: '' } as any, pause = { type: 'pause', agent: 'ui', text: '' } as any
  const states = (id: number) => L.proposals(id).map(p => p.state)
  const last = async (said: string, id: number, voice = true) => {
    const events: Event[] = []
    await runOpti(said, { threadId: id, voice, speak: false }, e => events.push(e), new AbortController().signal)
    return events.at(-1) as Extract<Event, { type: 'done' }>
  }

  it('settles everyday cards, leaves big ones for a tap and says so, spoken or typed', async () => {
    for (const voice of [true, false]) {
      const id = L.newThread().id
      L.propose(id, pause); L.propose(id, { type: 'start', agent: '', text: 'look at the forms', tool: 'codex' } as any)
      expect((await last('yes', id, voice)).text).toBe('Done, all 2.')
      expect(states(id)).toEqual(['approved', 'approved'])
      L.propose(id, pause); L.propose(id, kill)
      expect((await last('go ahead', id, voice)).text).toBe('Done. This one needs your tap: Stop importer for good.')
      expect(states(id).slice(2)).toEqual(['approved', 'pending'])
      expect((await last('ok', id, voice))).toMatchObject({ text: 'That one needs your tap.', did: [] })
      L.propose(id, { type: 'run', text: 'Send Sam the invoice.' } as any)
      expect((await last('yes', id, voice)).text).toBe('Those need your tap: Stop importer for good; Send Sam the invoice.')
      expect(states(id).slice(3)).toEqual(['pending', 'pending'])
    }
  })
  it('no declines both kinds', async () => {
    const id = L.newThread().id
    L.propose(id, pause); L.propose(id, kill)
    expect((await last('no', id)).text).toBe('Cancelled.')
    expect(states(id)).toEqual(['declined', 'declined'])
  })
  it('"do it anyway" gets another card, never the thing itself', async () => {
    const id = L.newThread().id, out: unknown[] = []
    L.propose(id, kill)
    optiDeps.brain = async o => {
      for (const a of [kill, { type: 'start', text: 'stop the importer agent', with_will: true }, { type: 'run', text: 'stop importer' }]) out.push(await o.hooks.act(a as any))
      return { text: '', usd: 0 }
    }
    await last('do it anyway', id)
    expect(out).toMatchObject(Array(3).fill({ ran: false, waiting: 'your tap on the card' }))
    expect(states(id)).toEqual(Array(4).fill('pending'))
  })
})

describe('coming back to a conversation', () => {
  it('says what she is doing while she is on it, and nothing once she is done', async () => {
    const t = L.newThread()
    let during: string | undefined, step: string | undefined
    optiDeps.brain = async o => {
      during = working.get(t.id)?.label
      o.emit({ type: 'working', tool: 'work', label: 'checking your bank' })
      step = working.get(t.id)?.label
      o.emit({ type: 'text', text: 'Done.' })
      return { text: 'Done.', usd: 0 }
    }
    await turn('how much is in the bank', t.id)
    expect([during, step, working.has(t.id)]).toEqual(['thinking', 'checking your bank', false])
  })
  it('finds the messages a restart left without an answer', () => {
    const cut = L.newThread(), fine = L.newThread(), old = L.newThread()
    L.addMessage(cut, 'you', 'call who first?')
    L.addMessage(fine, 'you', 'hi'); L.addMessage(fine, 'bot', 'Hi.')
    db.prepare('UPDATE jarvis_messages SET at = at - 3600 WHERE id = ?').run(L.addMessage(old, 'you', 'yesterday'))
    const ids = L.unanswered().map(t => t.id)
    expect(ids).toContain(cut.id)
    expect(ids).not.toContain(fine.id)
    expect(ids).not.toContain(old.id)
  })
})

describe('several things in one sentence', () => {
  const ran = () => readFileSync(ranFile, 'utf8').split('\n').filter(l => l.startsWith('mac ') && l !== 'mac music now') // that one is an earlier voice turn looking for music to pause
  const act = (command: string, value = '', app = '') => ({ type: 'mac', agent: '', text: '', mac: { command, value, app } }) as any
  const housewife = { uri: 'spotify:track:2sFepQNyl1WjpROruP8bJ0', name: 'Housewife', by: 'Tate McRae' }
  const doing = async (said: string, actions: unknown[], signal = new AbortController().signal) => {
    writeFileSync(ranFile, '')
    let results: PromiseSettledResult<unknown>[] = []
    optiDeps.brain = async o => { results = await Promise.allSettled(actions.map(a => o.hooks.act(a as any))); return { text: '', usd: 0 } } // all at once, as a model may
    await runOpti(said, { threadId: L.newThread().id, device: 'mac', speak: false }, () => {}, signal)
    return results.map(r => r.status === 'fulfilled' ? (r.value as { result: string }).result : (r.reason as Error).message)
  }

  it('run in the order said, however slow the first, and one failing stops none of the rest', async () => {
    optiDeps.song = async () => { await new Promise(r => setTimeout(r, 80)); return housewife }
    const results = await doing('put on Housewives by Tate McRae, open the thing and open flow', [act('music_play', 'Housewives by Tate McRae'), act('open_app', '', 'Bad"name'), { type: 'screen', screen: 'flow' }])
    expect(results).toEqual(['playing Housewife by Tate McRae', 'unsafe app name', 'opened flow'])
    expect(ran()).toEqual([`mac music play ${housewife.uri}`, 'mac show flow'])
  })
  it('a song nobody can find opens the search and is a failure, whatever the lookup answered', async () => {
    for (const song of [async () => ({ uri: '', name: '', by: '' }), async () => ({ ...housewife, uri: 'spotify:x" & quit' }), async () => { throw new Error('Claude took too long') }]) {
      optiDeps.song = song
      expect(await doing('put on Zzyzx', [act('music_play', 'Zzyzx')])).toEqual(['couldn\'t find “Zzyzx” to play it, so Spotify\'s search for it is open instead'])
      expect(ran()).toEqual(['mac music search Zzyzx'])
    }
  })
  it('an address or no name needs no lookup', async () => {
    const song = vi.fn(async () => housewife)
    optiDeps.song = song
    await doing('play that one', [act('music_play', housewife.uri), act('music_play')])
    expect(ran()).toEqual([`mac music play ${housewife.uri}`, 'mac music play'])
    expect(song).not.toHaveBeenCalled()
  })
  it('talked over during the lookup, nothing starts', async () => {
    const ac = new AbortController()
    optiDeps.song = async () => { ac.abort(); return housewife }
    expect(await doing('put on Housewives and open flow', [act('music_play', 'Housewives'), { type: 'screen', screen: 'flow' }], ac.signal)).toEqual(['cut off', 'cut off'])
    expect(ran()).toEqual([])
  })
  it('no instant command answers half of it; one request alone stays instant', async () => {
    const heard: string[] = []
    optiDeps.brain = async o => { heard.push(o.said); return { text: '', usd: 0 } }
    const two = ['pause the music and open flow', 'open flow and pause the music', 'open spotify and play Housewives']
    writeFileSync(ranFile, '')
    for (const s of two) await turn(s)
    expect([heard, ran()]).toEqual([two, []])
    for (const s of ['pause the music', 'open youtube']) await turn(s)
    expect([heard, ran()]).toEqual([two, ['mac music pause', 'mac url https://www.youtube.com']])
  })
})

describe('routines', () => {
  it('a routine phrase reaches the brain expanded while the stored message is what Will said', async () => {
    let heard = ''
    optiDeps.brain = async o => { heard = o.said; o.emit({ type: 'text', text: 'Here it is.' }); return { text: 'Here it is.', usd: 0 } }
    const { events, threadId } = await turn('Give me the morning brief.')
    expect(heard).toMatch(/^Will said "morning brief", which means: Morning brief/)
    expect(L.messages(threadId).map(m => m.text)).toEqual(['Give me the morning brief.', 'Here it is.'])
    expect(events.at(-1)).toMatchObject({ type: 'done', brain: 'claude' })
  })
  it('do routine saves with a time and removes with empty text, never asking', async () => {
    const results: unknown[] = []
    optiDeps.brain = async o => {
      results.push(await o.hooks.act({ type: 'routine', name: 'Weekly Shop', text: 'plan the weekly shop', at: '07:30' } as any))
      results.push(await o.hooks.act({ type: 'routine', name: 'weekly shop', text: '' } as any))
      return { text: '', usd: 0 }
    }
    const { events } = await turn('save that as weekly shop, every day at 7:30')
    expect(results).toEqual([{ ran: true, result: 'saved “weekly shop”, every day at 07:30' }, { ran: true, result: 'removed “weekly shop”' }])
    expect(events.some(e => e.type === 'ask')).toBe(false)
    expect(R.get('weekly shop')).toBeUndefined()
  })
  it('refuses a routine named like a built-in command', async () => {
    let refused: Promise<unknown> = Promise.resolve()
    optiDeps.brain = async o => { refused = o.hooks.act({ type: 'routine', name: 'good night', text: 'pause the importers' } as any); refused.catch(() => {}); return { text: '', usd: 0 } }
    await turn('save that as good night')
    await expect(refused).rejects.toThrow('“good night” is already a command') // the do tool hands the brain { ran: false, error }
    expect(R.get('good night')).toBeUndefined()
  })
})

describe('scheduled routines', () => {
  it('pushes the reply with a link to its own thread, and a "didn\'t run" alert when the turn fails', async () => {
    const push = await import('../server/push.ts')
    const r = R.get('morning brief')!
    optiDeps.brain = async o => { o.emit({ type: 'text', text: 'Calendar is clear.' }); return { text: 'Calendar is clear.', usd: 0 } }
    const t0 = Date.now() - 1
    await runRoutine(r)
    let a = push.alertsSince(t0)
    expect(a).toHaveLength(1)
    expect(a[0]).toMatchObject({ title: 'Opti', body: 'Calendar is clear.' })
    expect(a[0].url).toMatch(/^\/#\/opti\/thread\/\d+$/)
    expect(L.messages(Number(a[0].url.split('/').pop())).map(m => m.text)).toEqual(['morning brief', 'Calendar is clear.'])
    optiDeps.brain = async o => { o.emit({ type: 'text', text: 'Half' }); throw new Error('stream died') }
    await expect(runRoutine(r)).rejects.toThrow('stream died')
    a = push.alertsSince(t0) // both alerts, whatever the clock did between them
    expect(a).toHaveLength(2)
    expect(a[1]).toMatchObject({ title: "Opti's morning brief didn't run", body: 'stream died', url: '/#/opti' })
  })
  it('retires its thread and may not change routines or memory', async () => {
    const push = await import('../server/push.ts')
    let refused: Promise<unknown> = Promise.resolve(), forgot: Promise<unknown> = Promise.resolve()
    optiDeps.brain = async o => {
      refused = o.hooks.act({ type: 'routine', name: 'morning brief', text: 'something else' } as any); refused.catch(() => {})
      forgot = o.hooks.act({ type: 'forget', text: 'anything' } as any); forgot.catch(() => {})
      o.emit({ type: 'text', text: 'Done.' }); return { text: 'Done.', usd: 0 }
    }
    const t0 = Date.now() - 1
    await runRoutine(R.get('morning brief')!)
    await expect(refused).rejects.toThrow('a scheduled run cannot change routines or memory')
    await expect(forgot).rejects.toThrow('a scheduled run cannot change routines or memory')
    expect(R.get('morning brief')!.prompt).toMatch(/^Morning brief/)
    const id = Number(push.alertsSince(t0).at(-1)!.url.split('/').pop())
    expect(L.threadFor().id).not.toBe(id)
    expect(Math.floor(Date.now() / 1000) - L.thread(id)!.updated_at).toBeGreaterThanOrEqual(7200) // retired: two hours in the past // Siri and fleet ask start fresh, not inside the routine's run
  })
})

describe('memory actions', () => {
  it('remember lands in the named section and forget reports the count, neither asking', async () => {
    const results: unknown[] = []
    optiDeps.brain = async o => {
      results.push(await o.hooks.act({ type: 'remember', text: 'takes Fridays off', list: 'will' } as any))
      results.push(await o.hooks.act({ type: 'forget', text: 'fr' } as any).catch(e => e.message))
      results.push(await o.hooks.act({ type: 'forget', text: 'fridays' } as any))
      results.push(await o.hooks.act({ type: 'forget', text: 'fridays' } as any))
      return { text: '', usd: 0 }
    }
    const { events } = await turn('I take Fridays off, remember that; actually forget it')
    expect(results).toEqual([{ ran: true, result: 'remembered (Will)' }, 'forget needs at least three characters', { ran: true, result: 'forgot 1 line: takes Fridays off (' + new Date().toLocaleDateString() + ')' }, { ran: true, result: 'nothing matched' }])
    expect(events.some(e => e.type === 'ask')).toBe(false)
    expect(L.memory()).not.toMatch(/Fridays/)
  })
})

describe('when nobody can answer', () => { // last: Claude counts as out for 5 minutes after this
  it('a turn that fails outright still leaves an answer', async () => {
    optiDeps.brain = async () => { throw new Error('overloaded') }
    const t = L.newThread()
    await expect(turn('how is it going', t.id)).rejects.toThrow('claude is not installed')
    expect(L.messages(t.id).at(-1)).toMatchObject({ who: 'bot', text: "That didn't work: claude: claude is not installed" })
    expect(working.has(t.id)).toBe(false)
  })
})
