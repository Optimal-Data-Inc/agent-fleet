import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'

const dir = process.env.FLEET_DIR = mkdtempSync(join(tmpdir(), 'fleet-tools-'))
const t = await import('../server/tools.ts')
const swipe = readFileSync(join(import.meta.dirname, '../../tools/swipe.html'), 'utf8')
const ask = (agent = 'a') => t.asks().get(agent)

test('progress is kept, the answer goes back once, and Keep puts the tool in the toolbox', () => {
  const { id, count } = t.open('a', 'swipe', 'pick photos', { items: ['one', 'two'] }, swipe)
  expect(count).toBe(2)
  expect(ask()).toMatchObject({ id, why: 'pick photos', started: false, answered: false, kept: false })
  expect(t.save(id, ['yes'])).toBe(true)
  expect(t.page(id)).toContain('saved: ["yes"]')
  expect(t.keep(id)).toBe(false) // not before it was used
  expect(t.answer(id, { yes: ['one'] })).toMatchObject({ agent: 'a', text: expect.stringContaining('{"yes":["one"]}') })
  expect(t.answer(id, {})).toBeNull()
  expect(t.save(id, [])).toBe(false)
  expect(t.page(id)).toBeNull()
  expect(t.tools()).toEqual([])
  expect(t.keep(id)).toBe(true)
  expect(t.tools()).toEqual([{ name: 'swipe', about: expect.stringMatching(/^Fast yes\/no/), takes: expect.stringMatching(/^\{"items"/) }])
  expect(ask()).toBeUndefined()
})

test('a kept tool opens by name and has nothing to offer after; a changed one asks again, and the old one stays until Keep', () => {
  t.answer(t.open('b', 'swipe', 'x', []).id, 1)
  expect(ask('b')).toBeUndefined()
  const { id } = t.open('b', 'swipe', 'x', [], swipe + '<!-- 2 -->')
  t.answer(id, 1)
  expect(ask('b')).toMatchObject({ answered: true, kept: true })
  expect(t.html('swipe')).toBe(swipe)
  t.keep(id)
  expect(t.html('swipe')).toContain('<!-- 2 -->')
  t.remove('swipe')
  expect(() => t.open('b', 'swipe', 'x', [])).toThrow(/no kept tool/)
})

test('a replaced tool can not answer, not now tells the agent, and a long answer becomes a file', () => {
  const old = t.open('c', 'one', 'x', [], swipe).id, now = t.open('c', 'two', 'y', [], swipe).id
  expect(t.answer(old, 1)).toBeNull()
  expect(t.dismiss(old)).toBeNull()
  expect(t.dismiss(now)!.text).toContain('not now')
  const long = t.answer(t.open('c', 'one', 'x', [], swipe).id, 'z'.repeat(5000))!
  expect(readFileSync(long.text.match(/saved in (.+\.json)$/)![1], 'utf8')).toHaveLength(5002)
  expect(long.text).toContain(dir)
})

test('the page is sealed, and data can not break out of its script', () => {
  const p = t.page(t.open('d', 'x', 'y', ['</script><img src=x>'], swipe).id)!
  expect(p).toContain("default-src 'none'")
  expect(p.indexOf('Content-Security-Policy')).toBeLessThan(p.indexOf('<script>'))
  expect(p).toContain('\\u003c/script>\\u003cimg')
})

test("the app's test page carries the policy the server uses today", () => {
  // FleetTests.swift opens this file and checks that nothing in it reaches the network
  const now = t.page(t.open('d', 'x', 'y', [], swipe).id)!, policy = now.match(/<meta http-equiv="Content-Security-Policy"[^>]*>/)![0]
  expect(readFileSync(join(import.meta.dirname, '../../app/Tests/Fixtures/tool-page.html'), 'utf8')).toContain(policy)
})

test('refuses a page nobody could reuse, one that never answers, a password box and odd names', () => {
  const about = '<meta name="description" content="x">'
  expect(() => t.open('e', 'x', 'y', [], '<p>')).toThrow(/description/)
  expect(() => t.open('e', 'x', 'y', [], about)).toThrow(/never calls/)
  expect(() => t.open('e', 'x', 'y', [], about + '<input type=password><script>fleet.answer(1)</script>')).toThrow(/password/)
  expect(() => t.open('e', '../x', 'y', [], swipe)).toThrow(/name/)
  expect(t.html('../config')).toBeNull()
})
