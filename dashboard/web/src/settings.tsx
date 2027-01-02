import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, remember, type Provider, type Settings, type Usage } from './api.ts'
import { AREAS } from './areas.ts'
import { UsageMeters } from './components.tsx'
import { spokenAlerts, spokenReplies } from './extras.tsx'

const AI_NAMES: Record<Provider, string> = { claude: 'Claude', codex: 'Codex', cursor: 'Cursor' }

function AiOrder({ s, save }: { s: Settings; save: (p: Partial<Settings>) => void }) {
  const on = s.ai_order, off = (Object.keys(AI_NAMES) as Provider[]).filter(p => !on.includes(p))
  const move = (i: number, by: number) => { const o = [...on]; [o[i], o[i + by]] = [o[i + by], o[i]]; save({ ai_order: o }) }
  const out = (p: Provider) => s.ai_out[p] && `out until ${new Date(s.ai_out[p]!.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
  return (
    <div className="form">
      {[...on, ...off].map((p, i) => (
        <div key={p} className="set-row">
          <label className="check"><input type="checkbox" checked={on.includes(p)} disabled={on.length === 1 && on.includes(p)}
            onChange={e => save({ ai_order: e.target.checked ? [...on, p] : on.filter(x => x !== p) })} /> {on.includes(p) ? `${i + 1}. ` : ''}{AI_NAMES[p]}</label>
          {on.includes(p) && <>
            <button className="btn small" aria-label={`Move ${AI_NAMES[p]} up`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
            <button className="btn small" aria-label={`Move ${AI_NAMES[p]} down`} disabled={i === on.length - 1} onClick={() => move(i, 1)}>↓</button>
          </>}
          {out(p) && <span className="hint" title={s.ai_out[p]!.reason}>{out(p)}</span>}
        </div>
      ))}
    </div>
  )
}

function Section({ title, children, hint, id }: { title: string; children: ReactNode; hint?: ReactNode; id?: string }) {
  return (
    <section className="set-sec" id={id}>
      <h3>{title}</h3>
      {hint && <p className="hint">{hint}</p>}
      <div className="set-body">{children}</div>
    </section>
  )
}

type ToolUpdate = { tool: string; current: string; latest: string; via: 'brew' | 'npm'; name: string }
const LABEL: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', copilot: 'Copilot', cursor: 'Cursor' }
const newer = (u: ToolUpdate) => {
  const [a, b] = [u.current, u.latest].map(v => v.split(/[.-]/).map(n => Number(n) || 0))
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((b[i] ?? 0) !== (a[i] ?? 0)) return (b[i] ?? 0) > (a[i] ?? 0)
  return false
}

/** Agent tool versions, checked once a day on the Mac; Update runs the same upgrade you'd type (brew or npm). */
function Updates({ onError, onLoaded }: { onError: (e: Error) => void; onLoaded: () => void }) {
  const [u, setU] = useState<{ at: number; tools: ToolUpdate[] } | null>(null)
  const [busy, setBusy] = useState('')
  const load = (check = false) => {
    if (check) setBusy('check')
    return api.get<typeof u>(`/api/updates${check ? '?check=1' : ''}`).then(setU).catch(onError).finally(() => setBusy(''))
  }
  useEffect(() => { load().then(() => {}) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (u) onLoaded() }, [!u]) // eslint-disable-line react-hooks/exhaustive-deps
  const update = (t: ToolUpdate) => {
    setBusy(t.tool)
    api.post<typeof u>(`/api/updates/${t.tool}`).then(setU).catch(onError).finally(() => setBusy(''))
  }
  return (
    <Section title="Agent tools" hint="Checked once a day; your phone gets a notification when one is behind. Agents already running keep their version until you start new ones.">
      {!u ? <p className="hint">Loading…</p> : !u.at ? <p className="hint">Not checked yet.</p> : !u.tools.length && <p className="hint">Nothing installed with Homebrew or npm to keep current.</p>}
      {u?.tools.map(t => (
        <div className="set-row" key={t.tool}>
          <span><b>{LABEL[t.tool] ?? t.tool}</b> {t.current}{newer(t) ? <> → <b>{t.latest}</b></> : ' · up to date'}</span>
          {newer(t) && <button className="btn small primary" disabled={!!busy} onClick={() => update(t)}>{busy === t.tool ? 'Updating…' : 'Update'}</button>}
        </div>
      ))}
      <div className="set-row">
        <span className="hint">{u?.at ? `Checked ${new Date(u.at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : ''}</span>
        <button className="btn small" disabled={!!busy} onClick={() => load(true)}>{busy === 'check' ? 'Checking…' : 'Check now'}</button>
      </div>
    </Section>
  )
}

