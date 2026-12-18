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

export const reportPaneMinWidth = 108
export const reportDateMinWidth = 54

export function reportTableRows(
  title: TableReportTitle,
  rows: readonly string[][],
) {
  return rows.map(row =>
    reportTableLayout[title].columns.map(index => row[index]?.trim() ?? ''),
  )
}
