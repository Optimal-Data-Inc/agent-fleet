import { StrictMode, useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { api, onOffline, remember, takes, Unauthorized, usePoll, type Conversation, type Folder, type Idea, type LeftMessage, type List, type LiveAgent, type OptiLive, type Paused, type Profile, type Role, type Spot, type Usage } from './api.ts'
import { AgentList, AgentView, PausedList } from './agents.tsx'
import { KeptTools } from './tools.tsx'
import {
  BackTo, BulbIcon, CheckIcon, ClockIcon, COLORS, Confirm, CustomForm, DocIcon, DotsIcon, FlowIcon, FolderIcon, GearIcon, InterviewForm, isPhone, MenuHost, MicIcon, PullToRefresh, NameDialog, NewAgentButton, openMenu, ORDER, PauseUntil, SearchIcon, Sidebar, SparkIcon, StackIcon, TeamIcon, TermIcon, WandIcon,
  type MenuItem, type StartFields,
} from './components.tsx'
import { ConversationView, HistoryPane, Palette, speak, spokenAlerts } from './extras.tsx'
import { Opti } from './opti.tsx'
import { Hud } from './hud.tsx'
import { AREAS, areasFor, loadAreas, notePrompt } from './areas.ts'
import { AllNotesPane, ChecklistsPane, IdeaDetail, IdeasHome, IdeasPane, ImportNotes, PRIORITY, PriorityPane, QuickCapture, SortMode, everyOpen, showEvery } from './ideas.tsx'
import { DOC_VIEWS, docHash, DocsMap, DocsPane, NoteView, type DocView } from './docs.tsx'
import { flowQueue, turnKey } from './groups.ts'
import { badgeLabel, TABS, tabFor, type Tab } from './nav.ts'
import { SettingsPage } from './settings.tsx'
import { RoleView, ShareView, TeamPane } from './team.tsx'
import { FullTerminal, SHELL } from './terminal.tsx'
import './styles.css'

// #/ · #/flow (turns Flow on) · #/folder/ID · #/agent/NAME (what pushes open) · #/paused · #/ideas[/LIST] · #/idea/ID · #/checklists · #/team[/NAME] · #/history[/TOOL/ID] · #/docs/VIEW[/PATH] · #/more · #/tools · #/settings[/memory]
type View = 'all' | 'folder' | 'agent' | 'paused' | 'ideas' | 'idea' | 'history' | 'more' | 'opti' | 'settings' | 'prioritized' | 'everything' | 'checklists' | 'team' | 'docs' | 'tools'
const parseRoute = () => {
  const [, view = '', a = '', b = ''] = location.hash.split('/')
  const v = view === 'jarvis' ? 'opti' : view // old links and the Siri shortcut still say #/jarvis
  const views: View[] = ['folder', 'agent', 'paused', 'ideas', 'idea', 'history', 'more', 'opti', 'settings', 'prioritized', 'everything', 'checklists', 'team', 'docs', 'tools']
  return { view: (views.includes(v as View) ? v : 'all') as View, a: decodeURIComponent(a), b: decodeURIComponent(b) }
}
const go = (hash: string) => (location.hash = hash)
const enc = encodeURIComponent
const FLOW_ON = 'Flow is on: each agent that needs you or is done opens on its own.'

type Modal =
  | { kind: 'custom'; initial?: Partial<StartFields>; title?: string; ideaId?: number }
  | { kind: 'interview'; topic?: string; ideaId?: number }
  | { kind: 'name'; title: string; initial?: string; color?: string; action?: string; placeholder?: string; maxLength?: number; submit: (name: string, color: string) => void }
  | { kind: 'confirm'; title: string; text: string; action: string; yes: () => void }
  | { kind: 'capture' } | { kind: 'import' } | { kind: 'sort' } | { kind: 'palette' } | { kind: 'pause'; name: string }
  | null

function App() {
  const [route, setRoute] = useState(parseRoute)
  const [locked, setLocked] = useState(false)
  const [toast, setToast] = useState('')
  const [modal, setModal] = useState<Modal>(null)
  const [terminal, setTerminal] = useState('')
  const [optiOpen, setOptiOpen] = useState(false)
  const [profiles, setProfiles] = useState<Profile[]>([])
  const [historyQ, setHistoryQ] = useState('')
  const [history, setHistory] = useState<Conversation[] | null>(null)
  const [sorting, setSorting] = useState(false)
  const lastListRoute = useRef('#/')

  const [offline, setOffline] = useState<{ off: boolean; pending: number }>({ off: false, pending: 0 })
  useEffect(() => onOffline((off, pending) => setOffline({ off, pending })), [])
  // while offline, polling errors are expected; the banner says so once instead of a toast every 2 s
  const fail = useCallback((e: Error) => (e instanceof Unauthorized ? setLocked(true) : /isn't reachable/.test(e.message) && document.querySelector('.offline-bar') ? null : setToast(e.message)), [])
  const agents = usePoll<LiveAgent[]>('/api/agents', 2000, fail)
  const optiLive = usePoll<OptiLive>('/api/opti/live', 2000, fail)
  const paused = usePoll<Paused[]>('/api/paused', 5000, fail)
  const left = usePoll<LeftMessage[]>('/api/queued/left', 5000, fail)
  const folders = usePoll<Folder[]>('/api/folders', 15000, fail)
  const lists = usePoll<List[]>('/api/lists', 5000, fail)
  const usage = usePoll<Usage[]>('/api/usage', 30000, fail)
  const team = usePoll<Role[]>('/api/roles', route.view === 'team' ? 3000 : 20000, fail)
  const loadProfiles = useCallback(() => api.get<Profile[]>('/api/profiles').then(setProfiles).catch(fail), [fail])

  const allLists = lists.data ?? []
  const all = [...(agents.data ?? [])].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status))
  const folderList = folders.data ?? []

  // which Ideas list is on screen: the route's, or the open idea's
  const [ideaItem, setIdeaItem] = useState<Idea | null>(null)
  const currentListName = route.view === 'ideas' ? route.a : route.view === 'idea' ? ideaItem?.list ?? '' : ''
  // an idea opened from Prioritized or All notes keeps that view beside it
  const from = (v: string) => route.view === v || (route.view === 'idea' && remember.get('ideaFrom') === v)
  const fromPriority = from('prioritized')
  const fromEverything = from('everything')
  const ideas = usePoll<Idea[]>(fromPriority ? '/api/ideas?priority=1' : fromEverything ? '/api/ideas?open=1' : `/api/ideas?list=${enc(currentListName || '-')}`,
    currentListName || fromPriority || fromEverything ? 4000 : 3_600_000, fail)
  useEffect(() => {
    if (route.view !== 'idea') return setIdeaItem(null)
    const found = ideas.data?.find(i => i.id === Number(route.a))
    if (found) setIdeaItem(found)
    else api.get<Idea[]>('/api/ideas').then(xs => setIdeaItem(xs.find(i => i.id === Number(route.a)) ?? null)).catch(fail)
  }, [route.view, route.a, ideas.data]) // eslint-disable-line react-hooks/exhaustive-deps
  // the checklists overview, or a checklist (or one of its steps), is on screen
  const listShown = allLists.find(l => l.name === currentListName)
  const onChecklist = route.view === 'checklists' || listShown?.kind === 'checklist'
  const phone = isPhone()
  useEffect(() => { if (listShown && !onChecklist) remember.set('lastList', listShown.name) }, [listShown, onChecklist])
  useEffect(() => { // #/ideas is the phone's Ideas home; a wide window has the sidebar, so it opens the last list
    if (route.view === 'ideas' && !route.a && !phone && lists.data) location.replace(`#/ideas/${enc(lists.data.find(l => l.name === remember.get('lastList'))?.name ?? 'Brain Dump')}`)
  }, [route, phone, lists.data])

  const talkN = useRef(/^#\/(opti|jarvis)\/talk/.test(location.hash) ? 1 : 0) // bumps on every #/opti/talk, so Siri can start a second conversation
  useEffect(() => {
    const on = () => {
      const r = parseRoute()
      if (r.view === 'opti' && r.a === 'talk') talkN.current++
      setRoute(r)
      if (['all', 'folder', 'paused', 'history', 'ideas', 'prioritized', 'everything', 'checklists', 'tools'].includes(r.view) || (r.view === 'team' && !r.a) || (r.view === 'docs' && !r.b)) lastListRoute.current = location.hash || '#/'
      if (r.view === 'ideas' || r.view === 'prioritized' || r.view === 'everything') remember.set('ideaFrom', r.view)
    }
    addEventListener('hashchange', on)
    loadProfiles()
    return () => removeEventListener('hashchange', on)
  }, [loadProfiles])

  // history: on the History screen, and for a folder's past conversations
  const folderId = route.view === 'folder' ? Number(route.a) : null
  useEffect(() => {
    if (route.view !== 'history' && folderId === null) return
    const t = setTimeout(() => api.get<Conversation[]>(`/api/history?q=${enc(historyQ)}`).then(setHistory).catch(fail), historyQ ? 200 : 0)
    return () => clearTimeout(t)
  }, [route.view, folderId, historyQ, fail])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 5000)
    return () => clearTimeout(t)
  }, [toast])

  const needs = all.filter(a => a.status === 'needs_you').length
  // where a note can be moved: every project and its parts
  const [spots, setSpots] = useState<Spot[]>([])
  const [projects, setProjects] = useState<Projects | null>(null)
  useEffect(() => { 
    api.get<Projects>('/api/projects').then(p => {
      setProjects(p)
      const xs = p.projects.flatMap(x => [
        { key: `${x.id}`, name: x.name, label: x.name, to: { project: x.id }, areas: null, open: x.id === p.current, color: x.color },
        ...p.subs.filter(s => s.project_id === x.id).map(s => ({ key: `sub:${s.id}`, name: s.name, label: `\u2003${s.name}`, to: { sub: s.id }, areas: s.areas, open: x.id === p.current, color: s.color })),
      ])
      showEvery(p.all ? xs : [])
      setSpots(xs)
    }).catch(() => {})
  }, [])
  const spotOf = (i: Idea) => i.place ?? (spots.find(s => s.open && s.areas?.includes(i.area ?? '')) ?? spots.find(s => s.open && !s.areas))?.key ?? ''
  const moveNote = (i: Idea, s: Spot, after?: () => void) => act(api.post('/api/ideas/move', { ids: [i.id], ...s.to }), () => { setToast(`Moved to ${s.name}`); after?.() })
  // the open project's area tags, read once (switching project reloads the page) and again when Settings edits them
  const [, setAreasAt] = useState(0)
  useEffect(() => {
    const load = () => api.get<typeof AREAS>('/api/areas').then(xs => { loadAreas(xs); setAreasAt(Date.now()) }).catch(() => {})
    load()
    addEventListener('fleet-areas', load)
    return () => removeEventListener('fleet-areas', load)
  }, [])
  // Flow: while it is on, an agent that needs you or is done opens on its own, and the next one once you have answered or skipped it
  const [flow, setFlow] = useState(false)
  const [skipped, setSkipped] = useState(new Set<string>())
  const queue = flow ? flowQueue(all, skipped) : []
  const inFlow = (name: string) => queue.some(a => a.name === name)
  useEffect(() => {
    if (location.hash !== '#/flow') return
    setFlow(true); setSkipped(new Set()); setToast(FLOW_ON)
    location.replace('#/') // so going back doesn't turn it on again
  }, [route])
  const toggleFlow = () => { setFlow(!flow); setSkipped(new Set()); setToast(flow ? 'Flow is off.' : FLOW_ON) }
  useEffect(() => {
    if (queue.length && !(route.view === 'agent' && inFlow(route.a))) go(`#/agent/${enc(queue[0].name)}`)
  }, [queue, route])
  const teamQuestions = (team.data ?? []).reduce((n, r) => n + r.questions, 0)
  useEffect(() => {
    document.title = needs ? `(${needs}) Fleet` : 'Fleet'
    ;(navigator as any).setAppBadge?.(needs).catch?.(() => {})
  }, [needs])

  // spoken alerts (Opti setting): say it when an agent starts needing you, finishes or crashes
  const prevStatus = useRef(new Map<string, string>())
  useEffect(() => {
    if (!agents.data) return
    const prev = prevStatus.current
    if (prev.size && spokenAlerts.get()) {
      for (const a of agents.data) {
        const before = prev.get(a.name)
        if (before && before !== a.status && ['needs_you', 'done', 'crashed'].includes(a.status))
          speak(`${a.name.replace(/[-_.]/g, ' ')} ${a.status === 'needs_you' ? 'needs you' : a.status === 'done' ? 'is done' : 'crashed'}`)
      }
    }
    prevStatus.current = new Map(agents.data.map(a => [a.name, a.status]))
  }, [agents.data])

  const refreshAll = () => { agents.refresh(); paused.refresh(); folders.refresh(); lists.refresh(); ideas.refresh() }
  const act = (p: Promise<unknown>, after?: () => void) => p.then(() => { refreshAll(); after?.() }).catch(fail)
  const openAgent = (name: string) => go(`#/agent/${enc(name)}`)

  const startAgent = (p?: Profile) => act(api.post<{ name: string }>('/api/agents', {
    ...(p ? { profile: p.name } : {}), folder_id: folderId ?? undefined,
  }).then(({ name }) => openAgent(name)))

  const send = (name: string) => (body: { text?: string; key?: string }) =>
    api.post<void>(`/api/agents/${enc(name)}/send`, body).then(() => { agents.refresh() }).catch(e => { fail(e); throw e })

  // ---------- menus ----------
  const folderItems = (key: string, current: number | null, after?: () => void): MenuItem[] => [
    ...folderList.map(f => ({ label: f.name, swatch: f.color, checked: f.id === current, onClick: () => act(api.put('/api/placements', { key, folder_id: f.id }), after) })),
    ...(folderList.length ? ['sep' as const] : []),
    { label: 'New folder…', onClick: () => newFolder(id => act(api.put('/api/placements', { key, folder_id: id }), after)) },
    ...(current !== null ? [{ label: 'Remove from folder', onClick: () => act(api.put('/api/placements', { key, folder_id: null }), after) }] : []),
  ]

  const projectItems = (list: LiveAgent[], after?: () => void): MenuItem[] => spots.map(s => ({ label: s.label, swatch: s.color, checked: list.every(a => a.place === s.key),
    onClick: () => act(api.put('/api/agents/place', { keys: list.map(a => a.key), place: s.key }), () => { setToast(`Moved to ${s.name}`); after?.() }) }))

  const agentMenu = (a: LiveAgent, x: number, y: number) => openMenu(x, y, [
    { label: 'Open', onClick: () => openAgent(a.name) },
    ...(a.controllable ? [{ label: 'Full terminal', onClick: () => setTerminal(a.name) }] : []),
    ...(a.controllable && a.pid !== null ? [{ label: 'Rename…', onClick: () => setModal({ kind: 'name', title: `Rename ${a.name}`, initial: a.name, action: 'Rename',
      submit: (to: string) => { setModal(null); act(api.post<{ name: string }>(`/api/agents/${enc(a.name)}/rename`, { to }).then(r => { if (route.a === a.name) openAgent(r.name) })) } }) }] : []),
    ...(!a.controllable && a.pid !== null && a.session_id ? [{ label: 'Add to Fleet…', onClick: () => adopt(a) }] : []),
    ...(spots.length > 1 ? [{ label: 'Move to project', items: projectItems([a]) }] : []),
    { label: 'Move to folder', items: folderItems(a.key, a.folder_id) },
    ...(a.controllable && a.pid !== null && a.session_id ? [
      { label: 'Pause', onClick: () => act(api.post(`/api/agents/${enc(a.name)}/pause`)) },
      { label: 'Pause until…', onClick: () => setModal({ kind: 'pause', name: a.name }) },
    ] : []),
    ...(!a.controllable && a.pid !== null ? ['sep' as const, { label: 'Stop…', danger: true, onClick: () => setModal({
      kind: 'confirm', title: `Stop ${a.name}?`, action: 'Stop',
      text: 'This stops the agent running in your terminal window. Its conversation is saved, so you can resume it later from History.',
      yes: () => act(api.del(`/api/agents/${enc(a.name)}`), () => route.a === a.name && go(lastListRoute.current)),
    }) }] : []),
    ...(a.controllable ? ['sep' as const, { label: a.pid === null ? 'Close session' : 'Kill…', danger: true, onClick: () => setModal({
      kind: 'confirm', title: `Kill ${a.name}?`, action: 'Kill', text: 'This stops the agent and closes its session. Pause instead if you want to come back to the conversation.',
      yes: () => act(api.del(`/api/agents/${enc(a.name)}`), () => route.a === a.name && go(lastListRoute.current)),
    }) }] : []),
  ], a.name)

  // one at a time: each call waits for fleet to finish and the list to refresh
  const eachAgent = (list: LiveAgent[], path: (a: LiveAgent) => Promise<unknown>) => list.reduce((p, a) => p.then(() => path(a)), Promise.resolve<unknown>(null))
  const bulk = (action: 'kill' | 'pause', list: LiveAgent[], done: () => void) => {
    const leave = () => { done(); if (list.some(a => a.name === route.a)) go(lastListRoute.current) }
    if (action === 'pause') return act(eachAgent(list.filter(a => a.controllable && a.pid !== null && a.session_id), a => api.post(`/api/agents/${enc(a.name)}/pause`)), done)
    setModal({
      kind: 'confirm', title: `Kill ${list.length} agent${list.length === 1 ? '' : 's'}?`, action: `Kill ${list.length}`,
      text: `${list.map(a => a.name).join(', ')}. This stops them and closes their sessions. Pause instead if you want to come back to the conversations.`,
      yes: () => act(eachAgent(list, a => api.del(`/api/agents/${enc(a.name)}`)), leave),
    })
  }

  const adopt = (a: LiveAgent) => setModal({
    kind: 'confirm', title: `Add ${a.name} to Fleet?`, action: 'Add to Fleet',
    text: `${a.status === 'working' ? 'It is in the middle of something, so this interrupts it. ' : ''}The agent in your terminal window stops, and the same conversation continues inside Fleet, where you can answer it from your phone. Its terminal window will say it exited.`,
    yes: () => act(api.post<{ name: string }>(`/api/agents/${enc(a.name)}/adopt`, { force: a.status === 'working' }).then(r => openAgent(r.name))),
  })

  const conversationMenu = (c: Conversation, x: number, y: number) => openMenu(x, y, [
    ...(c.running ? [{ label: `Open ${c.running}`, onClick: () => openAgent(c.running!) }] : [{ label: 'Resume', onClick: () => resume(c) }]),
    { label: 'Move to folder', items: folderItems(c.key, c.folder_id, () => api.get<Conversation[]>(`/api/history?q=${enc(historyQ)}`).then(setHistory)) },
  ], c.title || 'Conversation')

  const resume = (c: Conversation) => act(api.post<{ name: string }>('/api/history/resume', c).then(r => {
    if (c.folder_id !== null) api.put('/api/placements', { key: `name:${r.name}`, folder_id: c.folder_id })
    openAgent(r.name)
  }))

  const newFolder = (then?: (id: number) => void) => setModal({ kind: 'name', title: 'New folder', color: COLORS[6], action: 'Create', submit: (name, color) => {
    setModal(null)
    act(api.post<{ id: number }>('/api/folders', { name, color }).then(r => then?.(r.id)))
  } })

  const folderEdits = (f: Folder): MenuItem[] => [
    { label: 'Rename…', onClick: () => setModal({ kind: 'name', title: 'Rename folder', initial: f.name, color: f.color, submit: (name, color) => { setModal(null); act(api.patch(`/api/folders/${f.id}`, { name, color })) } }) },
    { label: 'Color', items: COLORS.map(c => ({ label: c === f.color ? 'Current' : ' ', swatch: c, checked: c === f.color, onClick: () => act(api.patch(`/api/folders/${f.id}`, { color: c })) })) },
    'sep',
    { label: 'Delete folder…', danger: true, onClick: () => setModal({ kind: 'confirm', title: `Delete ${f.name}?`, action: 'Delete', text: 'Its agents and conversations go back to All. Nothing else changes.',
      yes: () => act(api.del(`/api/folders/${f.id}`), () => route.view === 'folder' && Number(route.a) === f.id && go('#/')) }) },
  ]
  const folderMenu = (f: Folder, x: number, y: number) => openMenu(x, y, folderEdits(f), f.name)

  const newList = () => setModal({ kind: 'name', title: 'New list', color: COLORS[6], action: 'Create', submit: (name, color) => { setModal(null); act(api.post('/api/lists', { name, color }), () => go(`#/ideas/${enc(name)}`)) } })
  const newChecklist = () => setModal({ kind: 'name', title: 'New checklist', color: COLORS[6], action: 'Create', submit: (name, color) => { setModal(null); act(api.post('/api/lists', { name, color, kind: 'checklist' }), () => go(`#/ideas/${enc(name)}`)) } })
  const pinned = (l: List) => l.name === 'Brain Dump'
  const listMenu = (l: List, x: number, y: number) => openMenu(x, y, [
    ...(!pinned(l) ? [{ label: 'Rename…', onClick: () => setModal({ kind: 'name', title: 'Rename list', initial: l.name, color: l.color, submit: (name: string, color: string) => {
      setModal(null)
      act(api.patch(`/api/lists/${l.id}`, { name, color }), () => route.view === 'ideas' && route.a === l.name && go(`#/ideas/${enc(name)}`))
    } }) }] : []),
    { label: 'Color', items: COLORS.map(c => ({ label: c === l.color ? 'Current' : ' ', swatch: c, checked: c === l.color, onClick: () => act(api.patch(`/api/lists/${l.id}`, { color: c })) })) },
    ...(!pinned(l) ? [
      { label: l.kind === 'checklist' ? 'Make it an ideas list' : 'Make it a checklist', onClick: () => act(api.patch(`/api/lists/${l.id}`, { kind: l.kind === 'checklist' ? 'ideas' : 'checklist' })) },
      ...(l.kind !== 'checklist' ? [{ label: l.kind === 'reports' ? 'Back to an ideas list' : 'Make it a reports list (out of All notes)', onClick: () => act(api.patch(`/api/lists/${l.id}`, { kind: l.kind === 'reports' ? 'ideas' : 'reports' })) }] : []),
      { label: l.section ? 'Move out of More' : 'Move to More', onClick: () => act(api.patch(`/api/lists/${l.id}`, { section: l.section ? null : 'More' })) },
    ] : []),
    ...(l.kind === 'checklist' && l.open > 0 ? [{ label: `Check off all ${l.open}`, onClick: () => act(api.post(`/api/lists/${l.id}/check-all`)) }] : []),
    { label: 'Import from Apple Notes…', onClick: () => setModal({ kind: 'import' }) },
    ...(!pinned(l) ? ['sep' as const, { label: l.kind === 'checklist' ? 'Delete checklist…' : 'Delete list…', danger: true, onClick: () => setModal({ kind: 'confirm', title: `Delete ${l.name}?`, action: 'Delete',
      text: l.kind === 'checklist' ? `All ${l.open + l.done} steps go with it.` : `Open items move to Brain Dump; the ${l.done} done item${l.done === 1 ? '' : 's'} go with the list.`,
      yes: () => act(api.del(`/api/lists/${l.id}`), () => go(l.kind === 'checklist' ? '#/checklists' : '#/ideas/Brain%20Dump')) }) }] : []),
  ], l.name)

  // Send to agent queues the idea for one of these: it goes out when that agent finishes its turn
  const liveAgents = (agents.data ?? []).filter(a => a.controllable && a.pid !== null)
  // a list passes its own Copy items (so its Undo covers Copy & check off); other views get these
  const ideaMenu = (i: Idea, x: number, y: number, top: MenuItem[] = [
    { label: 'Copy', onClick: () => act(navigator.clipboard.writeText(i.text), () => setToast('Copied')) },
    ...(i.done ? [] : [{ label: 'Copy & check off', onClick: () => act(navigator.clipboard.writeText(i.text).then(() => api.patch(`/api/ideas/${i.id}`, { done: true }))) }]),
  ]) => openMenu(x, y, [
    ...top,
    { label: i.done ? 'Mark not done' : 'Mark done', onClick: () => act(api.patch(`/api/ideas/${i.id}`, { done: !i.done })) },
    { label: 'Priority', items: [3, 2, 1, 0].map(p => ({ label: PRIORITY[p], checked: i.priority === p, onClick: () => act(api.patch(`/api/ideas/${i.id}`, { priority: p })) })) },
    { label: 'Area', items: [...areasFor(i).map(a => ({ label: a.name, swatch: a.color, checked: i.area === a.name, onClick: () => act(api.patch(`/api/ideas/${i.id}`, { area: a.name })) })),
      { label: 'None', checked: !i.area, onClick: () => act(api.patch(`/api/ideas/${i.id}`, { area: null })) }] },
    ...(spots.length > 1 ? [{ label: 'Move to project', items: spots.map(s => ({ label: s.label, checked: s.key === spotOf(i), onClick: () => moveNote(i, s) })) }] : []),
    { label: 'Move to', items: allLists.filter(l => l.name !== i.list && takes(l, i)).map(l => ({ label: l.name, swatch: l.color, onClick: () => act(api.patch(`/api/ideas/${i.id}`, { list: l.name })) })) },
    ...(i.done ? [] : [{ label: 'Send to agent', items: liveAgents.length ? liveAgents.map(a => ({
      label: a.name, onClick: () => act(api.post(`/api/ideas/${i.id}/send`, { agent: a.name }), () => setToast(`Queued for ${a.name}, checked off`)),
    })) : [{ label: 'No agents running', disabled: true }] }]),
    { label: 'Start an agent on this', onClick: () => startFromIdea(i) },
    { label: 'Interview me about it', onClick: () => setModal({ kind: 'interview', topic: notePrompt(i), ideaId: i.id }) },
    'sep',
    { label: 'Delete', danger: true, onClick: () => act(api.del(`/api/ideas/${i.id}`)) },
  ], i.text.slice(0, 40))

  const startFromIdea = (i: Idea) => setModal({ kind: 'custom', title: 'Start an agent on this idea', ideaId: i.id, initial: { folder_id: folderList.find(f => f.name === i.area)?.id ?? null, prompt: notePrompt(i) } })

  const runSort = () => {
    setModal({ kind: 'sort' })
    if (everyOpen()) return // suggestions are one project's; sorting by hand works everywhere
    setSorting(true) // always: notes in any list may still need an area even when Brain Dump has none to sort
    api.post('/api/ideas/sort').then(() => ideas.refresh()).catch(fail).finally(() => setSorting(false))
  }

  // ---------- keyboard ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setModal({ kind: 'palette' }); return }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'i') { e.preventDefault(); setModal({ kind: 'capture' }); return }
      const typing = (e.target as HTMLElement).closest?.('input, textarea, select, .xterm, [role=dialog]')
      if (typing || e.metaKey || e.ctrlKey || e.altKey || terminal || modal) return
      const selected = route.view === 'agent' ? all.find(a => a.name === route.a) : null
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && (route.view === 'agent' || route.view === 'all' || route.view === 'folder')) {
        const pool = folderId !== null ? all.filter(a => a.folder_id === folderId) : all
        const i = pool.findIndex(a => a.name === route.a)
        const next = pool[Math.min(Math.max(i + (e.key === 'ArrowDown' ? 1 : -1), 0), pool.length - 1)]
        if (next) openAgent(next.name)
        e.preventDefault()
      } else if (e.key === '/') {
        document.getElementById('composer')?.focus()
        e.preventDefault()
      } else if (selected?.quick_replies.some(q => q.key === e.key)) {
        send(selected.name)({ key: e.key }).catch(() => {})
      } else if (e.key === 'n') {
        setModal({ kind: 'custom' })
      } else if (e.key === 't') {
        setTerminal(SHELL)
      } else if (e.key === 'j') {
        isPhone() ? go('#/opti') : setOptiOpen(true)
      }
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  })

  if (locked) return <Locked />

  // ---------- layout ----------
  const push = <PushButton onError={fail} />
  const newButton = (icon = false) => <NewAgentButton icon={icon} profiles={profiles} onNew={startAgent} onCustom={() => setModal({ kind: 'custom', initial: { folder_id: folderId } })}
    onInterview={() => setModal({ kind: 'interview' })} onDeleteProfile={p => act(api.del(`/api/profiles/${enc(p.name)}`), loadProfiles)} />
  const counts = new Map<number, number>()
  for (const a of all) if (a.folder_id !== null) counts.set(a.folder_id, (counts.get(a.folder_id) ?? 0) + 1)
  const projectChip = !!projects?.projects.length && <ProjectChip p={projects} onError={fail} onNew={() => setModal({ kind: 'name', title: 'New project', action: 'Add', placeholder: 'Its name, or the full path of its folder', maxLength: 1000,
    submit: name => { setModal(null); addProject(name).catch(fail) } })} />
  const agentsHeader = (folder?: Folder) => {
    const title = <h4>{folder && <span className="sq" style={{ background: folder.color }} />}{folder?.name ?? (isPhone() ? 'Agents' : 'All agents')}</h4>
    if (!isPhone()) return <div className="lh">{title}</div>
    const pickFolder = (e: React.MouseEvent) => openMenu(e.clientX, e.clientY, [
      { label: 'All agents', checked: !folder, onClick: () => go('#/') },
      ...folderList.map(f => ({ label: f.name, swatch: f.color, checked: f.id === folder?.id, onClick: () => go(`#/folder/${f.id}`) })),
      'sep',
      { label: 'New folder…', onClick: () => newFolder() },
      ...(folder ? [{ label: `Edit ${folder.name}`, items: folderEdits(folder) }] : []),
    ], 'Folders')
    return (
      <>
        <div className="home-bar">
          {projectChip}
          <div className="icon-group">
            <button className={`icon-btn ${flow ? 'on' : ''}`} aria-label="Flow" aria-pressed={flow} onClick={toggleFlow}><FlowIcon /></button>
            <button className={`icon-btn ${folder ? 'on' : ''}`} aria-label="Folders" aria-haspopup="menu" onClick={pickFolder}><FolderIcon /></button>
            <button className="icon-btn" aria-label="Search" onClick={() => setModal({ kind: 'palette' })}><SearchIcon /></button>
            {newButton(true)}
          </div>
        </div>
        <div className="lh home">{title}</div>
      </>
    )
  }

  const agentFromRoute = route.view === 'agent' ? all.find(a => a.name === route.a) ?? optiLive.data?.helpers.find(a => a.name === route.a) ?? null : null // a helper opens from Opti's chat whichever project is open
  const conversation = route.view === 'history' && route.b ? history?.find(c => c.id === route.b) ?? null : null
  const sideRoute = route.view === 'folder' ? `folder/${route.a}` : route.view === 'ideas' ? `ideas/${route.a}` : route.view === 'idea' ? (fromPriority ? 'prioritized' : fromEverything ? 'everything' : `ideas/${currentListName}`) : route.view
  const docView: DocView = DOC_VIEWS.includes(route.a as DocView) ? route.a as DocView : 'plans'

  // middle pane: when an agent is open it keeps showing the list it was opened from
  const middleView = route.view === 'agent' ? parseRouteOf(lastListRoute.current) : route
  let middle
  if (middleView.view === 'paused') {
    middle = <PausedList items={paused.data ?? []} header={<div className="lh"><button className="back" onClick={() => go('#/')} aria-label="Back">‹</button><h4>Paused</h4></div>}
      onResume={p => act(api.post(`/api/paused/${p.id}/resume`), () => openAgent(p.name))} onForget={p => act(api.del(`/api/paused/${p.id}`))} />
  } else if (middleView.view === 'history') {
    middle = <HistoryPane items={history} q={historyQ} setQ={setHistoryQ} selected={route.b} onMenu={conversationMenu} />
  } else if (route.view === 'ideas' && !route.a && phone) {
    middle = <IdeasHome lists={lists.data} chip={projectChip} onNew={newList} />
  } else if (ideas.data === null && (fromEverything || route.view === 'prioritized' || route.view === 'ideas' || route.view === 'idea')) {
    middle = <section className="list ideas">{phone && <div className="lh"><BackTo href={onChecklist ? '#/checklists' : '#/ideas'} /></div>}{ideas.error ? <div className="empty">Couldn't load your notes: {ideas.error} Trying again…</div> : <div className="empty loading"><span className="dots"><i /><i /><i /></span>Loading notes…</div>}</section>
  } else if (fromEverything) {
    middle = <AllNotesPane items={ideas.data ?? []} lists={allLists} selected={route.view === 'idea' ? Number(route.a) : null}
      onChange={() => { ideas.refresh(); lists.refresh() }} onError={fail} onMenu={ideaMenu} />
  } else if (route.view === 'prioritized' || (route.view === 'idea' && fromPriority)) {
    middle = <PriorityPane items={ideas.data ?? []} selected={route.view === 'idea' ? Number(route.a) : null}
      onChange={() => { ideas.refresh(); lists.refresh() }} onError={fail} onMenu={ideaMenu} />
  } else if ((route.view === 'ideas' || route.view === 'idea') && listShown) {
    middle = <IdeasPane list={listShown} items={ideas.data ?? []} selected={route.view === 'idea' ? Number(route.a) : null}
      onChange={() => { ideas.refresh(); lists.refresh() }} onError={fail} onSort={runSort} onMenu={ideaMenu}
      onHeaderMenu={(x, y) => listMenu(listShown, x, y)} />
  } else if (middleView.view === 'checklists') {
    middle = <ChecklistsPane lists={allLists} onNew={newChecklist} onMenu={listMenu} />
  } else if (middleView.view === 'docs') {
    middle = <DocsPane view={docView} selected={route.b} onError={fail} />
  } else if (middleView.view === 'team') {
    middle = <TeamPane roles={team.data ?? []} selected={route.a === 'shared' ? `shared/${route.b}` : route.a} />
  } else if (middleView.view === 'more') {
    middle = <MorePane onTerminal={() => setTerminal(SHELL)} />
  } else if (middleView.view === 'tools') {
    middle = <KeptTools onBack={() => go('#/more')} onError={fail} />
  } else {
    const fid = middleView.view === 'folder' ? Number(middleView.a) : null
    const folder = folderList.find(f => f.id === fid)
    middle = <AgentList agents={fid !== null ? all.filter(a => a.folder_id === fid) : all} spots={spots} selected={route.a} onMenu={agentMenu} onBulk={bulk}
      onMove={spots.length > 1 ? (list, x, y, done) => openMenu(x, y, projectItems(list, done), 'Move to project') : undefined}
      paused={fid === null ? { items: paused.data ?? [], onResume: p => act(api.post(`/api/paused/${p.id}/resume`), () => openAgent(p.name)), onForget: p => act(api.del(`/api/paused/${p.id}`)) } : undefined}
      left={fid === null ? { items: left.data ?? [], onChange: left.refresh, onError: fail, onNew: text => setModal({ kind: 'custom', initial: { prompt: text } }) } : undefined}
      usage={usage.data ?? []} header={agentsHeader(folder)}
      past={fid !== null ? (history ?? []).filter(c => c.folder_id === fid && !c.running) : undefined}
      empty={fid !== null ? <div className="empty">Nothing in {folder?.name ?? 'this folder'} yet. Drag agents here, or hold one and pick Move to folder.</div> : undefined} />
  }

  let detail
  if (route.view === 'docs' && route.b) {
    detail = <NoteView key={route.b} path={route.b} view={docView} onBack={() => go(docHash(docView))} onError={fail}
      onStart={(cwd, prompt) => setModal({ kind: 'custom', title: 'Start an agent on this plan', initial: { cwd, prompt } })} />
  } else if (route.view === 'docs' && docView === 'map') {
    detail = <DocsMap onBack={() => go(docHash('plans'))} onError={fail} />
  } else if (route.view === 'settings') {
    detail = <SettingsPage section={route.a} usage={usage.data ?? []} push={push} onBack={() => go(isPhone() ? '#/more' : lastListRoute.current)} onError={fail} />
  } else if (route.view === 'team' && route.a === 'shared' && route.b) {
    detail = <ShareView key={route.b} id={Number(route.b)} onBack={() => go('#/team')} onError={fail} onStart={s => api.get<{ prompt: string }>(`/api/shares/${s.id}/brief`)
      .then(({ prompt }) => setModal({ kind: 'custom', title: 'Start an agent on this share', ideaId: s.note ? s.id : undefined, initial: { prompt } })).catch(fail)} />
  } else if (route.view === 'team' && route.a) {
    detail = <RoleView key={route.a} name={route.a} onBack={() => go('#/team')} onError={fail} onChanged={team.refresh} />
  } else if (route.view === 'opti') {
    detail = null // Opti is mounted once below, so a conversation survives the other tabs
  } else if (agentFromRoute) {
    detail = <AgentView key={agentFromRoute.name} agent={agentFromRoute} onTerminal={() => setTerminal(agentFromRoute.name)}
      onBack={() => { if (inFlow(agentFromRoute.name)) toggleFlow(); go(lastListRoute.current) }} // still on, Flow would reopen it at once
      onSkip={inFlow(agentFromRoute.name) ? () => { setSkipped(new Set(skipped).add(turnKey(agentFromRoute))); go(lastListRoute.current) } : undefined} // Flow then opens the next one, if any
      onPause={() => act(api.post(`/api/agents/${enc(agentFromRoute.name)}/pause`), () => go(isPhone() ? '#/' : lastListRoute.current))}
      onMenu={(x, y) => agentMenu(agentFromRoute, x, y)} onAdopt={() => adopt(agentFromRoute)} send={send(agentFromRoute.name)} />
  } else if (route.view === 'idea' && ideaItem) {
    detail = <IdeaDetail key={ideaItem.id} idea={ideaItem} lists={allLists} spots={spots} spot={spotOf(ideaItem)} onBack={() => go(`#/ideas/${enc(ideaItem.list)}`)}
      onMove={s => moveNote(ideaItem, s, () => go(`#/ideas/${enc(ideaItem.list)}`))}
      onChange={() => { ideas.refresh(); lists.refresh(); api.get<Idea[]>(`/api/ideas?list=${enc(ideaItem.list)}`).then(xs => setIdeaItem(xs.find(i => i.id === ideaItem.id) ?? null)) }}
      onError={fail} onStart={startFromIdea} onInterview={i => setModal({ kind: 'interview', topic: notePrompt(i), ideaId: i.id })}
      onDelete={i => act(api.del(`/api/ideas/${i.id}`), () => go(`#/ideas/${enc(i.list)}`))} />
  } else if (conversation) {
    detail = <ConversationView key={conversation.id} c={conversation} onBack={() => go('#/history')} onResume={() => resume(conversation)}
      onMenu={(x, y) => conversationMenu(conversation, x, y)} />
  } else {
    const msg = route.view === 'agent' ? `${route.a} isn't running anymore.`
      : route.view === 'ideas' || route.view === 'idea' ? 'Pick an idea, or add one above. ⌘I adds one from anywhere.'
      : route.view === 'history' ? 'Pick a conversation to read it or pick up where you left off.'
      : route.view === 'docs' ? 'Pick a note to read it. A plan can start an agent.'
      : needs ? `${needs} agent${needs > 1 ? 's' : ''} need${needs > 1 ? '' : 's'} you.` : 'Pick an agent to see what it’s doing.'
    detail = <main className="det placeholder"><div className="empty big">{msg}<div className="hint">⌘K to jump anywhere · N new agent · J Opti</div></div></main>
  }

  const hasDetail = !!(agentFromRoute || (route.view === 'idea' && ideaItem) || conversation || route.view === 'settings' || route.view === 'opti' || (route.view === 'team' && route.a) || (route.view === 'docs' && (!!route.b || docView === 'map')))
  const tab = tabFor(route.view)
  const tabLinks: Record<Tab, { href: string; icon: React.ReactNode; badge?: number }> = {
    agents: { href: lastListRoute.current.startsWith('#/folder') ? lastListRoute.current : '#/', icon: <StackIcon />, badge: needs },
    ideas: { href: '#/ideas', icon: <BulbIcon />, badge: allLists.find(l => l.name === 'Brain Dump')?.unsorted },
    opti: { href: '#/opti', icon: <MicIcon /> },
    team: { href: '#/team', icon: <TeamIcon />, badge: teamQuestions },
    more: { href: '#/more', icon: <DotsIcon /> },
  }

  return (
    <div className="app" data-view={hasDetail ? 'detail' : 'list'} data-jarvis={route.view === 'opti' || undefined}>
      <Sidebar route={sideRoute} needs={needs} questions={teamQuestions} paused={paused.data?.length ?? 0} folders={folderList} counts={counts} lists={allLists}
        usage={usage.data ?? []} newButton={newButton()} push={push} onOpti={() => setOptiOpen(true)} onTerminal={() => setTerminal(SHELL)} onNewFolder={() => newFolder()} onFolderMenu={folderMenu}
        onNewList={newList}
        onNewChecklist={newChecklist}
        onListMenu={listMenu} onDrop={(fid, key) => key && act(api.put('/api/placements', { key, folder_id: fid }))} />
      {middle}
      {detail}
      <main className={route.view === 'opti' ? 'det jarvis-host' : 'jarvis-float'}>
        <Opti live={optiLive.data} asPage={route.view === 'opti'} shown={route.view === 'opti' || optiOpen} talk={route.view === 'opti' && route.a === 'talk' ? talkN.current : 0}
          threadId={route.view === 'opti' && route.a === 'thread' ? Number(route.b) || undefined : undefined}
          onOpen={() => (isPhone() ? go('#/opti') : setOptiOpen(true))} onClose={() => (route.view === 'opti' ? go(lastListRoute.current) : setOptiOpen(false))} onChanged={refreshAll} />
      </main>

      <nav className="tabs" aria-label="Sections">
        {TABS.map(({ id, label }) => {
          const { href, icon, badge = 0 } = tabLinks[id]
          return <a key={id} href={href} aria-current={tab === id ? 'page' : undefined} aria-label={badgeLabel(id, badge)}>{icon}{label}{badge > 0 && <span className={id === 'ideas' ? 'badge gray' : 'badge'}>{badge}</span>}</a>
        })}
      </nav>

      {modal?.kind === 'custom' && <CustomForm title={modal.title} initial={modal.initial} folders={folderList} onClose={() => setModal(null)} onError={fail}
        onStart={async f => {
          const path = modal.ideaId ? `/api/ideas/${modal.ideaId}/start` : '/api/agents'
          const { name } = await api.post<{ name: string }>(path, { ...f, folder_id: f.folder_id ?? undefined })
          setModal(null)
          loadProfiles()
          refreshAll()
          openAgent(name)
        }} />}
      {modal?.kind === 'interview' && <InterviewForm initial={modal.topic} onClose={() => setModal(null)} onStart={async topic => {
        const { name } = await api.post<{ name: string }>('/api/interview', { topic, idea_id: modal.ideaId, folder_id: folderId ?? undefined }).catch(e => { fail(e); throw e })
        setModal(null)
        refreshAll()
        openAgent(name)
      }} />}
      {modal?.kind === 'name' && <NameDialog title={modal.title} initial={modal.initial} color={modal.color} action={modal.action} placeholder={modal.placeholder} maxLength={modal.maxLength} onSubmit={modal.submit} onClose={() => setModal(null)} />}
      {modal?.kind === 'pause' && <PauseUntil name={modal.name} usage={usage.data ?? []} onClose={() => setModal(null)}
        onPick={until => { const n = modal.name; setModal(null); act(api.post(`/api/agents/${enc(n)}/pause`, { until }), () => go(isPhone() ? '#/' : lastListRoute.current)) }} />}
      {modal?.kind === 'confirm' && <Confirm title={modal.title} text={modal.text} action={modal.action} onYes={modal.yes} onClose={() => setModal(null)} />}
      {modal?.kind === 'capture' && <QuickCapture lists={allLists} onClose={() => { setModal(null); refreshAll() }} onError={fail} />}
      {modal?.kind === 'import' && <ImportNotes onClose={() => setModal(null)} onDone={refreshAll} />}
      {modal?.kind === 'sort' && <SortMode items={(currentListName === 'Brain Dump' ? ideas.data : null) ?? []} lists={allLists} loading={sorting}
        onDone={() => { setModal(null); refreshAll() }} onError={fail} onStart={i => startFromIdea(i)} />}
      {modal?.kind === 'palette' && <Palette agents={all} lists={allLists} onClose={() => setModal(null)} actions={[
        { label: 'New agent…', run: () => setModal({ kind: 'custom' }) },
        { label: 'Interview me about an idea…', run: () => setModal({ kind: 'interview' }) },
        { label: 'New idea…', run: () => setModal({ kind: 'capture' }) },
        { label: 'Sort Brain Dump', run: () => { go('#/ideas/Brain%20Dump'); setTimeout(runSort, 300) } },
        { label: flow ? 'Stop flow' : 'Flow: answer agents one after another', run: () => { setModal(null); toggleFlow() } },
        { label: 'Talk to Opti', run: () => setOptiOpen(true) },
        { label: 'Terminal', run: () => setTerminal(SHELL) },
        { label: 'History', run: () => go('#/history') },
        { label: 'Paused agents', run: () => go('#/paused') },
      ]} />}
      {terminal && <FullTerminal key={terminal} name={terminal} onClose={() => setTerminal('')} />}
      <MenuHost />
      <PullToRefresh />
      {(offline.off || offline.pending > 0) && (
        <div className="offline-bar" role="status">
          {offline.off ? "Your Mac isn't reachable. Notes still work" : 'Back online'}{offline.pending ? ` · ${offline.pending} change${offline.pending > 1 ? 's' : ''} waiting to sync` : offline.off ? '; changes sync when it is.' : ''}
        </div>
      )}
      {toast && <div className="toast" role="status" onClick={() => setToast('')}>{toast}</div>}
    </div>
  )
}

