import { panelInset } from './help/resize.mts'
import { screenTitles } from './screen-titles.mts'

export type TableReportTitle =
  | typeof screenTitles.auditLog
  | typeof screenTitles.threatFeed

export const reportTableLayout = {
  [screenTitles.auditLog]: {
    label: 'Events',
    details: 'Event details',
    headers: ['Event', 'Actor', 'When'],
    columns: [2, 3, 1],
  },
  [screenTitles.threatFeed]: {
    label: 'Threats',
    details: 'Threat details',
    headers: ['Package', 'Threat', 'Detected'],
    columns: [1, 3, 4],
  },
} as const

export function reportTableTitle(title: TableReportTitle, count: number) {
  const label = reportTableLayout[title].label.toLowerCase()
  return `${title} · ${count} ${count === 1 ? label.slice(0, -1) : label}`
}

export function isThreatLinkOrPackage(line: string) {
  return line.startsWith('Package:') || line.startsWith('Threat URL:')
}

export function reportDetailParts(detail: string) {
  return detail
    .split(
      /(^[ \t]*\w[\w .-]*:(?=[ \t]|$)|^Payload$|(?<= )\|(?= ID: )|(?<= \| )ID:(?= ))/gmu,
    )
    .map(
      (text, index) =>
        ({
          text,
          kind:
            index % 2 === 0 ? 'value' : text === '|' ? 'separator' : 'label',
        }) as const,
    )
}

// A field stops being interactive as soon as it fits again.
export function createFieldExpansion() {
  const open = new Set<number>()
  const clipped = new Set<number>()
  return {
    update(index: number, overflows: boolean) {
      if (!overflows) {
        clipped.delete(index)
        open.delete(index)
        return undefined
      }
      clipped.add(index)
      return open.has(index)
    },
    toggle(index: number) {
      if (!clipped.has(index)) {
        return undefined
      }
      if (!open.delete(index)) {
        open.add(index)
      }
      return open.has(index)
    },
    clear() {
      open.clear()
      clipped.clear()
    },
  }
}

export const reportPanePercent = 36
export const reportPaneGap = 2
export const reportPaneHeight = {
  table: 45,
} as const

// Decide from terminal columns, including the frame, in both renderers.
export function reportLayout(columns: number) {
  const available = Math.max(12, columns - 2 * (1 + panelInset))
  const sideBySide = columns >= 108
  const sideWidth = sideBySide
    ? Math.floor((available * reportPanePercent) / 100)
    : 0
  const tableWidth = available - sideWidth
  return {
    sideBySide,
    sideWidth,
    tableWidth,
    hasDate: tableWidth >= 54,
  }
}

export function reportTableRows(
  title: TableReportTitle,
  rows: readonly string[][],
) {
  return rows.map(row =>
    reportTableLayout[title].columns.map(index => row[index]?.trim() ?? ''),
  )
}
