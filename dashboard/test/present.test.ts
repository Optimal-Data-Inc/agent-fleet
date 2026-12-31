import { describe, expect, it } from 'vitest'
import { elapsed, fmt, layout, niceStep, wantsWide } from '../web/src/present.ts'
import type { Card } from '../web/src/turn.ts'

const bar: Card = { kind: 'chart', title: 'Spend', chart: 'bar', labels: ['Mon', 'Tue', 'Wed'], series: [{ name: 'usd', values: [10, 93, 40] }], unit: '$' }
const line: Card = { kind: 'chart', title: 'Agents', chart: 'line', labels: ['1', '2', '3', '4'], series: [{ name: 'a', values: [1, 2, 3, 4] }, { name: 'b', values: [4, 3, 2, 1] }] }

describe('niceStep and fmt', () => {
  it('rounds to 1, 2, 5 times a power of ten', () => {
    expect(niceStep(93)).toBe(50)
    expect(niceStep(7)).toBe(5)
    expect(niceStep(0.3)).toBe(0.2)
    expect(niceStep(1500)).toBe(1000)
  })
  it('formats compactly', () => {
    expect(fmt(50)).toBe('50')
    expect(fmt(2.5)).toBe('2.5')
    expect(fmt(12000)).toBe('12k')
  })
})

describe('layout', () => {
  it('a malformed series gives empty instead of throwing', () => {
    expect(layout({ ...bar, series: [{ name: 'a' } as any] }, 400, 140).empty).toBe(true)
  })
  it('bars: one rect per value, ticks 0 50 100 with the unit, all three labels when wide', () => {
    const l = layout(bar, 400, 140)
    expect(l.empty).toBe(false)
    expect(l.bars).toHaveLength(3)
    expect(l.lines).toEqual([])
    expect(l.ticks.map(t => t.label)).toEqual(['$0', '$50', '$100'])
    expect(l.xlabels.map(x => x.label)).toEqual(['Mon', 'Tue', 'Wed'])
    const [a, b] = l.bars
    expect(b.h).toBeGreaterThan(a.h) // 93 is taller than 10
    expect(b.y + b.h).toBeCloseTo(a.y + a.h) // same baseline
  })
  it('lines: one path per series, first and last x labels survive a narrow width', () => {
    const l = layout(line, 160, 140)
    expect(l.lines.map(x => x.name)).toEqual(['a', 'b'])
    expect(l.lines[0].d.startsWith('M')).toBe(true)
    expect(l.xlabels[0].label).toBe('1')
    expect(l.xlabels[l.xlabels.length - 1].label).toBe('4')
    expect(l.xlabels.length).toBeLessThan(4)
    l.xlabels.slice(1).forEach((x, i) => expect(x.x - l.xlabels[i].x).toBeGreaterThanOrEqual(60))
  })
  it('two-series bars do not overlap and stay inside the plot', () => {
    const l = layout({ ...bar, labels: ['a', 'b'], series: [{ name: 'a', values: [1, 2] }, { name: 'b', values: [2, 1] }] }, 400, 140)
    for (const i of [0, 1]) {
      const a = l.bars[i], b = l.bars[2 + i]
      expect(a.x + a.w).toBeLessThanOrEqual(b.x + 0.1)
    }
    for (const b of l.bars) {
      expect(b.x).toBeGreaterThanOrEqual(40)
      expect(b.x + b.w).toBeLessThanOrEqual(400 - 8)
    }
  })
  it('two to four nice ticks', () => {
    for (const values of [[0, 50], [0, 93], [-5, 12], [0, 0]]) {
      const l = layout({ ...bar, unit: undefined, labels: ['a', 'b'], series: [{ name: 's', values }] }, 400, 140)
      expect(l.ticks.length).toBeGreaterThanOrEqual(2)
      expect(l.ticks.length).toBeLessThanOrEqual(4)
      for (const t of l.ticks) {
        const v = Math.abs(parseFloat(t.label))
        expect(v === 0 || /^[125]0*$/.test(String(v).replace('.', '').replace(/^0+/, ''))).toBe(true)
      }
    }
  })
  it('negative values put the baseline above the bottom', () => {
    const l = layout({ ...bar, series: [{ name: 'd', values: [-5, 5] }] }, 400, 140)
    expect(l.ticks[0].label).toBe('$-5')
    const zero = l.ticks.find(t => t.label === '$0')!
    expect(zero.y).toBeLessThan(l.ticks[0].y)
  })
  it('a single point still lays out', () => {
    const l = layout({ ...line, labels: ['x'], series: [{ name: 'a', values: [3] }] }, 400, 140)
    expect(l.lines[0].d).toMatch(/^M[\d.]+,[\d.]+$/)
    expect(l.xlabels).toEqual([{ x: expect.any(Number), label: 'x' }])
  })
  it('no series or empty values is empty', () => {
    expect(layout({ kind: 'chart', title: 'x' }, 400, 140).empty).toBe(true)
    expect(layout({ ...bar, series: [{ name: 'a', values: [] }] }, 400, 140).empty).toBe(true)
  })
})

describe('elapsed and wantsWide', () => {
  it('formats m:ss', () => {
    expect(elapsed(7_400)).toBe('0:07')
    expect(elapsed(62_000)).toBe('1:02')
    expect(elapsed(-5)).toBe('0:00')
  })
  it('is wide for two cards or any chart', () => {
    const table: Card = { kind: 'table', title: 't', rows: [] }
    expect(wantsWide([table])).toBe(false)
    expect(wantsWide([table, table])).toBe(true)
    expect(wantsWide([bar])).toBe(true)
    expect(wantsWide([])).toBe(false)
  })
})
