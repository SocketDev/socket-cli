import fs from 'node:fs/promises'
import { createRequire } from 'node:module'

import { isSeaBuild } from '../../build-target.mts'
import constants from '../../constants.mts'
import { withNativeUi } from '../../sea/native-ui.mts'
import { debugFileOp } from '../../utils/debug.mts'
import { failMsgWithBadge } from '../../utils/fail-msg-with-badge.mts'
import { logger } from '../../utils/logger.mts'
import { mdTableStringNumber } from '../../utils/markdown.mts'
import { serializeResultJson } from '../../utils/serialize-result-json.mts'
import { reportCsv, saveCsv } from '../../utils/terminal/report-csv.mts'
import { canUseNativeUi } from '../../utils/terminal/session.mts'
import { fileLink } from '../../utils/terminal-link.mts'

import type { CResult, OutputKind } from '../../types.mts'
import type { AnalyticsSeverity } from '../../utils/terminal/analytics-palette.mts'
import type { SocketSdkSuccessResult } from '@socketsecurity/sdk'
import type { Widgets } from 'blessed' // Note: Widgets does not seem to actually work as code :'(
import type { grid as ContribGrid } from 'blessed-contrib'

const require = createRequire(import.meta.url)

const METRICS = [
  'total_critical_alerts',
  'total_high_alerts',
  'total_medium_alerts',
  'total_low_alerts',
  'total_critical_added',
  'total_medium_added',
  'total_low_added',
  'total_high_added',
  'total_critical_prevented',
  'total_high_prevented',
  'total_medium_prevented',
  'total_low_prevented',
] as const

// Note: This maps `new Date(date).getMonth()` to English three letters
const Months = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const

export type OutputAnalyticsConfig = {
  filepath: string
  outputKind: OutputKind
  repo: string
  scope: string
  time: number
}

export async function outputAnalytics(
  result: CResult<
    | SocketSdkSuccessResult<'getOrgAnalytics'>['data']
    | SocketSdkSuccessResult<'getRepoAnalytics'>['data']
  >,
  { filepath, outputKind, repo, scope, time }: OutputAnalyticsConfig,
): Promise<void> {
  if (!result.ok) {
    process.exitCode = result.code ?? 1
  }

  if (!result.ok) {
    if (outputKind === 'json') {
      logger.log(serializeResultJson(result))
      return
    }
    logger.fail(failMsgWithBadge(result.message, result.cause))
    return
  }

  if (outputKind === 'json') {
    const serialized = serializeResultJson(result)

    if (filepath) {
      try {
        await fs.writeFile(filepath, serialized, 'utf8')
        debugFileOp('write', filepath)
        logger.success(`Data successfully written to ${fileLink(filepath)}`)
      } catch (e) {
        debugFileOp('write', filepath, e)
        process.exitCode = 1
        logger.log(
          serializeResultJson({
            ok: false,
            message: 'File Write Failure',
            cause: 'There was an error trying to write the json to disk',
          }),
        )
      }
    } else {
      logger.log(serialized)
    }

    return
  }

  const fdata =
    scope === 'org' ? formatDataOrg(result.data) : formatDataRepo(result.data)

  if (outputKind === 'markdown') {
    const serialized = renderMarkdown(fdata, time, repo)

    // TODO: Do we want to write to file even if there was an error...?
    if (filepath) {
      try {
        await fs.writeFile(filepath, serialized, 'utf8')
        debugFileOp('write', filepath)
        logger.success(`Data successfully written to ${fileLink(filepath)}`)
      } catch (e) {
        debugFileOp('write', filepath, e)
        logger.error(e)
      }
    } else {
      logger.log(serialized)
    }
  } else if (isSeaBuild()) {
    if (canUseNativeUi()) {
      await withNativeUi(ui =>
        ui.showAnalyticsDashboard(
          analyticsSections(fdata),
          fdata.top_five_alert_types,
          file =>
            saveCsv(
              file,
              analyticsCsv(
                scope === 'org'
                  ? formatDataOrg(result.data, csvDate)
                  : formatDataRepo(result.data, csvDate),
              ),
            ),
        ),
      )
    } else {
      logger.log(renderMarkdown(fdata, time, repo))
    }
  } else {
    displayAnalyticsScreen(fdata)
  }
}

export interface FormattedData {
  top_five_alert_types: Record<string, number>
  total_critical_alerts: Record<string, number>
  total_high_alerts: Record<string, number>
  total_medium_alerts: Record<string, number>
  total_low_alerts: Record<string, number>
  total_critical_added: Record<string, number>
  total_medium_added: Record<string, number>
  total_low_added: Record<string, number>
  total_high_added: Record<string, number>
  total_critical_prevented: Record<string, number>
  total_high_prevented: Record<string, number>
  total_medium_prevented: Record<string, number>
  total_low_prevented: Record<string, number>
}

