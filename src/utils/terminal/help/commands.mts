import { detailColumns, detailLeader } from './detail-layout.mts'
import entries from './details.json' with { type: 'json' }

export type CommandRows = Record<string, string>

export interface HelpSection {
  title: string
  lines: string[]
  commands?: CommandRows
}

export const deprecatedSection = 'Deprecated'
export const commandColumns = 22
export const commandStackWidth = 64
export const commandDetailGuide = '#515158'

export function commandDetails(name: string): CommandRows {
  const rows = entries[name as keyof typeof entries]
  if (!rows) {
    throw new Error(`Missing help for socket ${name}. Run help-commands.mts`)
  }
  return rows
}

export function commandDetailLayout(name: string, available = 72) {
  const details = Object.entries(commandDetails(name))
  const columns = detailColumns(
    details.map(([label]) => label),
    available,
    Math.max(...details.map(([, description]) => description.length)),
  )
  const rows = details.map(([label, description], index) => {
    const leader = detailLeader(label, columns)
    return {
      label,
      description,
      stacked: leader.length === 0,
      leader,
      startsFlags:
        index > 0 &&
        label.startsWith('-') &&
        !details[index - 1]![0].startsWith('-'),
    }
  })
  return { columns, rows }
}
