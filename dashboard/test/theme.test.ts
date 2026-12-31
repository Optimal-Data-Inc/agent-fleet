import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8')
const [light, dark] = [css.slice(0, css.indexOf('@media (prefers-color-scheme: dark)')), css.slice(css.indexOf('@media (prefers-color-scheme: dark)')).split('}\n}')[0]]
test('light palette is the app\'s', () => {
  for (const t of ['--accent: #16a34a', '--page: #f3f4f6', '--card: #ffffff', '--chip: #eef0f3', '--title: #1a2744', '--need: #d97706', '--navy: #1a2744']) expect(light).toContain(t)
})
test('dark palette is the app\'s', () => {
  for (const t of ['--accent: #22c55e', '--page: #050505', '--card: #111418', '--chip: #1e2228', '--title: #f0f0f0', '--navy: #243352']) expect(dark).toContain(t)
})
test('no leftover system blue', () => { expect(css).not.toMatch(/#007aff|#0a84ff|0, ?122, ?255|#7cc4ff|#3a3ad6/i) })
