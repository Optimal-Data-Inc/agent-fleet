import { describe, expect, it } from 'vitest'
import { parseCursor } from '../server/models.ts'

describe('parseCursor', () => {
  it('reads `cursor-agent models` output, dropping the header, tip, marker and zero-width junk', () => {
    const out = 'Available models\n\nauto - Auto (current, default)\ngrok-4.7-low-fast - Grok 4.7  Low Fast​​\n\x1b[2mgpt-5.2 - GPT-5.2\x1b[0m\n\nTip: use --model <id> (or /model <id> in interactive mode) to switch.\n'
    expect(parseCursor(out)).toEqual([['auto', 'Auto'], ['grok-4.7-low-fast', 'Grok 4.7 Low Fast'], ['gpt-5.2', 'GPT-5.2']])
  })
})
