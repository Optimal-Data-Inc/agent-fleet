// Apple push to the native app (app/). Web push in push.ts stays for the web page until it is retired.
// The signing key is ~/.fleet/apns.p8 (an APNs auth key from the Apple Developer account); its key id and the
// team id are apns_key_id and apns_team_id in ~/.fleet/config.json. Without them this file does nothing.
import { createPrivateKey, sign } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { connect } from 'node:http2'
import { join } from 'node:path'
import { config, db, FLEET_DIR } from './store.ts'

export const TOPIC = 'org.optimaldata.fleet'
export type ApnsPush = { title: string; body: string; url: string; tag: string; agent?: string; since?: number; yes?: string; no?: string }

const b64 = (x: Buffer | string) => Buffer.from(x).toString('base64url')

/** The provider token Apple wants: an ES256 JWT, good for up to an hour. */
export function apnsJwt(pem: string, keyId: string, teamId: string, nowS: number) {
  const head = `${b64(JSON.stringify({ alg: 'ES256', kid: keyId }))}.${b64(JSON.stringify({ iss: teamId, iat: nowS }))}`
  return `${head}.${b64(sign('sha256', Buffer.from(head), { key: createPrivateKey(pem), dsaEncoding: 'ieee-p1363' }))}`
}

/** One notification as APNs takes it. A yes/no question carries its two keys, so the lock screen can answer it. */
export function apnsRequest(p: ApnsPush, token: string, jwt: string) {
  const ask = !!(p.agent && p.yes && p.no)
  return {
    headers: {
      ':method': 'POST', ':path': `/3/device/${token}`, authorization: `bearer ${jwt}`,
      'apns-topic': TOPIC, 'apns-push-type': 'alert', 'apns-priority': '10',
      'apns-collapse-id': p.tag.slice(0, 64), // a newer alert about the same agent replaces the older one
    },
    body: JSON.stringify({
      // content-available wakes the app for a moment, so the widgets and the watch show this before anyone opens it
      aps: { alert: { title: p.title, body: p.body }, sound: 'default', 'thread-id': p.tag, 'content-available': 1, ...(ask ? { category: 'FLEET_YESNO' } : {}) },
      url: p.url, ...(p.agent ? { agent: p.agent, since: p.since } : {}), ...(ask ? { yes: p.yes, no: p.no } : {}),
    }),
  }
}

/** A push nobody sees: it wakes the app to refresh the widgets and the watch (a question was answered somewhere else).
 * Apple delivers these when it suits the phone, a few an hour at most. */
export function refreshRequest(token: string, jwt: string) {
  return {
    headers: { ':method': 'POST', ':path': `/3/device/${token}`, authorization: `bearer ${jwt}`, 'apns-topic': TOPIC, 'apns-push-type': 'background', 'apns-priority': '5', 'apns-collapse-id': 'refresh' },
    body: JSON.stringify({ aps: { 'content-available': 1 } }),
  }
}

/** Apple says this device is gone (uninstalled, or a token from the other environment). */
export const gone = (status: number, reason: string) => status === 410 || (status === 400 && reason === 'BadDeviceToken')

export function registerDevice(b: { token?: unknown; sandbox?: unknown }) {
  if (typeof b.token !== 'string' || !/^[0-9a-f]{64,200}$/.test(b.token)) throw new Error('not a device token')
  db.prepare('INSERT INTO apns_devices (token, sandbox, added_at) VALUES (?, ?, ?) ON CONFLICT(token) DO UPDATE SET sandbox = excluded.sandbox')
    .run(b.token, b.sandbox ? 1 : 0, Math.floor(Date.now() / 1000))
}

export const deviceCount = () => (db.prepare('SELECT count(*) AS n FROM apns_devices').get() as { n: number }).n

let jwt: { at: number; token: string } | null = null
let warned = false

/** Send to every registered iPhone; with no notification, the silent refresh. Never throws: a push that fails is logged, like web push. */
export async function sendApns(p?: ApnsPush) {
  const devices = db.prepare('SELECT token, sandbox FROM apns_devices').all() as { token: string; sandbox: number }[]
  if (!devices.length) return
  const keyFile = join(FLEET_DIR, 'apns.p8')
  const { apns_key_id: keyId, apns_team_id: teamId } = config as { apns_key_id?: string; apns_team_id?: string }
  if (!existsSync(keyFile) || !keyId || !teamId) {
    if (!warned) console.error('apns: an iPhone is registered but ~/.fleet/apns.p8, apns_key_id or apns_team_id is missing; no push sent')
    warned = true
    return
  }
  const now = Math.floor(Date.now() / 1000)
  if (!jwt || now - jwt.at > 45 * 60) jwt = { at: now, token: apnsJwt(readFileSync(keyFile, 'utf8'), keyId, teamId, now) } // Apple rejects tokens remade more than every 20 min or older than 60
  for (const sandbox of [0, 1]) {
    const group = devices.filter(d => d.sandbox === sandbox)
    if (!group.length) continue
    const session = connect(sandbox ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com')
    session.on('error', e => console.error('apns:', e.message))
    await Promise.all(group.map(d => new Promise<void>(done => {
      const r = p ? apnsRequest(p, d.token, jwt!.token) : refreshRequest(d.token, jwt!.token)
      const req = session.request(r.headers)
      let status = 0, text = ''
      req.on('response', h => { status = Number(h[':status']) })
      req.on('data', c => { text += c })
      req.on('error', e => { console.error('apns:', e.message); done() })
      req.on('close', () => {
        let reason = ''
        try { reason = JSON.parse(text).reason ?? '' } catch {}
        if (gone(status, reason)) db.prepare('DELETE FROM apns_devices WHERE token = ?').run(d.token)
        else if (status && status !== 200) console.error('apns failed:', status, reason)
        done()
      })
      req.setTimeout(10_000, () => req.close())
      req.end(r.body)
    })))
    session.close()
  }
}