function csvDate(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? 'Invalid date'
    : date.toISOString().slice(0, 10)
}

export function analyticsCsv(data: FormattedData) {
  const rows = METRICS.flatMap(metric =>
    Object.entries(data[metric]).map(
      ([date, count]) => [date, metric, count] as const,
    ),
  )
  return reportCsv(
    ['Date', 'Metric', 'Count'],
    [
      ...rows,
      ...Object.entries(data.top_five_alert_types).map(
        ([name, count]) => ['', 'Top alert type: ' + name, count] as const,
      ),
    ],
  )
}

export function analyticsSections(data: FormattedData) {
  return analyticsSeries(data).map(([, values, severity, heading]) => ({
    heading,
    severity,
    title: severity[0]!.toUpperCase() + severity.slice(1),
    values,
  }))
}

function analyticsSeries(
  data: FormattedData,
): Array<[string, Record<string, number>, AnalyticsSeverity, string?]> {
  return [
    [
      'Total critical alerts',
      data.total_critical_alerts,
      'critical',
      'Current alerts',
    ],
    ['Total high alerts', data.total_high_alerts, 'high'],
    [
      'Total critical alerts added to the main branch',
      data.total_critical_added,
      'critical',
      'Added to main branch',
    ],
    [
      'Total high alerts added to the main branch',
      data.total_high_added,
      'high',
    ],
    [
      'Total critical alerts prevented from the main branch',
      data.total_critical_prevented,
      'critical',
      'Blocked on main branch',
    ],
    [
      'Total high alerts prevented from the main branch',
      data.total_high_prevented,
      'high',
    ],
    [
      'Total medium alerts prevented from the main branch',
      data.total_medium_prevented,
      'medium',
    ],
    [
      'Total low alerts prevented from the main branch',
      data.total_low_prevented,
      'low',
    ],
  ]
}

export function renderMarkdown(
  data: FormattedData,
  days: number,
  repoSlug: string,
): string {
  return (
    `
# Socket Alert Analytics

These are the Socket.dev analytics for the ${repoSlug ? `${repoSlug} repo` : 'org'} of the past ${days} days

${analyticsSeries(data)
  .map(([title, values]) =>
    `
## ${title}

${mdTableStringNumber('Date', 'Counts', values)}
`.trim(),
  )
  .join('\n\n')}

## Top 5 alert types

${mdTableStringNumber('Name', 'Counts', data['top_five_alert_types'])}
`.trim() + '\n'
  )
}

function displayAnalyticsScreen(data: FormattedData): void {
  const ScreenWidget = /*@__PURE__*/ require('blessed/lib/widgets/screen.js')
  const screen: Widgets.Screen = new ScreenWidget({
    ...constants.blessedOptions,
  })
  const GridLayout = /*@__PURE__*/ require('blessed-contrib/lib/layout/grid.js')
  const grid = new GridLayout({ rows: 5, cols: 4, screen })

  renderLineCharts(
    grid,
    screen,
    'Total critical alerts',
    [0, 0, 1, 2],
    data['total_critical_alerts'],
  )
  renderLineCharts(
    grid,
    screen,
    'Total high alerts',
    [0, 2, 1, 2],
    data['total_high_alerts'],
  )
  renderLineCharts(
    grid,
    screen,
    'Total critical alerts added to the main branch',
    [1, 0, 1, 2],
    data['total_critical_added'],
  )
  renderLineCharts(
    grid,
    screen,
    'Total high alerts added to the main branch',
    [1, 2, 1, 2],
    data['total_high_added'],
  )
  renderLineCharts(
    grid,
    screen,
    'Total critical alerts prevented from the main branch',
    [2, 0, 1, 2],
    data['total_critical_prevented'],
  )
  renderLineCharts(
    grid,
    screen,
    'Total high alerts prevented from the main branch',
    [2, 2, 1, 2],
    data['total_high_prevented'],
  )
  renderLineCharts(
    grid,
    screen,
    'Total medium alerts prevented from the main branch',
    [3, 0, 1, 2],
    data['total_medium_prevented'],
  )
  renderLineCharts(
    grid,
    screen,
    'Total low alerts prevented from the main branch',
    [3, 2, 1, 2],
    data['total_low_prevented'],
  )

  const BarChart = /*@__PURE__*/ require('blessed-contrib/lib/widget/charts/bar.js')
  const bar = grid.set(4, 0, 1, 2, BarChart, {
    screen,
    label: 'Top 5 alert types',
    barWidth: 10,
    barSpacing: 17,
    xOffset: 0,
    maxHeight: 9,
    barBgColor: 'magenta',
  })

  // Must append before setting data.
  screen.append(bar)

  bar.setData({
    titles: Object.keys(data.top_five_alert_types),
    data: Object.values(data.top_five_alert_types),
  })

  screen.render()
  // eslint-disable-next-line n/no-process-exit
  screen.key(['escape', 'q', 'C-c'], () => process.exit(0))
}

