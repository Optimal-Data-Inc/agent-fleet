import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { approve, ask, cancel, shown, sudoAsk } from '../server/sudo.ts'

// stands in for sudo: takes the password on stdin, then runs what follows --
const dir = mkdtempSync(join(tmpdir(), 'fleet-')), bin = join(dir, 'sudo')
writeFileSync(bin, '#!/bin/sh\nread -r p\n[ "$p" = "right pw" ] || exit 1\n[ "$1" = -k ] || exit 9\nwhile [ "$1" != -- ]; do shift; done\nshift\nexec "$@"\n')
chmodSync(bin, 0o755)

test('a wrong password keeps the request; the right one runs it once, without the password in the output', async () => {
  ask('a', 'to test', ['/bin/sh', '-c', 'echo "hi right pw"; pwd; exit 3'], '/')
  const { id } = sudoAsk('a')!
  expect(await approve(id, 'nope', bin)).toBe('wrong')
  expect(sudoAsk('a')?.id).toBe(id)
  const both = await Promise.all([approve(id, 'right pw', bin), approve(id, 'right pw', bin)]) // a double tap
  const ran = both.filter(r => typeof r === 'object')
  expect(ran).toHaveLength(1)
  expect(await ran[0].done).toEqual({ code: 3, output: 'hi [password]\n/' })
  expect(sudoAsk('a')).toBeNull()
})

test('a request replaced after the card was drawn is refused', async () => {
  ask('a', 'first', ['/usr/bin/true'], '/')
  const old = sudoAsk('a')!.id
  ask('a', 'second', ['/bin/rm', 'x'], '/')
  expect(await approve(old, 'right pw', bin)).toBe('gone')
  expect(cancel(old)).toBeNull()
  expect(cancel(sudoAsk('a')!.id)).toBe('a')
})

test('the shown command hides nothing', () => {
  expect(shown(['/bin/sh', '-c', "echo 'a'\nrm x\u202e"])).toBe(`/bin/sh -c 'echo '\\''a'\\''\\nrm x\\u{202e}'`)
})
