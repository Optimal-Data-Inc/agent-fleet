// End to end: a real server on a spare port, a fake agent in a real tmux session, driven through the HTTP API.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'fleet-e2e-')) // no spaces: fleet matches agents by their command line
const port = 7900 + Math.floor(Math.random() * 90)
// a tmux of its own: the Fleet running on this Mac never sees the pretend agent, so its crash pushes nobody
delete process.env.TMUX
process.env.TMUX_TMPDIR = dir
const key = 'e2e'.padEnd(48, '0')
const name = `e2e-${process.pid}`
let server: ChildProcess

const api = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method, headers: { 'X-Fleet-Key': key, 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined,
  })
  return { status: res.status, data: res.status === 204 ? null : await res.json() }
}
const agent = async () => (await api('GET', '/api/agents')).data.find((a: any) => a.name === name)
const screen = () => execFileSync('tmux', ['capture-pane', '-p', '-t', `=${name}:`]).toString()
async function until<T>(get: () => Promise<T> | T, ok: (v: T) => boolean, ms = 10_000): Promise<T> {
  for (const end = Date.now() + ms; ; await new Promise(r => setTimeout(r, 250))) {
    const v = await get()
    if (ok(v) || Date.now() > end) return v
  }
}

beforeAll(async () => {
  copyFileSync(join(import.meta.dirname, 'fake-agent.sh'), join(dir, 'fake-agent.sh'))
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ port, key }))
  server = spawn(process.execPath, [join(import.meta.dirname, '..', 'server', 'index.ts')], {
    env: { ...process.env, FLEET_DIR: dir, FLEET_EXTRA_TOOLS: `fake=${join(dir, 'fake-agent.sh')}` }, stdio: 'inherit',
  })
  await until(() => fetch(`http://127.0.0.1:${port}/api/agents`).then(r => r.status).catch(() => 0), s => s === 401)
})

afterAll(() => {
  server?.kill()
  try {
    execFileSync('tmux', ['-S', join(dir, `tmux-${process.getuid!()}`, 'default'), 'kill-server'], { stdio: 'ignore' })
  } catch {}
})

