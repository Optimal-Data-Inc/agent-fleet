import { describe, expect, it } from 'vitest'
import { Sentences } from '../server/sentences.ts'

describe('Sentences', () => {
  it('emits a sentence once its end and the following space have arrived', () => {
    const s = new Sentences()
    expect(s.push('The importer is still running. And it')).toEqual(['The importer is still running.'])
    expect(s.push(' looks fine to me. ')).toEqual(['And it looks fine to me.'])
    expect(s.flush()).toBeNull()
  })
  it('joins a short sentence to the next one', () => {
    const s = new Sentences()
    expect(s.push('No. The importer is still running. ')).toEqual(['No. The importer is still running.'])
  })
  it('keeps decimals, abbreviations and quotes together', () => {
    const s = new Sentences()
    expect(s.push('It costs 3.5 dollars a day on Dr. Lee\'s plan. Next ')).toEqual(["It costs 3.5 dollars a day on Dr. Lee's plan."])
    expect(new Sentences().push('He said "stop." Then he left the room. ')).toEqual(['He said "stop." Then he left the room.'])
  })
  it('splits on newlines whatever the length', () => {
    expect(new Sentences().push('Yes\nsecond line')).toEqual(['Yes'])
    const s = new Sentences() // the newline a voice turn sends when a tool starts
    expect(s.push('On it. ')).toEqual([])
    expect(s.push('\n')).toEqual(['On it.'])
    expect(s.push(' Found it. ')).toEqual([])
    expect(s.flush()).toBe('Found it.')
  })
  it('flush returns what is left', () => {
    const s = new Sentences()
    expect(s.push('Done')).toEqual([])
    expect(s.flush()).toBe('Done')
    expect(s.flush()).toBeNull()
  })
})
