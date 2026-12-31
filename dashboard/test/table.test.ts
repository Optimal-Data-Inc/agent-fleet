import { expect, it } from 'vitest'
import { splitTable } from '../web/src/table.ts'

it('finds a table under a line of text, evens out its rows and keeps escaped pipes', () => {
  expect(splitTable(['Results:', '| Item | Price |', '|:---|---:|', '| Tea | $2 |', '| a \\| b |', 'Done.'])).toEqual({
    before: ['Results:'], rows: [['Item', 'Price'], ['Tea', '$2'], ['a | b', '']], after: ['Done.'],
  })
  expect(splitTable(['a | b', 'no rule under it'])).toBeNull()
  expect(splitTable(['a | b', '---'])).toBeNull()
})
