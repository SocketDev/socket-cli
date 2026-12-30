import { createRequire } from 'node:module'

import { isSeaBuild } from '../../build-target.mts'
import constants from '../../constants.mts'
import { withNativeUi } from '../../sea/native-ui.mts'
import { failMsgWithBadge } from '../../utils/fail-msg-with-badge.mts'
import { logger } from '../../utils/logger.mts'
import { msAtHome } from '../../utils/ms-at-home.mts'
import { getPurlObject } from '../../utils/purl.mts'
import { serializeResultJson } from '../../utils/serialize-result-json.mts'
import { sanitizeTerminalText } from '../../utils/strings.mts'
import {
  reportCsv,
  reportText,
  saveCsv,
} from '../../utils/terminal/report-csv.mts'
import { screenTitles } from '../../utils/terminal/screen-titles.mts'
import { canUseNativeUi } from '../../utils/terminal/session.mts'

import type { ThreadFeedResponse, ThreatResult } from './types.mts'
import type { CResult, OutputKind } from '../../types.mts'
import type { Widgets } from 'blessed'

const require = createRequire(import.meta.url)

export async function outputThreatFeed(
  result: CResult<ThreadFeedResponse>,
  outputKind: OutputKind,
) {
  if (!result.ok) {
    process.exitCode = result.code ?? 1
  }

  if (outputKind === 'json') {
    logger.log(serializeResultJson(result))
    return
  }
  if (!result.ok) {
    logger.fail(failMsgWithBadge(result.message, result.cause))
    return
  }

  if (!result.data?.results?.length) {
    logger.warn('Did not receive any data to display.')
    return
  }

  const { results } = result.data
  const [title, formattedOutput, detailsAt, dateAt] = threatFeedTable(results)
  const logSelection = (index: number | undefined) => {
    if (index !== undefined && formattedOutput[index]) {
      logger.log(`Last selection:\n${detailsAt(index)}`)
    }
  }

  if (isSeaBuild()) {
    if (canUseNativeUi()) {
      await withNativeUi(ui =>
        ui.showNativeTable(
          title,
          formattedOutput,
          detailsAt,
          file => saveCsv(file, threatFeedCsv(results)),
          dateAt,
        ),
      )
    } else {
      logger.log(
        formattedOutput.map((_, index) => detailsAt(index)).join('\n\n'),
      )
    }
    return
  }

  // Note: this temporarily takes over the terminal (just like `man` does).
  const ScreenWidget = /*@__PURE__*/ require('blessed/lib/widgets/screen.js')
  const screen: Widgets.Screen = new ScreenWidget({
    ...constants.blessedOptions,
  })
  // Register these keys first so you can always exit, even when it gets stuck
  // If we don't do this and the code crashes, the user must hard-kill the
  // node process just to exit it. That's very bad UX.
  // eslint-disable-next-line n/no-process-exit
  screen.key(['escape', 'q', 'C-c'], () => process.exit(0))

  const TableWidget = /*@__PURE__*/ require('blessed-contrib/lib/widget/table.js')
  const detailsBoxHeight = 20 // bottom N rows for details box
  const tipsBoxHeight = 1 // 1 row for tips box

  const table: any = new TableWidget({
    screen,
    keys: 'true',
    fg: 'white',
    selectedFg: 'white',
    selectedBg: 'magenta',
    interactive: 'true',
    label: 'Threat feed',
    width: '100%',
    top: 0,
    bottom: detailsBoxHeight + tipsBoxHeight,
    border: {
      type: 'line',
      fg: 'cyan',
    },
    columnWidth: [10, 30, 20, 18, 15, 200],
    // TODO: The truncation doesn't seem to work too well yet but when we add
    //       `pad` alignment fails, when we extend columnSpacing alignment fails.
    columnSpacing: 1,
    truncate: '_',
  })

  const BoxWidget = /*@__PURE__*/ require('blessed/lib/widgets/box.js')
  const tipsBox: Widgets.BoxElement = new BoxWidget({
    screen,
    bottom: detailsBoxHeight, // sits just above the details box
    height: tipsBoxHeight,
    width: '100%',
    style: {
      fg: 'yellow',
      bg: 'black',
    },
    tags: true,
    content: '↑/↓: Move    Enter: Select    q/ESC: Quit',
  })
  const detailsBox: Widgets.BoxElement = new BoxWidget({
    screen,
    bottom: 0,
    height: detailsBoxHeight,
    width: '100%',
    border: {
      type: 'line',
      fg: 'cyan',
    },
    label: 'Details',
    content:
      'Use arrow keys to navigate. Press Enter to select a threat. Press q to exit.',
    style: {
      fg: 'white',
    },
  })

  table.setData({
    headers: [
      ' Ecosystem',
      ' Name',
      '  Version',
      '  Threat type',
      '  Detected at',
      ' Threat URL',
    ],
    data: formattedOutput,
  })

  detailsBox.setContent(detailsAt(0))

  // allow control the table with the keyboard
  table.focus()

  // Stacking order: table (top), tipsBox (middle), detailsBox (bottom)
  screen.append(table)
  screen.append(tipsBox)
  screen.append(detailsBox)

  // Update details box when selection changes
  table.rows.on('select item', () => {
    const selectedIndex = table.rows.selected
    if (formattedOutput[selectedIndex]) {
      detailsBox.setContent(detailsAt(selectedIndex))
      screen.render()
    }
  })

  screen.render()

  screen.key(['return'], () => {
    const selectedIndex = table.rows.selected
    screen.destroy()
    logSelection(selectedIndex)
  })
}

