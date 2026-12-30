import { describe, expect, it } from 'vitest'

import { mdTable, mdTableOfPairs } from '../../../../src/utils/markdown.mts'

describe('markdown', () => {
  describe('mdTableOfPairs', () => {
    it('should convert an array of tuples to markdown', () => {
      expect(
        mdTableOfPairs(
          [
            ['apple', 'green'],
            ['banana', 'yellow'],
            ['orange', 'orange'],
          ],
          ['name', 'color'],
        ),
      ).toMatchInlineSnapshot(`
        "| ------ | ------ |
        | name   | color  |
        | ------ | ------ |
        | apple  | green  |
        | banana | yellow |
        | orange | orange |
        | ------ | ------ |"
      `)
    })
  })
})

it('measures Markdown cells after removing terminal codes', () => {
  expect(
    mdTable([{ a: '\x1b[31mred\x1b[0m', b: 'one\ntwo' }], ['a', 'b']),
  ).toBe(
    '| --- | ------- |\n| a   | b       |\n| --- | ------- |\n| red | one two |\n| --- | ------- |',
  )
})