describe('fake agent through the API', () => {
  it('rejects requests without the key', async () => {
    expect((await fetch(`http://127.0.0.1:${port}/api/agents`)).status).toBe(401)
  })

  it('starts, shows needs_you with quick replies, takes an answer', async () => {
    expect((await api('POST', '/api/agents', { name, tool: 'fake', cwd: dir })).data).toEqual({ name })
    const a = await until(agent, a => a?.status === 'needs_you')
    expect(a.status).toBe('needs_you')
    expect(a.quick_replies.map((q: any) => q.key)).toEqual(['1', '2'])
    expect(a.message).toBe('Pick one:')
    await api('POST', `/api/agents/${name}/send`, { key: '1' })
    expect(await until(screen, s => s.includes('got 1'))).toContain('got 1')
  })

  it('refuses keys outside the allowlist', async () => {
    expect((await api('POST', `/api/agents/${name}/send`, { key: 'C-c' })).status).toBe(400)
  })

  it("won't pause an agent with no resumable conversation", async () => {
    const res = await api('POST', `/api/agents/${name}/pause`)
    expect(res.status).toBe(400)
    expect(res.data.error).toMatch(/no resumable session id/)
  })

  it('holds a queued message until the agent is free; send now and remove work', async () => {
    // the fake agent always shows a menu (needs_you), so a queued message has to wait
    expect((await api('POST', `/api/agents/${name}/queue`, { text: 'hello later' })).status).toBe(200)
    await new Promise(r => setTimeout(r, 2500))
    const [q] = (await agent()).queued
    expect(q.text).toBe('hello later')
    expect(screen()).not.toContain('got hello later')
    await api('POST', `/api/queued/${q.id}/send`)
    expect(await until(screen, s => s.includes('got hello later'))).toContain('got hello later')
    await api('POST', `/api/agents/${name}/queue`, { text: 'never mind' })
    const [r] = (await agent()).queued
    await api('DELETE', `/api/queued/${r.id}`)
    expect((await agent()).queued).toEqual([])
  })

  it('tags what you type on a phone, so the agent knows you are away from the Mac', async () => {
    const iphone = { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) Mobile/15E148' }
    await api('POST', `/api/agents/${name}/queue`, { text: 'from the couch' }, iphone)
    await api('POST', `/api/agents/${name}/queue`, { text: 'from the app' }, { 'x-fleet-device': 'phone' })
    await api('POST', `/api/agents/${name}/queue`, { text: 'from the desk' }, { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' })
    await api('POST', `/api/agents/${name}/queue`, { text: '! ls' }, iphone) // a shell or slash command only works untagged
    await api('POST', `/api/agents/${name}/queue`, { text: '/compact' }, iphone)
    const q = (await agent()).queued
    expect(q.map((x: any) => x.text)).toEqual(['[from my phone] from the couch', '[from my phone] from the app', 'from the desk', '! ls', '/compact'])
    for (const x of q) await api('DELETE', `/api/queued/${x.id}`)
    const { id } = (await api('POST', '/api/ideas', { text: 'note from the couch' })).data // one tag, not two
    await api('POST', `/api/ideas/${id}/send`, { agent: name }, iphone)
    const [n] = (await agent()).queued
    expect(n.text).toMatch(/^\[from my phone · "[^"]+" list\] note from the couch$/)
    await api('DELETE', `/api/queued/${n.id}`)
  })

  it('sends an idea to a running agent: queued for it, linked to it, checked off', async () => {
    const { id } = (await api('POST', '/api/ideas', { text: 'send me over' })).data
    expect((await api('POST', `/api/ideas/${id}/send`, { agent: name })).status).toBe(200)
    const [q] = (await agent()).queued // the fake agent is busy with its menu, so it waits in the queue
    expect(q.text).toContain('send me over')
    const idea = (await api('GET', '/api/ideas')).data.find((i: any) => i.id === id)
    expect([idea.done, idea.agent]).toEqual([1, name])
    await api('DELETE', `/api/queued/${q.id}`)
    expect((await api('POST', `/api/ideas/${id}/send`, { agent: 'nobody' })).status).toBe(404)
  })

  it('opens a tool on the agent, keeps progress, and sends the answer once the agent is free', async () => {
    const html = readFileSync(join(import.meta.dirname, '../../tools/swipe.html'), 'utf8')
    const { id } = (await api('POST', '/api/tool-asks', { agent: name, name: 'swipe', why: 'pick some', data: ['a', 'b'], html })).data
    expect((await agent()).tool_ask).toMatchObject({ id, count: 2, answered: false })
    expect((await api('PUT', `/api/tool-asks/${id}/state`, { value: ['yes'] })).status).toBe(200)
    expect((await api('GET', `/api/tool-asks/${id}`)).data.page).toContain('saved: ["yes"]')
    expect((await api('POST', `/api/tool-asks/${id}/answer`, { value: { yes: ['a'] } })).status).toBe(200)
    expect((await api('POST', `/api/tool-asks/${id}/answer`, { value: {} })).status).toBe(409)
    const a = await agent()
    expect(a.queued[0].text).toMatch(/^\[Fleet\] The owner answered your tool "swipe"/)
    expect(a.tool_ask.answered).toBe(true)
    await api('DELETE', `/api/queued/${a.queued[0].id}`)
    await api('POST', `/api/tool-asks/${id}/keep`)
    expect((await api('GET', '/api/tools')).data.map((t: any) => t.name)).toEqual(['swipe'])
    expect((await agent()).tool_ask).toBeNull()
  })

  it.skipIf(process.platform !== 'darwin')('takes a photo upload as a JPEG on the Mac and serves it back; refuses non-photos', async () => { // sips is macOS's
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64')
    const up = (body: Buffer) => fetch(`http://127.0.0.1:${port}/api/uploads`, { method: 'POST', headers: { 'X-Fleet-Key': key }, body: new Uint8Array(body) })
    const r = await up(png)
    const { path } = await r.json()
    expect(path).toMatch(/\/uploads\/[\w-]+\.jpg$/)
    const got = await fetch(`http://127.0.0.1:${port}/api/uploads/${path.split('/').pop()}`, { headers: { 'X-Fleet-Key': key } })
    expect(got.headers.get('content-type')).toBe('image/jpeg')
    expect((await up(Buffer.from('not a photo'))).status).toBe(400)
    expect((await fetch(`http://127.0.0.1:${port}/api/uploads/x.jpg`)).status).toBe(401)
  })

  it('keeps any other file as it is, under its own name, and never outside uploads', async () => {
    const up = (name: string) => fetch(`http://127.0.0.1:${port}/api/uploads`, { method: 'POST', body: '%PDF-1.4',
      headers: { 'X-Fleet-Key': key, 'Content-Type': 'application/pdf', 'X-File-Name': encodeURIComponent(name) } }).then(r => r.json())
    const { path } = await up('My Form.pdf')
    expect(path).toMatch(/\/uploads\/[\w-]+-My-Form\.pdf$/)
    expect(readFileSync(path, 'utf8')).toBe('%PDF-1.4')
    expect((await up('../../evil.sh')).path).toMatch(/\/uploads\/[\w-]+-evil\.sh$/)
  })

  it('takes a video too big for memory, and hands out any part of a file, as a phone needs to play one', async () => {
    const big = new Uint8Array(51 * 2 ** 20).fill(7)
    const { path } = await fetch(`http://127.0.0.1:${port}/api/uploads`, { method: 'POST', body: big, headers: { 'X-Fleet-Key': key, 'Content-Type': 'video/mp4', 'X-File-Name': 'clip.mp4' } }).then(r => r.json())
    expect(statSync(path).size).toBe(big.length)
    rmSync(path)
    const part = (range: string) => fetch(`http://127.0.0.1:${port}/api/files/raw?cwd=${encodeURIComponent(process.cwd())}&path=package.json`, { headers: { 'X-Fleet-Key': key, Range: range } })
    const all = readFileSync('package.json', 'utf8'), r = await part('bytes=2-5')
    expect([r.status, r.headers.get('content-range'), await r.text()]).toEqual([206, `bytes 2-5/${all.length}`, all.slice(2, 6)])
    expect(await (await part('bytes=-4')).text()).toBe(all.slice(-4))
    expect((await part(`bytes=${all.length}-`)).status).toBe(416)
  })

  it('reports a crash with its exit code', async () => {
    await api('POST', `/api/agents/${name}/send`, { text: 'crash' })
    const a = await until(agent, a => a?.status === 'crashed')
    expect([a.status, a.exit]).toEqual(['crashed', 'exit 3'])
  })

  it('kills the session; a message still queued for it is kept, not dropped', async () => {
    await api('POST', `/api/agents/${name}/queue`, { text: 'read me later' })
    expect((await api('DELETE', `/api/agents/${name}`)).status).toBe(200)
    expect(await agent()).toBeUndefined()
    await new Promise(r => setTimeout(r, 2500)) // a queue check runs meanwhile
    const [q] = (await api('GET', '/api/queued/left')).data
    expect([q.agent, q.text]).toEqual([name, 'read me later'])
    expect((await api('POST', `/api/queued/${q.id}/send`, {})).status).toBe(404) // its agent is gone: it stays
    expect((await api('GET', '/api/queued/left')).data).toHaveLength(1)
    await api('DELETE', `/api/queued/${q.id}`)
    expect((await api('GET', '/api/queued/left')).data).toEqual([])
  })

  it('an agent started from a note lands in the folder named after its area', async () => {
    expect((await api('POST', '/api/ideas', { text: 'no such area', area: 'Growth' })).status).toBe(400)
    expect((await api('POST', '/api/areas', { name: 'Growth', color: '#30d158' })).status).toBe(200)
    expect((await api('GET', '/api/areas')).data.map((a: any) => a.name)).toEqual(['Growth'])
    const { id } = (await api('POST', '/api/ideas', { text: 'area test', area: 'Growth' })).data
    const started = (await api('POST', `/api/ideas/${id}/start`, { name: `${name}-n`, tool: 'fake', cwd: dir })).data
    const a = (await api('GET', '/api/agents')).data.find((x: any) => x.name === started.name)
    expect(a.folder_id).toBe((await api('GET', '/api/folders')).data.find((f: any) => f.name === 'Growth').id)
    expect((await api('GET', '/api/ideas')).data.find((i: any) => i.id === id).done).toBe(1) // checked off once handed to an agent
    await api('DELETE', `/api/agents/${started.name}`)
  })

  it('gzips JSON over 1 KB only for clients that accept it', async () => {
    await api('POST', '/api/ideas', { text: 'x'.repeat(2000), list: 'Brain Dump' })
    const get = (enc: string) => fetch(`http://127.0.0.1:${port}/api/ideas`, { headers: { 'X-Fleet-Key': key, 'Accept-Encoding': enc } })
    const zipped = await get('gzip, br')
    expect(zipped.headers.get('content-encoding')).toBe('gzip')
    expect((await zipped.json()).some((i: any) => i.text.length === 2000)).toBe(true) // still decodes to the same JSON
    expect((await get('identity')).headers.get('content-encoding')).toBeNull()
  })

  it('signs a browser in with a one-time pairing code, once', async () => {
    const { code } = (await api('POST', '/api/pair')).data
    const open = () => fetch(`http://127.0.0.1:${port}/?pair=${code}`, { redirect: 'manual' })
    const first = await open()
    expect(first.status).toBe(302)
    expect(first.headers.get('set-cookie')).toContain('fleet_key=')
    expect(first.headers.get('location')).toBe('/')
    expect((await open()).headers.get('set-cookie')).toBeNull() // used up: just the public page
  })

  it('adds a project from a folder, works in it, and refuses a bad folder', async () => {
    expect((await api('POST', '/api/projects', { folder: '/no/such/folder' })).status).toBe(400)
    const made = await api('POST', '/api/projects', { folder: dir })
    expect(made.status).toBe(200)
    expect((await api('POST', '/api/projects/current', { id: made.data.id })).status).toBe(200)
    expect((await api('GET', '/api/projects')).data).toMatchObject({ current: made.data.id, projects: [{ folder: dir }] })
    expect((await api('GET', '/api/lists')).data.map((l: any) => l.name)).toContain('Brain Dump') // what existed before joins the first project
    expect((await api('DELETE', `/api/projects/${made.data.id}`)).status).toBe(400) // the one you are in stays
  })

  it('starts an agent for a part at the top of its project, told what it is for, and moves it', async () => {
    const code = join(dir, 'kit'), project = (await api('GET', '/api/projects')).data.current
    mkdirSync(code)
    await api('POST', '/api/areas', { name: 'Tools' })
    const sub = (await api('POST', '/api/subs', { project, name: 'Kit', areas: ['Tools'], folder: code })).data.id
    await api('POST', '/api/projects/current', { sub })
    const n = `${name}-part`, find = async () => (await api('GET', '/api/agents')).data.find((x: any) => x.name === n)
    try {
      expect((await api('POST', '/api/agents', { name: n, tool: 'fake', prompt: 'fix the lid' })).status).toBe(200)
      const a = await find()
      expect(a.cwd).toBe(realpathSync(dir))
      expect(a.place).toBe(`sub:${sub}`)
      const args = execFileSync('ps', ['-ww', '-o', 'args=', '-p', String(a.pid)]).toString()
      expect(args).toContain('fix the lid')
      expect(args).toContain(`The code for Kit is in ${code}`)
      expect((await api('PUT', '/api/agents/place', { keys: [a.key], place: 'sub:999' })).status).toBe(400)
      expect((await api('PUT', '/api/agents/place', { keys: [a.key], place: String(project) })).status).toBe(200)
      await api('POST', '/api/projects/current', { id: project })
      expect(await find()).toMatchObject({ place: String(project), folder_id: null, project: null })
      expect((await api('POST', `/api/agents/${n}/rename`, { to: `${n}2` })).status).toBe(200)
      expect((await api('GET', '/api/agents')).data.find((x: any) => x.name === `${n}2`).place).toBe(String(project))
    } finally { for (const x of [n, `${n}2`]) await api('DELETE', `/api/agents/${x}`) }
  })
})
