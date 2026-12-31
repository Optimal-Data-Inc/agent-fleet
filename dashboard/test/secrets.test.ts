import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { ask, keyAsk, NAME, save } from '../server/secrets.ts'

test('a pasted key is saved for the user only and clears the request', () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'fleet-')), 'secrets')
  ask('search', 'BRAVE', 'to turn on web search'); ask('other', 'OPENAI', '')
  expect(keyAsk('search')).toEqual({ name: 'BRAVE', why: 'to turn on web search' })
  expect(save('BRAVE', 'sk-123', dir)).toEqual(['search'])
  expect(readFileSync(join(dir, 'BRAVE'), 'utf8')).toBe('sk-123')
  expect(statSync(join(dir, 'BRAVE')).mode & 0o777).toBe(0o600)
  expect(keyAsk('search')).toBeNull()
  expect(keyAsk('other')).not.toBeNull()
  expect(NAME.test('../x')).toBe(false)
})
