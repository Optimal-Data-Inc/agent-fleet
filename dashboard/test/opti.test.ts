import { existsSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { adding, joinResults, notHers, speechChunks, stray, waitMs, yieldTo, yours, type Said } from '../web/src/speech.ts'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

process.env.FLEET_DIR = mkdtempSync(join(tmpdir(), 'fleet-jarvis-'))
writeFileSync(join(process.env.FLEET_DIR, 'config.json'), JSON.stringify({ port: 1, key: 'k', owner: 'Will' }))
const { db } = await import('../server/store.ts')
const { isGoodbye, instant, findAgent, summary, remember, memory, forget, readMemory, setMemory, SECTIONS, approvalWord, threadFor, voiceThread, newThread, addMessage, threads, messages, propose, pendingProposals, settleProposal, summarize, wantsRanking, needsApproval, needsTap, macArgv, instantMac, musicWords, several, instantScreen, screenPath, history, addTurns, setMusicPaused, thread, deleteThread } = await import('../server/opti-local.ts')

const agent = (name: string, extra: object = {}) => ({
  name, controllable: true, tool: 'claude', pid: 1, cwd: '', task: '', age_s: 1, session_id: '', status: 'working', status_since: 0,
  quick_replies: [], last_line: '', message: '', exit: '', ...extra,
}) as any
const agents = [
  agent('importer-checkout', { status: 'needs_you', message: 'Start the 30 s pace run?', quick_replies: [{ key: '1', label: 'Yes, start it' }, { key: '2', label: 'No, write up first' }] }),
  agent('ui-cards'), agent('ui-header'), agent('data-auth', { status: 'crashed' }),
]

describe('instant commands', () => {
  it('status without AI', () => {
    expect(instant('what needs me?', agents)!.say).toBe('One agent needs you: importer-checkout, asking Start the 30 s pace run. 2 working: ui-cards, ui-header. data-auth crashed.')
    expect(instant('which agents need me', agents)).not.toBeNull()
  })
  it('yes picks the matching menu option', () => {
    expect(instant('tell checkout yes', agents)!.actions[0]).toMatchObject({ type: 'key', agent: 'importer-checkout', key: '1' })
    expect(instant('tell checkout no', agents)!.actions[0]).toMatchObject({ type: 'key', key: '2' })
    expect(instant('answer importer-checkout 2', agents)!.actions[0]).toMatchObject({ type: 'key', key: '2' })
  })
  it('free text goes as a reply', () => {
    expect(instant('tell ui-cards use the brand green', agents)!.actions[0]).toMatchObject({ type: 'reply', agent: 'ui-cards', text: 'use the brand green' })
  })
  it('ambiguous names ask', () => {
    expect(findAgent(agents, 'ui')).toBe('ambiguous')
    expect(instant('pause ui', agents)!.say).toMatch(/More than one/)
  })
  it('pause with a time, ideas, memory', () => {
    expect(instant('pause checkout until 18:30', agents)!.actions[0]).toMatchObject({ type: 'pause', agent: 'importer-checkout', text: '18:30' })
    expect(instant('idea: add CSV to export types', agents)!.actions[0]).toMatchObject({ type: 'idea', text: 'add CSV to export types' })
    expect(instant('remember that the importer only runs on the build machine', agents)).toBeNull()
    remember('the importer only runs on the build machine')
    expect(memory()).toMatch(/build machine/)
  })
  it('anything else goes to Claude', () => {
    expect(instant("what's the weather in Dallas", agents)).toBeNull()
    expect(instant('pause the UI agents', agents)).toBeNull()
  })
  it('summary when quiet', () => expect(summary([])).toBe('Nothing needs you right now.'))
})

describe("Fleet's own screens", () => {
  const app = (name: string) => ['spotify', 'safari', 'header', 'notes'].includes(name)
  const opens = (said: string, list = agents) => { const r = instantScreen(said, list, app); return r && (r.actions[0] ? screenPath(r.actions[0], list) : r.say) }
  it('open by name', () => {
    for (const said of ['open flow', 'Open Flow.', 'show flow', 'show me flow', 'start flow', 'open the flow screen', 'please open flow']) expect(opens(said), said).toBe('flow')
    expect([opens('open ideas'), opens('show me my ideas'), opens('open team'), opens('open docs'), opens('open opti'), opens('open fleet settings')]).toEqual(['ideas', 'ideas', 'team', 'docs', 'opti/chat', 'settings'])
    expect(instantScreen('open flow', agents, app)!.say).toBe('Opening Flow.')
  })
  it('an agent by its name or a word in it', () => {
    for (const said of ['show me checkout', 'open checkout', 'show me the checkout agent', 'open importer checkout']) expect(opens(said), said).toBe('agent/importer-checkout')
    expect(opens('show me ui')).toMatch(/More than one agent matches ui/)
  })
  it('a screen, then an exact agent, then an app, then part of an agent', () => {
    const list = [agent('flow'), agent('safari'), agent('ui-header')]
    expect(opens('open flow', list)).toBe('flow')
    expect(opens('open the flow agent', list)).toBe('agent/flow')
    expect(opens('open safari', list)).toBe('agent/safari')
    expect(opens('open header', list)).toBeNull() // the app; instantMac opens it
    expect(opens('show me header', list)).toBe('agent/ui-header') // an app isn't shown
  })
  it('anything else is left to the app matcher or to her', () => {
    for (const said of ['open spotify', 'open safari', 'open settings', 'open xcode', 'start checkout', 'show me the build', "show me what's on today", 'show me ideas for dinner', 'show me the paywall agent', 'open the door']) expect(opens(said, [...agents, agent('ui')]), said).toBeNull()
  })
  it('names an agent she can’t find, and only real screens', () => {
    const to = (screen: string, name = '') => screenPath({ type: 'screen', screen, agent: name } as any, agents)
    expect(to('agent', 'checkout')).toBe('agent/importer-checkout')
    expect(() => to('agent', 'paywall')).toThrow("I don't see an agent called paywall")
    expect(() => to('agent', 'ui')).toThrow('More than one')
    expect(() => to('../etc')).toThrow('no screen called')
  })
})

describe('conversations and approvals', () => {
  it('reuses the active conversation and starts fresh on request', () => {
    const t1 = threadFor()
    addMessage(t1, 'you', 'where are we on the Billing importer?')
    expect(threadFor().id).toBe(t1.id)
    expect(threads()[0]).toMatchObject({ id: t1.id, title: 'where are we on the Billing importer?' })
    const t2 = newThread()
    expect(t2.id).not.toBe(t1.id)
    expect(threadFor(t1.id).id).toBe(t1.id)
    expect(messages(t1.id)).toHaveLength(1)
  })
  it('Opti.app carries on its own conversation for half an hour, and nothing typed lands in it', () => {
    const typed = threadFor()
    addMessage(typed, 'you', 'a long typed chat')
    const v = voiceThread()
    expect(v.id).not.toBe(typed.id)
    addMessage(v, 'you', "what's the weather")
    const ago = (s: number, id: number) => db.prepare('UPDATE jarvis_threads SET updated_at = ? WHERE id = ?').run(Math.floor(Date.now() / 1000) - s, id)
    ago(-60, v.id) // the newest of all, and still not the one typing picks up
    expect(threadFor().id).not.toBe(v.id)
    ago(29 * 60, v.id)
    expect(voiceThread().id).toBe(v.id)
    ago(30 * 60, v.id)
    const next = voiceThread()
    expect([v.id, typed.id]).not.toContain(next.id)
    expect(voiceThread().id).toBe(next.id)
  })
  it('agent changes wait for a yes', () => {
    const t = newThread()
    const p = propose(t.id, { type: 'start', agent: '', text: 'fix Checkout pagination', key: '', tool: 'claude', model: '', effort: '', list: '', name: '' })
    expect(p.summary).toBe('Start a Claude agent: “fix Checkout pagination”')
    expect(pendingProposals(t.id)).toHaveLength(1)
    settleProposal(p.id, 'approved', 'started checkout-fix')
    expect(pendingProposals(t.id)).toHaveLength(0)
    expect(summarize({ type: 'key', agent: 'importer', key: '1' } as any)).toBe('Press 1 in importer')
    expect(summarize({ type: 'key', agent: 'importer', key: '1', text: 'Yes, start it' } as any)).toBe('Press 1 in importer: “Yes, start it”')
  })
  it('understands yes and no', () => {
    for (const y of ['yes', 'Yeah.', 'do it', 'go ahead', 'sure', 'approve it', 'yes please']) expect(approvalWord(y)).toBe('yes')
    for (const n of ['no', 'Nope', 'cancel', 'never mind']) expect(approvalWord(n)).toBe('no')
    expect(approvalWord('yes and also check the logs')).toBeNull()
  })
})

describe('ranking requests', () => {
  it('recognises asking what to do next', () => {
    for (const q of ['what should I do next?', 'rank my notes', 'prioritize my ideas', 'sort my notes by what is important', "what's most important"]) expect(wantsRanking(q)).toBe(true)
    for (const q of ['what needs me?', 'idea: rank the vendors', 'tell checkout yes']) expect(wantsRanking(q)).toBe(false)
  })
  it('a long spoken thought that holds a command is not one', () => {
    expect(wantsRanking("so I was talking to Sam about the launch and honestly what's important is that the prices are right")).toBe(false)
    expect(instant('what I was thinking is that the whole checkout flow needs a rewrite and you should help me', agents)).toBeNull()
    const home = [agent('home-page')]
    expect(instant('tell me honestly what you think about the new plan for the launch and whether we wait', home)).toBeNull()
    const order = 'move the button to the left and make it green and then run the tests again'
    expect(instant(`tell checkout ${order}`, agents)!.actions[0]).toMatchObject({ type: 'reply', text: order }) // a long message for an agent still goes
  })
})

describe('ending a conversation', () => {
  it('hears goodbyes, not questions', () => {
    for (const q of ['Bye.', "that's all", 'Go away', 'thanks Jarvis', "thank you that's all", 'okay stop', "I'm done", 'never mind']) expect(isGoodbye(q)).toBe(true)
    for (const q of ['stop the checkout agent', 'thanks, now pause billing', 'what needs me?', "that's all for checkout?"]) expect(isGoodbye(q)).toBe(false)
  })
})

describe('Mac abilities', () => {
  const mac = (m: object) => ({ type: 'mac', agent: '', text: '', key: '', tool: '', model: '', effort: '', list: '', name: '',
    mac: { command: '', title: '', when: '', minutes: '', calendar: '', to: '', subject: '', body: '', app: '', where: '', value: '', ...m } }) as any
  it('inferred writes are no longer gated; agent actions are', () => {
    expect(needsApproval(mac({ command: 'music_pause' }))).toBe(false)
    expect(needsApproval(mac({ command: 'window' }))).toBe(false)
    expect(needsApproval({ type: 'kill' } as any)).toBe(true)
    expect(needsApproval({ type: 'idea' } as any)).toBe(false)
    expect(needsApproval({ type: 'idea_edit', edit: { done: 'done' } } as any)).toBe(false)
    expect(needsApproval({ type: 'idea_edit', edit: { done: '' } } as any)).toBe(false)
  })
  it('turns actions into fleet mac argv', () => {
    expect(macArgv(mac({ command: 'event', title: 'Dentist', when: '2026-10-30 15:00', minutes: '45' }).mac)).toEqual(['event', 'Dentist', '--at', '2026-10-30 15:00', '--minutes', '45'])
    expect(macArgv(mac({ command: 'draft', to: 'sam@x.com', subject: 'Hi', body: 'Hello' }).mac)).toEqual(['draft', '--to', 'sam@x.com', '--subject', 'Hi', '--body', 'Hello'])
    expect(macArgv(mac({ command: 'window', where: 'sideways', app: 'Safari' }).mac)).toEqual(['window', 'center', 'Safari'])
    expect(macArgv(mac({ command: 'music_volume', value: '400' }).mac)).toEqual(['music', 'volume', '100'])
    expect(() => macArgv(mac({ command: 'rm -rf' }).mac)).toThrow()
  })
  it('rejects app names that could break out of AppleScript', () => {
    expect(() => macArgv(mac({ command: 'open_app', app: 'Safari" & do shell script "rm -rf ~' }).mac)).toThrow('unsafe app name')
    expect(() => macArgv(mac({ command: 'window', where: 'left', app: 'Notes"' }).mac)).toThrow('unsafe app name')
    expect(macArgv(mac({ command: 'open_app', app: "Visual Studio Code" }).mac)).toEqual(['open', 'Visual Studio Code'])
  })
  it('plays only real Spotify URIs', () => {
    expect(macArgv(mac({ command: 'music_play', value: 'https://evil.example/" & quit' }).mac)).toEqual(['music', 'play'])
    expect(macArgv(mac({ command: 'music_play', value: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC' }).mac)).toEqual(['music', 'play', 'spotify:track:4uLU6hMCjMI75M1A2tKUQC'])
  })
  it('opens an address and nudges the volume', () => {
    expect(macArgv(mac({ command: 'open_url', value: ' https://www.youtube.com/watch?v=AF8d72mA41M ' }).mac)).toEqual(['url', 'https://www.youtube.com/watch?v=AF8d72mA41M']) // `fleet mac url` decides what is an address (its selftest)
    expect(macArgv(mac({ command: 'music_volume', value: 'down' }).mac)).toEqual(['music', 'volume', 'down'])
    expect(instantMac('Turn it down.')!.argv).toEqual(['music', 'volume', 'down'])
    expect(instantMac('turn up the music')!.argv).toEqual(['music', 'volume', 'up'])
    expect(instantMac('turn it down a notch on mobile')).toBeNull()
    expect(instantMac('Open YouTube.')!.argv).toEqual(['url', 'https://www.youtube.com'])
  })
  it('two requests in one sentence are not one command; one request with an "and" in it is', () => {
    for (const said of ['pause the music and open flow', 'open flow and pause the music', 'open YouTube and put on Ludwigs newest', 'open spotify then play Housewives', 'Put on Housewives by Tate McRae, then open flow.',
      'rank my notes and pause the music', 'tell checkout yes and open flow', 'tell checkout yes and tell ui-cards no']) expect(several(said, agents), said).toBe(true)
    for (const said of ['pause the music', 'open flow', 'next', 'tell checkout to add a title and a footer', 'tell checkout the video should pause and play', 'idea: export and import lists', 'pause checkout until 18:30']) expect(several(said, agents), said).toBe(false)
  })
  it('music commands that name the music, for inside a draft or Flow', () => {
    for (const said of ['pause the music', 'Turn it down.', 'volume 30', "what's playing?", 'next song', 'stop the music']) expect(musicWords(said), said).toBe(true)
    for (const said of ['pause', 'stop', 'play', 'next', 'skip', 'skip this', 'open spotify', 'pause the music when the modal opens', 'turn it down to two columns', 'the volume 30 test fails']) expect(musicWords(said), said).toBe(false)
  })
  it('instant music and calendar', () => {
    expect(instantMac('pause')!.argv).toEqual(['music', 'pause'])
    expect(instantMac('Next song.')!.argv).toEqual(['music', 'next'])
    expect(instantMac("what's playing?")!.argv).toEqual(['music', 'now'])
    expect(instantMac('set volume to 30')!.argv).toEqual(['music', 'volume', '30'])
    expect(instantMac("what's on today")!.argv).toEqual(['calendar', 'today'])
    expect(instantMac('what do I have this week?')!.argv).toEqual(['calendar', 'week'])
    expect(instantMac('open spotify')!.argv).toEqual(['open', 'Spotify'])
    expect(instantMac('open the checkout agent')).toBeNull()
    expect(instantMac('pause checkout')).toBeNull()
  })
  it('approval cards say exactly what will happen', () => {
    expect(summarize(mac({ command: 'event', title: 'Dentist', when: '2026-10-30 15:00', minutes: '45' }))).toBe('Add to your calendar: “Dentist”, 2026-10-30 15:00 for 45 min')
  })
})

describe('voice text', () => {
  it('joins recognition results, whether iOS repeats the phrase or adds to it', () => {
    expect(joinResults(['what needs', ' me today'])).toBe('what needs me today')
    expect(joinResults(['what needs', 'what needs me', 'what needs me today'])).toBe('what needs me today')
  })

  it('speaks the first sentence alone so it starts sooner, then groups the rest', () => {
    expect(speechChunks('Done. Checkout is working. Billing needs you. Shall I approve it?'))
      .toEqual(['Done.', 'Checkout is working. Billing needs you. Shall I approve it?'])
    expect(speechChunks('No punctuation here')).toEqual(['No punctuation here'])
  })
})

describe('policy', () => {
  const a = (type: any, extra: object = {}) => ({ type, agent: 'x', text: 't', key: '', tool: '', model: '', effort: '', list: '', name: '', ...extra }) as any
  it('stopping an agent, its menus and risky work ask; everything else runs', () => {
    for (const t of ['key', 'kill', 'run']) expect(needsApproval(a(t))).toBe(true)
    for (const t of ['start', 'reply', 'pause', 'idea', 'remember', 'role']) expect(needsApproval(a(t))).toBe(false)
    expect(needsApproval(a('idea_edit', { edit: { id: 1, text: '', notes: '', list: '', done: 'delete', priority: '' } }))).toBe(false)
    for (const command of ['event', 'remind', 'draft', 'music_play', 'open_app']) expect(needsApproval(a('mac', { mac: { command } }))).toBe(false)
  })
  it('a yes settles only what is easily undone; the rest takes a tap', () => {
    for (const t of ['start', 'pause', 'reply']) expect(needsTap(a(t))).toBe(false)
    expect(needsTap(a('key', { text: 'Yes, start it' }), 'Start the 30 s pace run?')).toBe(false)
    for (const t of ['kill', 'run', 'idea_edit', 'mac', 'role', 'something new']) expect(needsTap(a(t))).toBe(true)
  })
  it('an everyday kind that would reach someone, spend, delete or go live takes a tap', () => {
    const key = (asks: string | null, text = 'Yes') => needsTap(a('key', { text }), asks)
    for (const asks of ['git push origin main\nDo you want to proceed?', 'rm -rf build', 'mcp__claude_ai_Gmail__send_message', 'Delete the old branch?', 'vercel deploy --prod', 'Run the migration?', 'Pay the invoice?', 'DROP TABLE users', 'kill 4312']) expect(key(asks), asks).toBe(true)
    for (const asks of ['Show shipping options?', 'npm test\nDo you want to proceed?', 'Postgres or SQLite?', 'Which form layout?']) expect(key(asks), asks).toBe(false)
    expect(key(null)).toBe(true) // its screen can't be read
    expect(key('npm test', "Yes, and don't ask again for npm commands")).toBe(true)
    expect(needsTap(a('start', { text: 'email Sam the numbers' }))).toBe(true)
  })
})

describe('API history', () => {
  it('keeps the last 40 messages, starting at a plain user turn', () => {
    const t = newThread()
    addTurns(t.id, [{ role: 'user', content: 'hi' }, { role: 'assistant', content: [{ type: 'text', text: 'hello' }] }])
    expect(history(t.id)).toEqual([{ role: 'user', content: 'hi' }, { role: 'assistant', content: [{ type: 'text', text: 'hello' }] }])
    for (let i = 0; i < 15; i++) addTurns(t.id, [
      { role: 'user', content: `q${i}` },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'x', name: 'fleet', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: 'r' }] },
      { role: 'assistant', content: `a${i}` },
    ])
    const h = history(t.id, 40)
    expect(h.length).toBeLessThanOrEqual(40)
    expect(h[0].role).toBe('user')
    expect(typeof h[0].content).toBe('string')
    expect(h.at(-1)).toEqual({ role: 'assistant', content: 'a14' })
    deleteThread(t.id)
    expect(history(t.id)).toEqual([])
  })
  it('remembers that it paused the music', () => {
    const t = newThread()
    expect(t.music_paused).toBe(0)
    setMusicPaused(t.id, true)
    expect(thread(t.id)!.music_paused).toBe(1)
  })
  it('addMessage returns the id', () => {
    const t = newThread()
    expect(typeof addMessage(t, 'you', 'x')).toBe('number')
  })
})

// the same cases as app/Tests/FleetTests.swift and dashboard/mac/opti/check.swift
describe('talking over her', () => {
  const hers = 'Three agents are running. The shopping one needs you. I’m on it.'
  it('tells your voice from hers', () => {
    const count = (heard: string) => notHers(heard, hers).length
    expect(count('agents are running')).toBe(0) // her own words coming back through the mic
    expect(count("the shopping one needs you I'm on it")).toBe(0)
    expect(count('stop')).toBe(1)
    expect(count('agents are running wait')).toBe(1)
    expect(count('agents are running the agents')).toBe(1) // her words, but not in her order
    expect(count('')).toBe(0)
    expect(yours('agents are running Wait, the shopping one is done.', hers)).toBe('Wait, the shopping one is done.')
    expect(yours('yeah agents are running no stop', hers, 1)).toBe('yeah no stop') // "yeah" didn't stop her, and still counts
    expect(yours('The shopping one.', '')).toBe('The shopping one.') // your own turn is never trimmed
    expect(yours('no tell her Friday', '', 1)).toBe('no tell her Friday')
    expect(yours('tell her Friday', '', 0, 'no')).toBe('no tell her Friday') // the recogniser restarted in between
    expect(yours('no', '', 2)).toBe('no') // it took a word back
    expect(yours('agents are running', hers, 0, 'no')).toBe('') // nothing new: a stray never goes alone
    expect(stray('yeah agents are running no', hers)).toBe('yeah no')
  })
  it('yields to you and not to the room', () => {
    expect(yieldTo(0, true)).toBe('ignore')
    expect(yieldTo(1, true)).toBe('pause') // she waits for a second word, then goes on
    expect(yieldTo(2, true)).toBe('stop')
    expect(yieldTo(2, false)).toBe('ignore') // silently working: two words don't stop her
    expect(yieldTo(3, false)).toBe('stop')
  })
  it('shows a thought you carried on as one bubble', () => {
    const first: Said = { who: 'you', text: 'check the calendar' }, half: Said = { who: 'bot', text: 'You have', cut: true }
    const texts = (text: string, lines: Said[]) => adding(text, lines).map(l => l.text)
    expect(texts('and the weather', [first, half])).toEqual(['check the calendar and the weather'])
    expect(texts('and the weather', [first, { ...half, meta: { proposals: [7] } }])).toEqual(['check the calendar', 'You have', 'and the weather']) // a card waiting for an OK stays
    expect(texts('thanks', [first, { who: 'bot', text: 'Nothing today.' }])).toHaveLength(3) // a whole answer stays
    expect(texts('hi', [])).toEqual(['hi'])
  })
  it('waits as long as the settings say', () => {
    const p = { mac_pause_ms: 2000, mac_think_ms: 8000, mac_silence_ms: 10000 }
    expect(waitMs('what is running', p)).toBe(2000)
    expect(waitMs('I was thinking, um', p)).toBe(10000)
    expect(waitMs('set the volume to 50', p)).toBe(2000)
    expect(waitMs('and', { ...p, mac_think_ms: 30000 })).toBe(10000) // the ceiling wins
  })
})

describe('memory file', () => {
  const dir = process.env.FLEET_DIR!
  const file = join(dir, 'opti-memory.md')
  it('migrates jarvis-memory.md into Notes once', () => {
    if (existsSync(file)) unlinkSync(file)
    writeFileSync(join(dir, 'jarvis-memory.md'), '- Jarvis is the general assistant (10/25/2026)\n')
    expect(readMemory()).toBe('## Notes\n- Jarvis is the general assistant (10/25/2026)\n')
    expect(existsSync(join(dir, 'jarvis-memory.md'))).toBe(false)
    expect(readMemory()).toBe('## Notes\n- Jarvis is the general assistant (10/25/2026)\n') // no old file: unchanged
  })
  it('remembers into sections in a fixed order, unknown ones into Notes, and forgets by substring', () => {
    setMemory('')
    remember('likes British voices', 'preferences')
    remember('Acme is a Delaware C corp', 'Company')
    remember('the importer only runs on the build machine', 'Projects')
    remember('loose end', 'whatever')
    remember('another loose end')
    const date = new Date().toLocaleDateString()
    expect(memory()).toBe(`## Company\n- Acme is a Delaware C corp (${date})\n\n## Preferences\n- likes British voices (${date})\n\n## Projects\n- the importer only runs on the build machine (${date})\n\n## Notes\n- loose end (${date})\n- another loose end (${date})\n`)
    expect(forget('LOOSE END')).toEqual({ n: 2, dropped: [`- loose end (${date})`, `- another loose end (${date})`] })
    expect(forget('nothing like this')).toEqual({ n: 0, dropped: [] })
    expect(() => forget('(')).toThrow('forget needs at least three characters')
    expect(() => forget('ab')).toThrow('forget needs at least three characters')
    expect(() => remember('  ')).toThrow('nothing to remember')
    expect(memory()).not.toMatch(/loose end/)
    expect(memory()).toMatch(/## Projects/)
  })
  it('keeps text before the first heading as Notes and trims the oldest Notes, then Projects, under 8000 chars', () => {
    setMemory('- stray line\n## Will\n- takes Fridays off\n')
    expect(memory()).toBe('## Will\n- takes Fridays off\n\n## Notes\n- stray line\n')
    for (let i = 0; i < 60; i++) remember(`note ${i} ${'x'.repeat(100)}`, 'Notes')
    for (let i = 0; i < 30; i++) remember(`project ${i} ${'x'.repeat(100)}`, 'Projects')
    const m = memory()
    expect(m.length).toBeLessThanOrEqual(8000)
    expect(m).toMatch(/## Will\n- takes Fridays off/)
    expect(m).toMatch(/## Notes/)
    expect(m).not.toMatch(/note 0 /) // oldest notes went first
    expect(m).toMatch(/project 29 /)
    expect(readMemory().length).toBeGreaterThan(8000) // the file itself is untouched
    expect(SECTIONS).toEqual(['Will', 'Company', 'Preferences', 'Projects', 'Notes'])
  })
  it('keeps hand-written headings and lines as written', () => {
    setMemory('# Opti memory\n## Will\n- takes Fridays off\n## Health\n- allergic to penicillin\n')
    remember('likes tea', 'Preferences')
    const date = new Date().toLocaleDateString()
    expect(readMemory()).toBe(`## Will\n- takes Fridays off\n\n## Preferences\n- likes tea (${date})\n\n## Notes\n# Opti memory\n\n## Health\n- allergic to penicillin\n`)
    expect(forget('penicillin').n).toBe(1)
    expect(readMemory()).not.toMatch(/## Health/)
  })
  it('a file it cannot read is an error, not an empty memory', () => {
    rmSync(file, { force: true })
    mkdirSync(file)
    expect(() => readMemory()).toThrow()
    expect(() => remember('x')).toThrow()
    expect(memory()).toBe('')
    rmSync(file, { recursive: true })
    setMemory('')
  })
})
