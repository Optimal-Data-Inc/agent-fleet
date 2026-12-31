// Apple push: the token Apple checks, the request it receives, and which answers mean "this phone is gone".
import { generateKeyPairSync, verify } from 'node:crypto'
import { expect, it } from 'vitest'
import { apnsJwt, apnsRequest, gone, refreshRequest } from '../server/apns.ts'

it('signs a provider token Apple can verify with the key', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const jwt = apnsJwt(privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, 'KEY123', 'TEAM456', 1_800_000_000)
  const [head, claims, sig] = jwt.split('.')
  expect(JSON.parse(Buffer.from(head, 'base64url').toString())).toEqual({ alg: 'ES256', kid: 'KEY123' })
  expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toEqual({ iss: 'TEAM456', iat: 1_800_000_000 })
  expect(verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'))).toBe(true)
})

it('a yes/no question carries its keys and the answerable category', () => {
  const r = apnsRequest({ title: 'meals needs you', body: 'Apply it?', url: '/#/agent/meals', tag: 'meals', agent: 'meals', since: 42, yes: '1', no: '2' }, 'ab'.repeat(32), 'jwt')
  expect(r.headers[':path']).toBe(`/3/device/${'ab'.repeat(32)}`)
  expect(r.headers.authorization).toBe('bearer jwt')
  expect(r.headers['apns-topic']).toBe('org.optimaldata.fleet')
  expect(r.headers['apns-collapse-id']).toBe('meals')
  expect(JSON.parse(r.body)).toEqual({
    aps: { alert: { title: 'meals needs you', body: 'Apply it?' }, sound: 'default', 'thread-id': 'meals', 'content-available': 1, category: 'FLEET_YESNO' },
    url: '/#/agent/meals', agent: 'meals', since: 42, yes: '1', no: '2',
  })
})

it('anything else is a plain alert with no answer buttons', () => {
  const body = JSON.parse(apnsRequest({ title: 'Fleet', body: 'done', url: '/', tag: 'notify-1' }, 'ab'.repeat(32), 'jwt').body)
  expect(body.aps.category).toBeUndefined()
  expect(body.yes).toBeUndefined()
  const half = JSON.parse(apnsRequest({ title: 't', body: 'b', url: '/', tag: 'x', agent: 'x', yes: '1' }, 'ab'.repeat(32), 'jwt').body)
  expect(half.aps.category).toBeUndefined() // a yes with no no is not a yes/no question
})

it('forgets a device only when Apple says it is gone', () => {
  expect(gone(410, 'Unregistered')).toBe(true)
  expect(gone(400, 'BadDeviceToken')).toBe(true)
  expect(gone(400, 'BadCollapseId')).toBe(false)
  expect(gone(403, 'ExpiredProviderToken')).toBe(false)
  expect(gone(200, '')).toBe(false)
})

it('the silent refresh shows nothing and is sent as a background push', () => {
  const r = refreshRequest('ab'.repeat(32), 'jwt')
  expect(r.headers['apns-push-type']).toBe('background')
  expect(r.headers['apns-priority']).toBe('5') // Apple refuses a background push at priority 10
  expect(JSON.parse(r.body)).toEqual({ aps: { 'content-available': 1 } })
})
