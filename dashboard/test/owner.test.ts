import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'

process.env.FLEET_DIR = mkdtempSync(join(tmpdir(), 'fleet-owner-'))
const { config, OWNER } = await import('../server/store.ts')
const { SECTIONS } = await import('../server/opti-local.ts')

it('with no name set, the owner is named after the Mac account and heads the memory sections', () => {
  expect(config.owner).toBeUndefined()
  expect(OWNER).toMatch(/^\S+$/)
  expect(SECTIONS[0]).toBe(OWNER)
})
