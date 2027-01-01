// Typing into an agent, on a real tmux session.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import { sendText } from '../server/tmux.ts'

// a tmux of its own: the Fleet running on this Mac never sees it
const dir = mkdtempSync(join(tmpdir(), 'fleet-tmux-'))
process.env.TMUX_TMPDIR = dir
delete process.env.TMUX
afterAll(() => {
  try { execFileSync('tmux', ['kill-server'], { stdio: 'ignore' }) } catch {}
  rmSync(dir, { recursive: true, force: true })
})

it('types a message far over what fits in one tmux command', async () => {
  const got = join(dir, 'got'), text = 'héllo world\n'.repeat(5000)
  execFileSync('tmux', ['-f', '/dev/null', 'new-session', '-d', '-s', 'big', `cat > '${got}'`])
  await sendText('big', text)
  await vi.waitFor(() => expect(readFileSync(got, 'utf8')).toBe(text + '\n'), 5000)
})
