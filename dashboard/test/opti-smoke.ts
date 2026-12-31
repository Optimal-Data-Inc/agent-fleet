// Against a running Fleet with a real key: first audio must land under 2 s. `node test/opti-smoke.ts "what time is it"`
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const cfg = JSON.parse(readFileSync(join(process.env.FLEET_DIR ?? join(homedir(), '.fleet'), 'config.json'), 'utf8'))
const t0 = Date.now()
const res = await fetch(`http://127.0.0.1:${cfg.port}/api/opti/turn`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Fleet-Key': cfg.key }, body: JSON.stringify({ text: process.argv[2] ?? 'what time is it', device: 'web' }) })
if (!res.ok) { console.error(res.status, await res.text()); process.exit(1) }
let buf = '', firstAudio = 0
const dec = new TextDecoder()
for await (const chunk of res.body!) {
  buf += dec.decode(chunk, { stream: true })
  let i
  while ((i = buf.indexOf('\n\n')) >= 0) {
    const e = JSON.parse(buf.slice(6, i)); buf = buf.slice(i + 2)
    const at = ((Date.now() - t0) / 1000).toFixed(2)
    if (e.type === 'audio' && !firstAudio) firstAudio = Date.now() - t0
    console.log(at, e.type, e.type === 'text' ? JSON.stringify(e.text) : e.type === 'done' ? `$${e.usd.toFixed(4)} ${e.brain}` : e.type === 'audio' ? e.text : e.type === 'working' ? e.label : '')
  }
}
console.log(firstAudio && firstAudio < 2000 ? `OK: first audio at ${firstAudio} ms` : `SLOW: first audio at ${firstAudio || 'never'} ms`)
process.exit(firstAudio && firstAudio < 2000 ? 0 : 1)
