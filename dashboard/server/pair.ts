// Pairing the iPhone app without showing the access key: a short code, good once and for ten minutes, that the
// app trades for the key. Making a code needs the key; trading one in does not, so it is the only thing a
// device that isn't paired yet can do.
import { randomBytes } from 'node:crypto'

const TTL_MS = 10 * 60_000
const codes = new Map<string, number>() // code → when it stops working
let misses = 0

export function newPairCode(now = Date.now()) {
  const code = randomBytes(6).toString('hex')
  codes.set(code, now + TTL_MS)
  return code
}

/** True once for a live code. Five wrong guesses in a row cancel every outstanding code. */
export function claimPairCode(code: unknown, now = Date.now()) {
  const until = typeof code === 'string' ? codes.get(code) : undefined
  if (until === undefined || until < now) {
    if (typeof code === 'string') codes.delete(code)
    if (++misses >= 5) { codes.clear(); misses = 0 }
    return false
  }
  codes.delete(code as string)
  misses = 0
  return true
}
