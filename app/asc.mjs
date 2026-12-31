// Read-only App Store Connect call with the key fleet app ship uses: node app/asc.mjs '/v1/builds?filter[app]=6834923206&filter[version]=256&fields[builds]=version,processingState'
// Prints the HTTP status and the first 2,000 characters of the answer. processingState VALID means the build is in TestFlight.
import { createPrivateKey, sign } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
const dir = `${homedir()}/.fleet/asc`
const meta = JSON.parse(readFileSync(`${dir}/key.json`, 'utf8'))
const file = readdirSync(dir).find(f => /^AuthKey_.*\.p8$/.test(f))
const kid = meta.key_id ?? file.slice(8, -3)
const b64 = x => Buffer.from(x).toString('base64url')
const now = Math.floor(Date.now() / 1000)
const head = `${b64(JSON.stringify({ alg: 'ES256', kid, typ: 'JWT' }))}.${b64(JSON.stringify({ iss: meta.issuer_id, iat: now, exp: now + 600, aud: 'appstoreconnect-v1' }))}`
const jwt = `${head}.${b64(sign('sha256', Buffer.from(head), { key: createPrivateKey(readFileSync(`${dir}/${file}`, 'utf8')), dsaEncoding: 'ieee-p1363' }))}`
for (const path of process.argv.slice(2)) {
  const r = await fetch('https://api.appstoreconnect.apple.com' + path, { headers: { authorization: 'Bearer ' + jwt } })
  console.log(r.status, JSON.stringify(await r.json().catch(() => ({}))).slice(0, 2000))
}