/** The open project's area tags: rename, recolor, remove or add. Notes keep up with a rename; removing one only untags them. */
function AreaEditor() {
  const [name, setName] = useState('')
  const [err, setErr] = useState('')
  const run = (x: Promise<unknown>) => x.then(() => { setErr(''); dispatchEvent(new Event('fleet-areas')) }).catch(e => setErr(e instanceof Error ? e.message : String(e)))
  return (
    <Section title="Areas" hint="Tags for your notes, one set per project.">
      {AREAS.map(a => (
        <div className="set-row" key={a.id}>
          <input type="color" style={{ padding: 2 }} aria-label={`Color of ${a.name}`} value={a.color} onChange={e => run(api.patch(`/api/areas/${a.id}`, { color: e.target.value }))} />
          <input aria-label={`Name of ${a.name}`} defaultValue={a.name} style={{ flex: 1 }} onBlur={e => { if (e.target.value.trim() && e.target.value.trim() !== a.name) run(api.patch(`/api/areas/${a.id}`, { name: e.target.value })) }} />
          <button className="btn small" onClick={() => run(api.del(`/api/areas/${a.id}`))} title="Notes keep their text and lose this tag">Remove</button>
        </div>
      ))}
      <form className="set-row" onSubmit={e => { e.preventDefault(); if (name.trim()) run(api.post('/api/areas', { name }).then(() => setName(''))) }}>
        <input aria-label="New area" placeholder="Add an area" value={name} onChange={e => setName(e.target.value)} style={{ flex: 1 }} />
        <button className="btn small" disabled={!name.trim()}>Add</button>
      </form>
      {err && <div className="hint" role="alert">{err}</div>}
    </Section>
  )
}

