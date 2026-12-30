import colors from 'yoctocolors-cjs'

import { sanitizeTerminalText } from './strings.mts'

export function failMsgWithBadge(
  badge: string,
  message: string | undefined,
): string {
  const prefix = colors.bgRedBright(
    colors.bold(
      colors.white(` ${sanitizeTerminalText(badge)}${message ? ': ' : ''}`),
    ),
  )
  const postfix = message
    ? ` ${colors.bold(sanitizeTerminalText(message))}`
    : ''
  return `${prefix}${postfix}`
}
