import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, expect, test, vi } from 'vitest'

vi.mock('../web/src/terminal.tsx', () => ({ ScreenView: () => null })) // xterm needs a real browser
let phone = true, html: (over?: object) => string
beforeAll(async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: phone })) // agents.tsx asks as it loads
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
  const { AgentList } = await import('../web/src/agents.tsx')
  const agent = { key: 'k', name: 'a'.repeat(40), status: 'working', controllable: true, tool: 'claude', age_s: 120, message: 'Busy', task: '', last_line: '', place: 'sub:3', project: 'Kit', project_color: '#333' }
  const paused = { items: [{ id: 1, name: 'parked', tool: 'claude', cwd: '/x/y', paused_at: 1, resume_at: null }], onResume() {}, onForget() {} }
  const spots = [{ key: 'sub:3', name: 'Kit', label: 'Kit', to: { sub: 3 }, areas: null, open: true, color: '#333' }]
  const usage = [{ tool: 'claude', windows: [{ label: '5h', pct: 12, resets_at: null }] }]
  html = over => renderToStaticMarkup(createElement(AgentList, { agents: [agent], spots, selected: '', header: null, onMenu() {}, paused, usage, ...over } as never))
})

test('phone: tag under its own heading too, one Paused row, Usage', () => {
  phone = true
  const out = html()
  expect(out).toContain('class="ptag"')
  expect(out).toContain('href="#/paused"')
  expect(out).not.toContain('parked')
  expect(out).toContain('Usage')
})
test('phone: no Paused row when nothing is paused', () => {
  phone = true
  expect(html({ paused: { items: [] } })).not.toContain('#/paused')
})
test('desktop: paused agents listed in place, no tag under its own heading, no Usage', () => {
  phone = false
  const out = html()
  expect(out).not.toContain('class="ptag"')
  expect(out).not.toContain('#/paused')
  expect(out).toContain('parked')
  expect(out).not.toContain('Usage')
})