function parseRouteOf(hash: string) {
  const [, view = '', a = ''] = hash.split('/')
  return { view: (view || 'all') as View, a: decodeURIComponent(a) }
}

/** Everything that isn't a daily tab, in the app's order. */
function MorePane({ onTerminal }: { onTerminal: () => void }) {
  const rows: [string, React.ReactNode, string][] = [
    ['Checklists', <CheckIcon />, '#/checklists'], ['Docs', <DocIcon />, docHash('plans')], ['History', <ClockIcon />, '#/history'], ['Tools', <WandIcon />, '#/tools'],
    ["Opti's memory", <SparkIcon />, '#/settings/memory'], ['Settings', <GearIcon />, '#/settings'],
  ]
  const chev = <span className="chev" aria-hidden>›</span>
  return (
    <section className="list">
      <div className="lh home"><h4>More</h4></div>
      <div className="scroll">
        {!isPhone() && <ProjectPicker />}{/* the only place a wide window can switch project */}
        <div className="card">
          {rows.map(([label, icon, href]) => <a key={label} className="ni row" href={href}>{icon}<span className="ellip">{label}</span>{chev}</a>)}
          <button className="ni row" onClick={onTerminal}><TermIcon /><span className="ellip">Terminal</span>{chev}</button>
        </div>
      </div>
    </section>
  )
}