/** `section` (#/settings/memory) opens the page scrolled to that section. */
export function SettingsPage({ section, usage, push, onBack, onError }: { section?: string; usage: Usage[]; push: ReactNode; onBack: () => void; onError: (e: Error) => void }) {
  const [s, setS] = useState<Settings | null>(null)
  const [mem, setMem] = useState<string | null>(null)
  const memSaved = useRef<string | null>(null) // what the file holds, so an unchanged blur saves nothing and a failed load can't blank it
  const loadMem = useCallback(() => api.get<{ text: string }>('/api/opti/memory').then(r => { memSaved.current = r.text; setMem(r.text) })
    .catch(() => { setMem(null); setMemFailed(true); onError(new Error("Couldn't load Opti's memory; reload the page")) }), [onError])
  const [memFailed, setMemFailed] = useState(false)
  const [owner, setOwner] = useState('')
  const [cwd, setCwd] = useState('')
  const [docsFolders, setDocsFolders] = useState('')
  const [docsSkip, setDocsSkip] = useState('')
  const [talk, setTalk] = useState(spokenReplies.get())
  const [alerts, setAlerts] = useState(spokenAlerts.get())
  const [saved, setSaved] = useState('')

  useEffect(() => {
    loadMem()
    api.get<Settings>('/api/settings').then(x => { setS(x); setOwner(x.owner); setCwd(x.cwd); setDocsFolders(x.docs_folders.join('\n')); setDocsSkip(x.docs_skip.join('\n')) }).catch(onError)
  }, [onError, loadMem])

  const toSection = () => { if (section) document.getElementById(`set-${section}`)?.scrollIntoView() }
  useEffect(toSection, [section, !s]) // eslint-disable-line react-hooks/exhaustive-deps

  const save = (patch: Partial<Settings>, note = 'Saved') => {
    if (!s) return
    const next = { ...s, ...patch }
    setS(next)
    api.patch('/api/settings', patch).then(() => { setSaved(note); setTimeout(() => setSaved(''), 1500) }).catch(onError)
  }
  // an emptied or out-of-range number field never saves nonsense: blank is ignored, the rest is clamped to the field's range
  const saveMs = (k: 'mac_tap_ms' | 'mac_pause_ms' | 'mac_think_ms' | 'mac_silence_ms' | 'mac_followup_ms', raw: string, min: number, max: number, unit: number) => {
    if (raw.trim() === '' || !s) return
    const v = Math.round(Math.min(max, Math.max(min, Number(raw))) * unit)
    if (Number.isFinite(v) && v !== s[k]) save({ [k]: v })
  }
  if (!s) return <main className="det settings"><div className="empty">Loading…</div></main>

  return (
    <main className="det settings">
      <header className="dh">
        <button className="back" onClick={onBack} aria-label="Back">‹</button>
        <div className="dh-text"><div className="t">Settings</div></div>
        {saved && <span className="chip ok">{saved}</span>}
      </header>
      <div className="set-scroll">
        <Updates onError={onError} onLoaded={toSection} />{/* its rows arrive late and push the rest down */}
        <Section title="Your name" hint="What Opti calls you; takes effect when Fleet restarts. Leave it empty to use the name on your Mac account.">
          <form className="form-row" onSubmit={e => { e.preventDefault(); save({ owner }) }}>
            <label>Your name<input value={owner} maxLength={60} onChange={e => setOwner(e.target.value)} /></label>
            <button className="btn" type="submit" disabled={owner === s.owner}>Save</button>
          </form>
        </Section>

        <Section title="Home place" hint="The city Opti gives the weather for when you don't name one, such as “Columbus, Ohio”. Only the city and its rough coordinates go to the weather service, open-meteo.com.">
          <div className="form-row">
            <label>City, state<input key={s.home_place} defaultValue={s.home_place} maxLength={100} onBlur={e => { if (e.target.value.trim() !== s.home_place) save({ home_place: e.target.value.trim() }) }} /></label>
          </div>
        </Section>

        <Section title="Opti out loud" hint="Her voice is made on your Mac and played on whichever device you're using.">
          <div className="set-row">
            <label className="check"><input type="checkbox" checked={talk} onChange={e => { setTalk(e.target.checked); spokenReplies.set(e.target.checked) }} />Speak replies</label>
            <label className="check"><input type="checkbox" checked={alerts} onChange={e => { setAlerts(e.target.checked); spokenAlerts.set(e.target.checked) }} />Speak alerts</label>
          </div>
        </Section>

        <Section title="Opti on Mac" hint={<>Hold ⌃⌥Space to talk, tap it or say “Hey Opti” for a conversation (<code>fleet mac app install</code>). She listens for the phrase on your Mac and sends nothing until she hears it; mute her from the menu bar. Pause: silence that ends your turn. Thinking: extra wait when you trail off on a word like “and” or “so”. Ceiling: send anyway after this long. Follow-up: after “Hey Opti” and after each answer, how long you have to start talking without saying it again; she answers only if it is for her. Reading out loud, on any device: your message to an agent before you say “send”, and what each agent in Flow needs; off, they are only on screen and “read it” reads one.</>}>
          <div className="set-row">
            <label className="check"><input type="checkbox" checked={s.mac_wake} onChange={e => save({ mac_wake: e.target.checked })} />Listen for “Hey Opti”</label>
            <label className="check"><input type="checkbox" checked={s.mac_read} onChange={e => save({ mac_read: e.target.checked })} />Read drafts and waiting agents out loud</label>
          </div>
          <div className="form-row">
            <label>Tap (ms)<input type="number" min={100} max={1000} step={50} key={s.mac_tap_ms} defaultValue={s.mac_tap_ms} onBlur={e => saveMs('mac_tap_ms', e.target.value, 100, 1000, 1)} /></label>
            <label>Pause (s)<input type="number" min={0.5} max={10} step={0.5} key={s.mac_pause_ms} defaultValue={s.mac_pause_ms / 1000} onBlur={e => saveMs('mac_pause_ms', e.target.value, 0.5, 10, 1000)} /></label>
            <label>Thinking (s)<input type="number" min={0} max={30} step={1} key={s.mac_think_ms} defaultValue={s.mac_think_ms / 1000} onBlur={e => saveMs('mac_think_ms', e.target.value, 0, 30, 1000)} /></label>
            <label>Ceiling (s)<input type="number" min={2} max={60} step={1} key={s.mac_silence_ms} defaultValue={s.mac_silence_ms / 1000} onBlur={e => saveMs('mac_silence_ms', e.target.value, 2, 60, 1000)} /></label>
            <label>Follow-up (s)<input type="number" min={2} max={60} step={1} key={s.mac_followup_ms} defaultValue={s.mac_followup_ms / 1000} onBlur={e => saveMs('mac_followup_ms', e.target.value, 2, 60, 1000)} /></label>
          </div>
        </Section>

        <Section title="Hey Siri" hint="A shortcut called Opti (its name on the phone): say “Hey Siri, Opti”, then talk to Opti. Siri reads the answer and listens again until you stop talking. It holds your access key, so keep it to yourself. Tailscale must be on. An older Jarvis shortcut keeps working.">
          <div className="set-row">
            <a className="btn primary" href="/api/siri/shortcut" download>Add the Siri shortcut</a>
          </div>
        </Section>

        <Section title="Share to Fleet" hint="A share-sheet shortcut: in Instagram, TikTok, Safari or any app, tap Share → Save to Fleet and the link lands in Shared. Run on its own, it saves your clipboard. It goes through a Fleet Inbox list in Reminders, so it works offline or with the Mac asleep: Fleet picks it up once the Mac is awake.">
          <div className="set-row">
            <a className="btn primary" href="/api/share/shortcut" download="Save to Fleet.shortcut">Add the Save to Fleet shortcut</a>
          </div>
        </Section>

        <MacAccess />

        <Section id="set-memory" title="Opti's memory" hint={<>What Opti keeps between conversations, in sections. Say “remember…” or “forget…” to it, or edit here. Agents read the same file with <code>fleet memory</code>.</>}>
          <textarea className="memory" rows={12} value={mem ?? ''} placeholder={memFailed ? "Couldn't load; reload the page" : mem === null ? 'Loading…' : 'Nothing yet.'} spellCheck={false} disabled={mem === null}
            onChange={e => setMem(e.target.value)}
            onBlur={e => {
              if (memSaved.current === null || e.target.value === memSaved.current) return // never loaded: nothing safe to save over
              const text = e.target.value
              api.put('/api/opti/memory', { text, base: memSaved.current }).then(() => { memSaved.current = text; setSaved('Saved'); setTimeout(() => setSaved(''), 1500) })
                .catch(e => { onError(e); if (e.status === 409) memSaved.current = null }) // stale: keep the text on screen; the next blur can't save over the newer file until a reload
            }} />
        </Section>

        <Section title="AI order" hint="Who answers Opti, Team, shared links and the other smart features, top first. When one is out of usage, logged out or not installed, the next one answers until it's back. Coding agents keep their own tool and pick up again when their limit resets.">
          <AiOrder s={s} save={save} />
        </Section>

        <Section title="Smart features model" hint="Used by Opti, Improve prompt, Suggest model and Brain Dump sorting. It runs on your Claude subscription.">
          <div className="seg" role="radiogroup">
            {([['sonnet', 'Sonnet (recommended)'], ['haiku', 'Haiku (cheapest)'], ['opus', 'Opus (strongest)']] as const).map(([v, label]) => (
              <button key={v} role="radio" aria-checked={s.ai_model === v} className={s.ai_model === v ? 'on' : ''} onClick={() => save({ ai_model: v })}>{label}</button>
            ))}
          </div>
        </Section>

        <Section title="New agents" hint="Where agents started from the dashboard run, unless you pick another folder.">
          <form className="form-row" onSubmit={e => { e.preventDefault(); save({ cwd }) }}>
            <label>Default folder<input value={cwd} onChange={e => setCwd(e.target.value)} placeholder="/Users/you/project" /></label>
            <button className="btn" type="submit" disabled={cwd === s.cwd}>Save</button>
          </form>
        </Section>

        <AreaEditor />

        <Section title="Docs folders" hint={<>Folders of notes for the Docs tab, one per line. Notes in a <code>plans/pending/</code> folder show under Plans.</>}>
          <form className="form" onSubmit={e => { e.preventDefault(); save({ docs_folders: docsFolders.split('\n').map(l => l.trim()).filter(Boolean), docs_skip: docsSkip.split('\n').map(l => l.trim()).filter(Boolean), docs_missing: [] }) }}>
            <label>Folders<textarea rows={3} value={docsFolders} onChange={e => setDocsFolders(e.target.value)} placeholder="/Users/you/project" /></label>
            {s.docs_missing.length > 0 && <p className="hint warn">Missing now, so left out: {s.docs_missing.join(', ')}</p>}
            <label>Leave out (folder names, or paths inside a folder)<textarea rows={3} value={docsSkip} onChange={e => setDocsSkip(e.target.value)} placeholder={'archive\nold/drafts'} /></label>
            <button className="btn" type="submit" disabled={docsFolders === s.docs_folders.join('\n') && docsSkip === s.docs_skip.join('\n')}>Save</button>
          </form>
        </Section>

        <Section title="Notifications">
          <div className="set-row">
            {push ?? <span className="hint">On for this device.</span>}
            <button className="btn" onClick={() => api.post('/api/push/test').then(() => setSaved('Sent')).catch(onError)}>Send a test notification</button>
          </div>
        </Section>

        <Section title="Usage">
          <UsageMeters usage={usage} />
        </Section>
      </div>
    </main>
  )
}

