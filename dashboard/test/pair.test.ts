// Pairing codes: good once, for ten minutes, and guessing cancels them.
import { expect, it } from 'vitest'
import { claimPairCode, newPairCode } from '../server/pair.ts'

it('a code works once', () => {
  const code = newPairCode()
  expect(code).toMatch(/^[0-9a-f]{12}$/)
  expect(claimPairCode(code)).toBe(true)
  expect(claimPairCode(code)).toBe(false)
})

it('a code stops working after ten minutes', () => {
  const code = newPairCode(1000)
  expect(claimPairCode(code, 1000 + 10 * 60_000 + 1)).toBe(false)
  expect(claimPairCode(code, 1000)).toBe(false) // and an expired try uses it up
})

it('five wrong guesses cancel the outstanding codes', () => {
  const code = newPairCode()
  for (let i = 0; i < 5; i++) expect(claimPairCode('nope')).toBe(false)
  expect(claimPairCode(code)).toBe(false)
})

it('only strings are codes', () => {
  expect(claimPairCode(undefined)).toBe(false)
  expect(claimPairCode({ toString: () => 'x' })).toBe(false)
})
