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

export const reportNameShare = 0.52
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
