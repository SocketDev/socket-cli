import { ignoreMatchesReference } from './pr-ignore-commands.mts'

import type { ParsedCommand } from './pr-ignore-commands.mts'

function matches(coordinate: string, commands: ParsedCommand[]): boolean {
  const at = coordinate.lastIndexOf('@')
  if (at <= 0 || at === coordinate.length - 1) {
    return false
  }
  const name = coordinate.slice(0, at)
  const version = coordinate.slice(at + 1)
  return commands.some(command =>
    ignoreMatchesReference(name, version, command),
  )
}

// The API offers this command only on rows that policy lets us dismiss.
function offeredPackage(row: string): string | undefined {
  const start = row.lastIndexOf('<blockquote>')
  const end = row.indexOf('</blockquote>', start)
  if (start < 0 || end < 0) {
    return undefined
  }
  const instructions = row.slice(start, end)
  if (!instructions.includes('<code>@SocketSecurity ignore-all</code>')) {
    return undefined
  }
  return /<code>@SocketSecurity ignore ([^<>\s]+)<\/code>/iu.exec(
    instructions,
  )?.[1]
}

export function filterGithubFindings(
  body: string,
  commands: ParsedCommand[],
): string {
  // Legacy rows group findings without recording each rule's ignore policy.
  if (!commands.length || body.includes('<!-- start-socket-alert-')) {
    return body
  }
  const lines = body.split(/\r?\n/u)
  const output: string[] = []
  let start = -1
  let changed = false
  for (const [index, line] of lines.entries()) {
    const text = line.trim()
    const startsRow =
      text === '<tr>' && !lines[index + 1]?.includes('<td colspan=')
    if (startsRow) {
      if (start !== -1) {
        return body
      }
      start = index
    }
    if (start === -1) {
      output.push(line)
      continue
    }
    if (text !== '</tr>') {
      continue
    }
    const row = lines.slice(start, index + 1).join('\n')
    const target = offeredPackage(row)
    if (target && matches(target, commands)) {
      changed = true
    } else {
      output.push(row)
    }
    start = -1
  }
  if (!changed || start !== -1) {
    return body
  }
  const result = output.join('\n')
  if (result.includes('<td') || result.includes('alerts-truncated -->')) {
    return result
  }
  const report = output.find(line => line.startsWith('[View full report]('))
  return ['No more alerts to show in this comment.', report]
    .filter(Boolean)
    .join('\n\n')
}
