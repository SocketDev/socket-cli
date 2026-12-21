import { expect, it } from 'vitest'

import { stripBom, trimNewlines } from '../../../../src/utils/strings.mts'

it.each([
  ['', ''],
  ['x', 'x'],
  ['\n', ''],
  ['\r', ''],
  ['\r\n  first\nsecond  \r\n', '  first\nsecond  '],
  ['\r\n\n', ''],
])('trims only leading and trailing newlines from %j', (input, expected) => {
  expect(trimNewlines(input)).toBe(expected)
})

it('strips only a leading byte-order mark', () => {
  expect(stripBom('\uFEFFline\uFEFF')).toBe('line\uFEFF')
})
