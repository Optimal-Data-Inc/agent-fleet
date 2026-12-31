// Web push to the phone (and any browser that subscribed). Keys live in ~/.fleet/vapid.json, never in the repo.
import webpush from 'web-push'
import type { Agent } from './state.ts'
import { sendApns } from './apns.ts'
import { db, readSecret } from './store.ts'

const vapid = readSecret('vapid.json', () => webpush.generateVAPIDKeys())
// Safari rejects an https://localhost subject, so point at the project instead
webpush.setVapidDetails('https://github.com/Optimal-Data-Inc/agent-fleet', vapid.publicKey, vapid.privateKey)

export const publicKey = vapid.publicKey

export type Alert = { at: number; title: string; body: string; url: string; tag: string }
// the last alerts, for Opti.app to show as Mac notifications; nothing is stored
const recent: Alert[] = []
export const alertsSince = (ms: number) => recent.filter(a => a.at > ms)

export function subscribe(sub: { endpoint?: unknown }) {
  if (typeof sub.endpoint !== 'string' || !sub.endpoint.startsWith('https://')) throw new Error('not a push subscription')
  db.prepare('INSERT INTO push_subs (endpoint, sub) VALUES (?, ?) ON CONFLICT(endpoint) DO UPDATE SET sub = excluded.sub')
    .run(sub.endpoint, JSON.stringify(sub))
}

const TITLE = { needs_you: 'needs you', done: 'is done', crashed: 'crashed' } as Record<string, string>

export async function notify(a: Agent) {
  const body = (a.message || a.exit || a.last_line || a.task).slice(0, 120)
  // a plain yes/no question can be answered from the iPhone's lock screen; anything else opens the agent
  const replies = a.status === 'needs_you' && !a.ask ? a.quick_replies ?? [] : []
  const yes = replies.length === 2 && /^yes\b/i.test(replies[0].label) ? replies[0].key : undefined
  const no = yes && /^no\b/i.test(replies[1].label) ? replies[1].key : undefined
  return pushAll({ title: `${a.name} ${TITLE[a.status] ?? a.status}`, body, url: `/#/agent/${a.name}`, tag: a.name }, { agent: a.name, since: a.status_since, ...(yes && no ? { yes, no } : {}) })
}

/** A notification on every subscribed device. */
export async function pushAll(p: { title: string; body: string; url: string; tag: string }, native: { agent?: string; since?: number; yes?: string; no?: string } = {}) {
  recent.push({ at: Math.max(Date.now(), (recent.at(-1)?.at ?? 0) + 1), title: p.title, body: p.body, url: p.url, tag: p.tag }) // `at` only grows: the Mac polls since the last one
  if (recent.length > 50) recent.splice(0, recent.length - 50)
  sendApns({ ...p, ...native }).catch(e => console.error('apns:', e.message))
  const payload = JSON.stringify(p)
  const subs = db.prepare('SELECT endpoint, sub FROM push_subs').all() as { endpoint: string; sub: string }[]
  await Promise.all(subs.map(async s => {
    try {
      await webpush.sendNotification(JSON.parse(s.sub), payload)
    } catch (e: any) {
      if (e.statusCode === 404 || e.statusCode === 410) db.prepare('DELETE FROM push_subs WHERE endpoint = ?').run(s.endpoint)
      else console.error('push failed:', e.statusCode ?? '', e.body ?? e.message)
    }
  }))
}
