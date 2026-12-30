import { expect, it } from 'vitest'

import {
  ansiRegex,
  sanitizeTerminalText,
  stripAnsi,
  stripBom,
  trimNewlines,
} from '../../../../src/utils/strings.mts'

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

it.each([
  '\x1b_example\x1b\\',
  '\x1b_example\x07',
  '\x9fexample\x9c',
  '\x1bPtmux;\x1b\x1b_example\x1b\x1b\\\x1b\\',
  '\x1b]example\x07',
  '\x9dexample\x9c',
  '\x1bPexample\x1b\\',
  '\x1bXexample\x1b\\',
  '\x1b^example\x1b\\',
  '\x1bkexample\x1b\\',
  '\x1b[38;2;1;2;3m',
  '\x9b0m',
])('removes complete terminal controls %j', control => {
  expect(stripAnsi(control + 'safe')).toBe('safe')
  expect(ansiRegex({ onlyFirst: true }).exec(control + 'safe')?.[0]).toBe(
    control,
  )
})

it('keeps line breaks and tabs while removing stray controls', () => {
  const input = 'bare \x1b escape\t\r\n\r\x00\x9f'
  expect(stripAnsi(input)).toBe(input)
  expect(sanitizeTerminalText(input)).toBe('bare  escape\t\r\n')
})

it('handles long incomplete control strings in one pass', () => {
  for (const input of [
    '\x1b_' + 'A'.repeat(200_000),
    '\x1bP' + '\x1b\x1bP'.repeat(70_000),
  ]) {
    const start = performance.now()
    expect(stripAnsi(input)).toBe(input)
    const clean = sanitizeTerminalText(input)
    expect(performance.now() - start).toBeLessThan(50)
    expect(clean).not.toContain('\x1b')
  }
})
