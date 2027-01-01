import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

process.env.FLEET_DIR = mkdtempSync(join(tmpdir(), 'fleet-mac-'))
const { MAC_DEFAULTS, macSettings, saveConfig } = await import('../server/store.ts')

describe('macSettings', () => {
  it('starts at the defaults and follows config', () => {
    expect(macSettings()).toEqual({ mac_tap_ms: 300, mac_pause_ms: 2000, mac_think_ms: 8000, mac_silence_ms: 10000, mac_followup_ms: 8000, mac_wake: true, mac_read: true })
    expect(macSettings()).toMatchObject(MAC_DEFAULTS)
    saveConfig({ mac_pause_ms: 2500, mac_think_ms: 0, mac_followup_ms: 5000, mac_wake: false, mac_read: false })
    expect(macSettings()).toEqual({ mac_tap_ms: 300, mac_pause_ms: 2500, mac_think_ms: 0, mac_silence_ms: 10000, mac_followup_ms: 5000, mac_wake: false, mac_read: false })
  })
})
