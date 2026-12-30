/**
 * String manipulation utilities for Socket CLI.
 * Provides common string transformations and formatting.
 *
 * Key Functions:
 * - camelToKebab: Convert camelCase to kebab-case
 * - indentString, isNonEmptyString, stripAnsi, stripBom, trimNewlines: string helpers
 *
 * Usage:
 * - Command name transformations
 * - Flag name conversions
 * - Consistent string formatting
 */

export function camelToKebab(str: string): string {
  return str === '' ? '' : str.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase()
}

export function indentString(str: string, count = 1): string {
  return str.replace(/^(?!\s*$)/gm, ' '.repeat(count))
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

// Stop at a fresh introducer so an incomplete string does not make the
// regex scan the same payload again. A doubled ESC is used inside tmux DCS.
const controlString =
  '(?:(?<!\\u001B)\\u001B[\\]PX^_k]|[\\u0090\\u0098\\u009D-\\u009F])' +
  '(?:\\u001B\\u001B|[^\\u0007\\u0018\\u001A\\u001B\\u007F-\\u009F])*' +
  '(?:\\u0007|\\u001B\\u005C|\\u009C)'
const csi = '(?:\\u001B\\[|\\u009B)[0-?]*[ -/]*[@-~]'
const escapeSequence = '\\u001B(?:[!-/]+[0-~]|[78=>DEHMNOc])'
const ansiPattern = `${controlString}|${csi}|${escapeSequence}`

export function ansiRegex(options?: { readonly onlyFirst?: boolean }): RegExp {
  return new RegExp(ansiPattern, options?.onlyFirst ? 'u' : 'gu')
}

const ansi = ansiRegex()
// Keep tabs, LF, and CRLF in plain text. A lone CR moves the cursor.
const rawTerminalControls =
  // eslint-disable-next-line no-control-regex -- Match controls outside tabs and line breaks.
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/gu
const strayCarriageReturn = /\r(?!\n)/gu
const terminalControls = new RegExp(
  `${rawTerminalControls.source}|${strayCarriageReturn.source}`,
  'u',
)
const singleLineControls = /\p{Cc}/u
const rawSingleLineControls = new RegExp(singleLineControls.source, 'gu')
const singleLineAnsi = new RegExp(
  `${ansiPattern}|${singleLineControls.source}`,
  'gu',
)

export function stripAnsi(str: string): string {
  return str.replace(ansi, '')
}

export function sanitizeTerminalText(str: string): string {
  // Skip the extra scan on long reports, where it can cost more than replacing.
  if (str.length < 256 && !terminalControls.test(str)) {
    return str
  }
  const plain = stripAnsi(str).replace(rawTerminalControls, '')
  return plain.includes('\r') ? plain.replace(strayCarriageReturn, '') : plain
}

export function sanitizeTerminalCell(str: string): string {
  return singleLineControls.test(str)
    ? stripAnsi(str).replace(rawSingleLineControls, ' ')
    : str
}

export function sanitizeTerminalLinkText(str: string): string {
  return singleLineControls.test(str) ? str.replace(singleLineAnsi, '') : str
}

export function stripBom(str: string): string {
  return str.length > 0 && str.charCodeAt(0) === 0xfeff ? str.slice(1) : str
}

export function trimNewlines(str: string): string {
  const { length } = str
  if (length === 0) {
    return str
  }
  const first = str.charCodeAt(0)
  const noFirstNewline = first !== 13 && first !== 10
  if (length === 1) {
    return noFirstNewline ? str : ''
  }
  const last = str.charCodeAt(length - 1)
  const noLastNewline = last !== 13 && last !== 10
  if (noFirstNewline && noLastNewline) {
    return str
  }
  let start = 0
  let end = length
  while (start < end) {
    const code = str.charCodeAt(start)
    if (code !== 13 && code !== 10) {
      break
    }
    start += 1
  }
  while (end > start) {
    const code = str.charCodeAt(end - 1)
    if (code !== 13 && code !== 10) {
      break
    }
    end -= 1
  }
  return start === 0 && end === length ? str : str.slice(start, end)
}