type Projects = {
  projects: { id: number; name: string; folder: string; color: string }[]; current: number | null; all: boolean
  subs: { id: number; project_id: number; name: string; folder: string; color: string; areas: string[] }[]; sub: number | null
}
// a reload is the simple way to refetch every list for the new project; a folder that was open belongs to the old one
const openProject = (to: { all: true } | { sub: number } | { id: number }) => api.post('/api/projects/current', to).then(() => { if (location.hash.startsWith('#/folder')) go('#/'); location.reload() })
const addProject = (folder: string) => api.post<{ id: number }>('/api/projects', { folder }).then(r => openProject({ id: r.id }))

/** Phone: the open project, at the top of Agents. Tap to pick another or add one. */
function ProjectChip({ p, onNew, onError }: { p: Projects; onNew: () => void; onError: (e: Error) => void }) {
  const cur = p.all ? null : p.subs.find(s => s.id === p.sub) ?? p.projects.find(x => x.id === p.current)
  const item = (x: { name: string; color: string }, to: Parameters<typeof openProject>[0], part = false): MenuItem => ({ label: part ? `\u2003${x.name}` : x.name, swatch: x.color, checked: x === cur, onClick: () => { openProject(to).catch(onError) } })
  return (
    <button className="list-pick" aria-haspopup="menu" onClick={e => openMenu(e.clientX, e.clientY, [
      ...(p.projects.length + p.subs.length > 1 ? [{ label: 'All projects', checked: p.all, onClick: () => { openProject({ all: true }).catch(onError) } }] : []),
      ...p.projects.flatMap(x => [item(x, { id: x.id }), ...p.subs.filter(s => s.project_id === x.id).map(s => item(s, { sub: s.id }, true))]),
      'sep',
      { label: 'New project…', onClick: onNew },
    ], 'Project')}>
      {cur && <span className="sq round" style={{ background: cur.color }} />}
      <span className="list-pick-name">{cur?.name ?? (p.all ? 'All projects' : 'Project')}</span>
      <span className="chev" aria-hidden>▾</span>
    </button>
  )
}

