// Sort tags every untagged open note with an area, but only suggests lists for Brain Dump; checklist steps are left alone.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'

process.env.FLEET_DIR = mkdtempSync(join(tmpdir(), 'fleet-sort-'))
const asked: number[][] = []
vi.mock('../server/ai.ts', () => ({
  sortIdeas: async (items: { id: number }[]) => {
    asked.push(items.map(i => i.id))
    return { suggestions: items.map(i => ({ id: i.id, list: 'Do', confidence: 0.9, area: 'Growth' })) }
  },
}))
const m = await import('../server/ideas.ts')
const { addArea } = await import('../server/projects.ts')
addArea('Growth'); addArea('Company')
const { notePrompt, queuedTag, untag } = await import('../web/src/areas.ts')

it('tags notes in any list, suggests lists only for Brain Dump, skips checklists', async () => {
  m.createList('Do')
  m.createList('Steps', undefined, 'checklist')
  const inbox = m.addIdea('post on reddit')
  const filed = m.addIdea('landing page copy', 'Do')
  const kept = m.addIdea('already tagged', 'Do', { area: 'Company' })
  const step = m.addIdea('email the bank', 'Steps')
  await m.suggestSorting()
  expect(asked[0].sort()).toEqual([inbox, filed].sort())
  const get = (id: number) => m.idea(id)!
  expect([get(inbox).area, get(inbox).suggestion]).toEqual(['Growth', 'Do'])
  expect([get(filed).area, get(filed).suggestion, get(filed).list]).toEqual(['Growth', null, 'Do'])
  expect(get(kept).area).toBe('Company')
  expect(get(step).area).toBeNull()
  expect(notePrompt(get(filed))).toBe('[from my "Do" list, area: Growth] landing page copy')
  expect(untag('[from my phone · "Do" list, area: Growth] landing page copy')).toBe('landing page copy')
  expect(untag('[from my phone] hi')).toBe('hi')
  // a message that waited keeps one tag, whatever it had before, and you still don't see it
  for (const [t, start] of [['[from my phone] hi', '[from my phone · queued'], ['[from my "Do" list] hi', '[from my "Do" list · queued'], ['hi', '[from my queue · queued']]) {
    expect(queuedTag(t).startsWith(start)).toBe(true)
    expect(untag(queuedTag(t))).toBe('hi')
  }
  expect(queuedTag('/compact')).toBe('/compact')
  expect(untag('old note\n\n(From my "Do" list, area: Growth)')).toBe('old note')
  expect(untag('hi (From my "Do" list) mid-sentence')).toBe('hi (From my "Do" list) mid-sentence')
})
