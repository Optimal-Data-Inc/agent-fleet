import { expect, it } from 'vitest'
import type { List } from '../web/src/api.ts'
import { ideasHome } from '../web/src/ideasHome.ts'

const list = (name: string, more: Partial<List> = {}): List => ({ id: 1, name, color: '#8e8e93', position: 0, archived: 0, kind: 'ideas', section: null, open: 0, done: 0, unsorted: 0, ...more })
const long = 'A very long list name that should still be one row'

it('lists the ideas lists, without archived ones and checklists', () => {
  const rows = ideasHome([list('Brain Dump', { open: 7, unsorted: 7 }), list('Build', { open: 30 }), list('Old', { archived: 1 }), list('Packing', { kind: 'checklist' }), list(long)])
  expect(rows.map(r => r.name)).toEqual(['Brain Dump', 'Build', long])
  expect(rows[0]).toMatchObject({ count: 7, toSort: 7 })
  expect(rows[1]).toMatchObject({ count: 30, toSort: 0 })
  expect(rows[2].href).toBe('#/ideas/A%20very%20long%20list%20name%20that%20should%20still%20be%20one%20row')
})

it('puts lists moved to More after the rest, then reports, and leaves out a checklist in More', () => {
  const rows = ideasHome([list('Scout', { kind: 'reports' }), list('Someday', { section: 'More' }), list('Steps', { kind: 'checklist', section: 'More' }), list('Build')])
  expect(rows.map(r => r.name)).toEqual(['Build', 'Someday', 'Scout'])
})