/** The project Fleet is working in: pick another, or add one from a folder on the Mac. Lists, agent folders, the team and Docs follow it. */
function ProjectPicker() {
  const [p, setP] = useState<Projects | null>(null)
  const [folder, setFolder] = useState('')
  const [err, setErr] = useState('')
  useEffect(() => { api.get<Projects>('/api/projects').then(setP).catch(() => {}) }, [])
  const run = (x: Promise<unknown>) => x.catch(e => setErr(e instanceof Error ? e.message : String(e)))
  if (!p?.projects.length) return null
  return <>
    <div className="grp">Project</div>
    <div className="it plain">
      <select aria-label="Project" value={p.all ? 'all' : p.sub ? `sub:${p.sub}` : p.current ?? ''} onChange={e => { const v = e.target.value; run(openProject(v === 'all' ? { all: true } : v.startsWith('sub:') ? { sub: Number(v.slice(4)) } : { id: Number(v) })) }}>
        {p.projects.length + p.subs.length > 1 && <option value="all">All projects</option>}
        {p.projects.flatMap(x => [<option key={x.id} value={x.id}>{x.name}</option>,
          ...p.subs.filter(s => s.project_id === x.id).map(s => <option key={`sub:${s.id}`} value={`sub:${s.id}`}>{`\u2003${s.name}`}</option>)])}
      </select>
      <span className="tm">{p.all ? '' : (p.subs.find(s => s.id === p.sub) ?? p.projects.find(x => x.id === p.current))?.folder}</span>
    </div>
    <form className="it plain" onSubmit={e => { e.preventDefault(); if (folder.trim()) run(addProject(folder.trim())) }}>
      <input aria-label="Name or folder of a new project" placeholder="Add a project: its name, or the full path of its folder" value={folder} onChange={e => setFolder(e.target.value)} style={{ flex: 1 }} />
      <button className="btn small" disabled={!folder.trim()}>Add</button>
    </form>
    {err && <div className="hint" role="alert">{err}</div>}
  </>
}