const ABILITIES: [string, string, string][] = [
  ['calendar', 'Calendar', '“What’s on tomorrow?”, and events you approve'],
  ['reminders', 'Reminders', '“What reminders do I have?”, and ones you approve'],
  ['music', 'Spotify', 'Play, pause, skip, what’s playing, volume'],
  ['apps', 'Apps and windows', 'Open apps, snap windows left/right (also needs Accessibility)'],
  ['screen', 'Your screen', '“What’s on my screen?” (Screen Recording)'],
]

/** Each check runs from the dashboard itself, so the macOS prompt that appears gives Opti the access. */
function MacAccess() {
  const [state, setState] = useState<Record<string, { ok: boolean; detail: string } | 'busy'>>({})
  const check = async (what: string) => {
    setState(s => ({ ...s, [what]: 'busy' }))
    const r = await api.post<{ ok: boolean; detail: string }>('/api/mac/check', { what }).catch(e => ({ ok: false, detail: (e as Error).message }))
    setState(s => ({ ...s, [what]: r }))
  }
  const all = async () => { for (const [what] of ABILITIES) await check(what) }
  return (
    <Section title="Mac access" hint="Opti can use these on your Mac, from your phone too. Run the checks while you're at the Mac: each one asks macOS once, and you click Allow. Email drafts use Mail the same way.">
      {ABILITIES.map(([what, label, desc]) => {
        const st = state[what]
        return (
          <div className="access" key={what}>
            <div className="access-text"><b>{label}</b><span>{desc}</span>
              {st && st !== 'busy' && <span className={st.ok ? 'ok' : 'bad'}>{st.ok ? '✓ Working' : st.detail}</span>}
            </div>
            <button className="btn small" onClick={() => check(what)} disabled={st === 'busy'}>{st === 'busy' ? 'Checking…' : 'Check'}</button>
          </div>
        )
      })}
      <div className="set-row"><button className="btn primary" onClick={all}>Set up all</button></div>
    </Section>
  )
}