export function formatDataRepo(
  data: SocketSdkSuccessResult<'getRepoAnalytics'>['data'],
  dateLabel = formatDate,
): FormattedData {
  const totalTopAlerts: Record<string, number> = Object.create(null)

  const formattedData = {} as Omit<FormattedData, 'top_five_alert_types'>
  for (let i = 0, { length } = METRICS; i < length; i += 1) {
    formattedData[METRICS[i]!] = {}
  }

  for (let i = 0, { length } = data; i < length; i += 1) {
    const entry = data[i]!
    const topFiveAlertTypes = entry['top_five_alert_types']
    const types = Object.keys(topFiveAlertTypes)
    for (let j = 0, { length: typeCount } = types; j < typeCount; j += 1) {
      const type = types[j]!
      const count = topFiveAlertTypes[type]
      if (typeof count !== 'number') {
        continue
      }
      if (!totalTopAlerts[type]) {
        totalTopAlerts[type] = count
      } else if (count > (totalTopAlerts[type] ?? 0)) {
        totalTopAlerts[type] = count
      }
    }
  }
  for (let i = 0, { length } = data; i < length; i += 1) {
    const entry = data[i]!
    const date = dateLabel(entry['created_at'])
    for (
      let j = 0, { length: metricCount } = METRICS;
      j < metricCount;
      j += 1
    ) {
      const metric = METRICS[j]!
      formattedData[metric][date] = entry[metric]
    }
  }

  return {
    ...formattedData,
    top_five_alert_types: getTopFiveAlerts(totalTopAlerts),
  }
}

export function formatDataOrg(
  data: SocketSdkSuccessResult<'getOrgAnalytics'>['data'],
  dateLabel = formatDate,
): FormattedData {
  const totalTopAlerts: Record<string, number> = Object.create(null)

  const formattedData = {} as Omit<FormattedData, 'top_five_alert_types'>
  for (let i = 0, { length } = METRICS; i < length; i += 1) {
    formattedData[METRICS[i]!] = {}
  }

  for (let i = 0, { length } = data; i < length; i += 1) {
    const entry = data[i]!
    const topFiveAlertTypes = entry['top_five_alert_types']
    const types = Object.keys(topFiveAlertTypes)
    for (let j = 0, { length: typeCount } = types; j < typeCount; j += 1) {
      const type = types[j]!
      const count = topFiveAlertTypes[type]
      if (typeof count !== 'number') {
        continue
      }
      if (totalTopAlerts[type]) {
        totalTopAlerts[type] += count
      } else {
        totalTopAlerts[type] = count
      }
    }
  }

  for (let i = 0, { length } = METRICS; i < length; i += 1) {
    const metric = METRICS[i]!
    const formatted = formattedData[metric]
    for (let j = 0, { length: entryCount } = data; j < entryCount; j += 1) {
      const entry = data[j]!
      const date = dateLabel(entry['created_at'])
      if (formatted[date]) {
        formatted[date] += entry[metric]!
      } else {
        formatted[date] = entry[metric]!
      }
    }
  }

  return {
    ...formattedData,
    top_five_alert_types: getTopFiveAlerts(totalTopAlerts),
  }
}

function getTopFiveAlerts(
  totals: Record<string, number>,
): Record<string, number> {
  const types = Object.keys(totals).sort((a, b) => totals[b]! - totals[a]!)
  const topFive: Record<string, number> = Object.create(null)
  for (let i = 0, length = Math.min(types.length, 5); i < length; i += 1) {
    const type = types[i]!
    topFive[type] = totals[type]!
  }
  return topFive
}

function formatDate(value: string): string {
  const date = new Date(value)
  if (isSeaBuild()) {
    return Number.isNaN(date.getTime())
      ? 'Invalid date'
      : `${Months[date.getUTCMonth()]} ${date.getUTCDate()}`
  }
  return `${Months[date.getMonth()]} ${date.getDate()}`
}

function renderLineCharts(
  grid: ContribGrid,
  screen: Widgets.Screen,
  title: string,
  coords: number[],
  data: Record<string, number>,
): void {
  const LineChart = /*@__PURE__*/ require('blessed-contrib/lib/widget/charts/line.js')
  const line = grid.set(...coords, LineChart, {
    screen,
    style: { line: 'cyan', text: 'cyan', baseline: 'black' },
    xLabelPadding: 0,
    xPadding: 0,
    xOffset: 0,
    wholeNumbersOnly: true,
    legend: {
      width: 1,
    },
    label: title,
  })

  screen.append(line)

  const lineData = {
    x: Object.keys(data),
    y: Object.values(data),
  }

  line.setData([lineData])
}