function Locked() {
  return (
    <div className="locked">
      <div className="logo big">F</div>
      <h2>Fleet is locked</h2>
      <p>Open the link that <code>fleet dash install</code> printed (it ends in <code>?key=…</code>) once on this device.</p>
    </div>
  )
}

const urlB64 = (s: string) => Uint8Array.from(atob((s + '='.repeat((4 - (s.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
const standalone = () => matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true
const isIOS = () => /iPhone|iPad/.test(navigator.userAgent)

async function subscribe() {
  const reg = await navigator.serviceWorker.ready
  let sub = await reg.pushManager.getSubscription()
  if (!sub) {
    const { key } = await api.get<{ key: string }>('/api/push/key')
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64(key) })
  }
  await api.post('/api/push/subscribe', sub.toJSON())
}

function PushButton({ onError }: { onError: (e: Error) => void }) {
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
  const [state, setState] = useState(supported ? Notification.permission : 'unsupported')
  // already allowed: make sure the server has this device's subscription (it may have been reset)
  useEffect(() => {
    if (state === 'granted') subscribe().catch(() => {})
  }, [state])
  if (state === 'granted') return null
  if (!supported) return isIOS() && !standalone()
    ? <span className="hint">For alerts: Share → Add to Home Screen, then open Fleet from there.</span>
    : null
  if (state === 'denied') return <span className="hint">Notifications are blocked in settings.</span>
  const enable = async () => {
    try {
      const perm = await Notification.requestPermission() // must run inside the tap
      setState(perm)
      if (perm !== 'granted') return
      await subscribe()
    } catch (e) {
      onError(e as Error)
    }
  }
  return <button className="btn small" onClick={enable}>Enable notifications</button>
}

// iPhone keyboards cover the page instead of resizing it; size the app to what's actually visible so the
// reply box and Opti's input sit just above the keyboard, and keep the page from scrolling under it.
if (window.visualViewport) {
  const fit = () => {
    document.documentElement.style.setProperty('--vvh', `${window.visualViewport!.height}px`)
    document.documentElement.classList.toggle('kb', window.visualViewport!.height < innerHeight - 120) // keyboard up
    if (window.scrollY) window.scrollTo(0, 0)
  }
  window.visualViewport.addEventListener('resize', fit)
  window.visualViewport.addEventListener('scroll', fit)
  fit()
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {})

// #/hud is the page inside Opti.app's panel: no app chrome, transparent background
const hud = location.hash.startsWith('#/hud')
if (hud) document.documentElement.dataset.hud = '1'
createRoot(document.getElementById('root')!).render(<StrictMode>{hud ? <Hud /> : <App />}</StrictMode>)