export function threatFeedCsv(results: ThreatResult[]) {
  return reportCsv(
    [
      'ID',
      'Package URL',
      'Threat type',
      'Detected at',
      'Removed at',
      'Details URL',
      'Package page',
      'Description',
    ],
    results.map(row => [
      row.id,
      row.purl,
      row.threatType,
      row.createdAt,
      row.removedAt,
      row.locationHtmlUrl,
      row.packageHtmlUrl,
      row.description,
    ]),
  )
}

export function threatFeedTable(results: ThreatResult[]) {
  const rows = formatResults(results)
  const detailsAt = (index: number) => {
    const row = rows[index]
    return row ? formatDetailBox(row, results[index]!.description) : ''
  }
  const dateAt = (index: number) => reportText(results[index]?.createdAt ?? '')
  return [screenTitles.threatFeed, rows, detailsAt, dateAt] as const
}

function formatDetailBox(selectedRow: string[], description: string): string {
  const [ecosystem, name, version] = selectedRow
  const packageId =
    (ecosystem ? ecosystem + ':' : '') +
    name +
    (version?.trim() ? '@' + version.trim() : '')
  return (
    `Package:      ${packageId}\n` +
    `Threat type:  ${selectedRow[3]?.trim()}\n` +
    `Detected at:  ${selectedRow[4]?.trim()}\n` +
    `Threat URL:   ${selectedRow[5]?.trim()}\n` +
    `Description:  ${sanitizeTerminalText(description ?? '').trim()}`
  )
}

function formatResults(data: ThreatResult[]) {
  return data.map(d => {
    // Scope and version are separate parts. A feed entry may omit the version.
    const pkg = getPurlObject(d.purl, { throws: false })
    const name = pkg?.namespace
      ? pkg.namespace + '/' + pkg.name
      : (pkg?.name ?? d.purl)
    const timeDiff = msAtHome(d.createdAt)

    // Note: the spacing works around issues with the table; it refuses to pad!
    return [
      reportText(pkg?.type ?? ''),
      reportText(name),
      ' ' + reportText(pkg?.version ?? ''),
      ` ${reportText(d.threatType)}`,
      ` ${timeDiff}`,
      reportText(d.locationHtmlUrl),
    ]
  })
}
