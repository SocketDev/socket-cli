import { stripVTControlCharacters } from 'node:util'

import {
  BoxRenderable,
  InputRenderableEvents,
  ScrollBoxRenderable,
  SelectRenderableEvents,
  TextRenderable,
  createCliRenderer,
  resolveRenderLib,
  setRenderLibPath,
} from '@opentui/core'
import {
  createElement,
  insertNode,
  render,
  setProp,
  useRenderer,
} from '@opentui/solid'

import {
  formatAnalyticsTrend,
  styleAnalyticsTrend,
} from './analytics-chart.mts'
import { mountCsvExport } from './csv-export.mts'
import { addHelpBlockLogo, addHelpLogo, helpDetails } from './help/header.mts'
import { mountHelp } from './help/panel.mts'
import { watchPointer } from './help/pointer.mts'
import { watchHelpResize } from './help/resize.mts'
import { mountImagePreview } from './image-preview.mts'
import { mountLegend, styleReportList, watchTheme } from './screen.mts'
import { analyticsPalette } from '../utils/terminal/analytics-palette.mts'
import { createSystemAppearanceReader } from '../utils/terminal/appearance.mts'
import { copyFeedbackMs } from '../utils/terminal/header/art.mts'
import { helpPalette } from '../utils/terminal/help/palette.mts'
import { helpResizeDelay } from '../utils/terminal/help/resize.mts'
import {
  reportLegend,
  zoomDirection,
} from '../utils/terminal/help/shortcuts.mts'
import { reportLabels } from '../utils/terminal/report-actions.mts'
import {
  reportDateMinWidth,
  reportPaneMinWidth,
  reportTableLayout,
  reportTableRows,
} from '../utils/terminal/report-layout.mts'
import { screenTitles } from '../utils/terminal/screen-titles.mts'
import { isMac, isSshSession } from '../utils/terminal/session.mts'

import type { Appearance } from './screen.mts'
import type { ImagePreviewSource } from '../commands/optimize/images/preview.mts'
import type { ImageTable } from '../commands/optimize/images/report.mts'
import type { AnalyticsSeverity } from '../utils/terminal/analytics-palette.mts'
import type { getHelpLogo } from '../utils/terminal/header/render.mts'
import type { HelpSection } from '../utils/terminal/help/commands.mts'
import type { TableReportTitle } from '../utils/terminal/report-layout.mts'
import type { ScreenTitle } from '../utils/terminal/screen-titles.mts'
import type {
  CliRenderer,
  InputRenderable,
  MouseEvent,
  SelectRenderable,
} from '@opentui/core'
import type { JSX } from '@opentui/solid'

export type NativePrompt = {
  message: string
} & (
  | {
      kind: 'select'
      options: Array<{ name: string; description: string }>
      selectedIndex: number
    }
  | {
      kind: 'input' | 'password'
      defaultValue: string
      required: boolean
      validate?: ((value: string) => string | boolean) | undefined
    }
)

let currentCommand: () => string

export function openNativePromptLibrary(
  library: string,
  getCommand: () => string,
): void {
  currentCommand = getCommand
  setRenderLibPath(library)
  resolveRenderLib()
}

export function closeNativePromptLibrary(): void {
  resolveRenderLib().dispose()
}

async function showScreen<Result>(
  draw: (
    renderer: CliRenderer,
    finish: (value?: Result) => void,
    theme: Appearance,
  ) => JSX.Element,
  {
    debounceDelay,
    env,
    escapeToQuit = true,
    quitKey,
    reportModifiers,
    signal,
    syncGraphics,
    title,
  }: {
    title?: ScreenTitle
    env?: NodeJS.ProcessEnv
    escapeToQuit?: boolean
    quitKey?: string
    signal?: AbortSignal
    reportModifiers?: boolean
    debounceDelay?: number
    syncGraphics?: boolean
  } = {},
): Promise<Result | undefined> {
  if (signal?.aborted) {
    return undefined
  }
  const readAppearance = title ? createSystemAppearanceReader(env) : undefined
  const appearance = await readAppearance?.()
  const renderer = await createCliRenderer({
    screenMode: 'alternate-screen',
    externalOutputMode: 'passthrough',
    consoleMode: 'disabled',
    exitOnCtrlC: false,
    useMouse: true,
    ...(debounceDelay && { debounceDelay }),
    ...(syncGraphics && { synchronizedOutput: 'never' as const }),
    ...(reportModifiers && {
      useKittyKeyboard: { events: true, allKeysAsEscapes: true },
    }),
  })
  // OpenTUI clears OSC 0 on teardown. Restore the previous title after
  // that last write on terminals with a title stack.
  const setTitle = title && process.stdout.isTTY
  if (setTitle) {
    process.stdout.write('\x1b[22;0t')
    renderer.setTerminalTitle(title)
  }
  return await new Promise((resolve, reject) => {
    let result: Result | undefined
    let failure: { error: unknown } | undefined
    let finished = false
    const finish = (value?: Result) => {
      if (!finished) {
        finished = true
        result = value
        renderer.destroy()
      }
    }
    const abort = () => finish()
    // Let OpenTUI drain its teardown before the CLI prints or opens another view.
    void renderer.closed
      .finally(() => {
        if (setTitle) {
          process.stdout.write('\x1b[23;0t')
        }
      })
      .then(() => {
        if (failure) {
          return reject(failure.error)
        }
        return resolve(result)
      }, reject)
    renderer.once('destroy', () => {
      signal?.removeEventListener('abort', abort)
    })
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) {
      abort()
      return
    }
    renderer.keyInput.on('keypress', key => {
      if (
        (escapeToQuit && key.name === 'escape') ||
        key.name === quitKey ||
        (key.ctrl && key.name === 'c')
      ) {
        key.preventDefault()
        finish()
      }
    })

    void render(
      () => draw(renderer, finish, { appearance, readAppearance }),
      renderer,
    ).catch(error => {
      failure = { error }
      finish()
    })
  })
}

function addText(
  parent: Parameters<typeof insertNode>[0],
  content: string,
  color = '#f2f7ff',
) {
  const label = createElement('text')
  setProp(label, 'content', stripVTControlCharacters(content))
  setProp(label, 'fg', color)
  setProp(label, 'flexShrink', 0)
  insertNode(parent, label)
  return label
}

function addCommand(
  panel: Parameters<typeof insertNode>[0],
  renderer: CliRenderer,
  command = currentCommand(),
): void {
  if (!command) {
    return
  }

  const label = addText(panel, command, '#a6bcd0')
  setProp(label, 'alignSelf', 'flex-start')
  setProp(label, 'selectable', false)
  let restore: ReturnType<typeof setTimeout> | undefined
  setProp(label, 'onMouseDown', (event: MouseEvent) => {
    if (event.button !== 0 || !event.modifiers.ctrl) {
      return
    }
    if (renderer.copyToClipboardOSC52(command)) {
      clearTimeout(restore)
      setProp(label, 'content', 'copied')
      restore = setTimeout(
        () => setProp(label, 'content', command),
        copyFeedbackMs,
      )
    }
  })
  renderer.once('destroy', () => clearTimeout(restore))
}

function createPanel(title: string) {
  const panel = createElement('box')
  setProp(panel, 'flexDirection', 'column')
  setProp(panel, 'width', '100%')
  setProp(panel, 'border', true)
  setProp(panel, 'borderColor', '#57c5ff')
  setProp(panel, 'title', stripVTControlCharacters(title))
  return panel
}

function createSelect() {
  const list = createElement('select') as SelectRenderable
  setProp(list, 'wrapSelection', true)
  setProp(list, 'selectedBackgroundColor', '#164870')
  setProp(list, 'showScrollIndicator', true)
  return list
}

export async function browseHelp(
  sections: readonly HelpSection[],
  header: string | undefined,
  graphics: ReturnType<typeof getHelpLogo> | undefined,
  animate: boolean,
  command: string,
  env: NodeJS.ProcessEnv,
  blockLogo: { color: boolean } | undefined,
): Promise<boolean> {
  const localClipboard = isMac && !isSshSession(env)
  await showScreen(
    (renderer, finish, { appearance, readAppearance }) => {
      renderer.setMousePointer('default')
      const panel = screenPanel('Help')
      panel.paddingX = graphics ? 2 : 1
      const roomy = renderer.height >= 28
      if (roomy && graphics) {
        panel.paddingTop = 1
      } else if (roomy) {
        panel.rowGap = 1
      }
      if (header && renderer.height >= 10) {
        if (graphics) {
          addHelpLogo(renderer, panel, header, command, graphics, {
            animate,
            env,
            localClipboard,
          })
        } else if (blockLogo) {
          addHelpBlockLogo(renderer, panel, header, command, localClipboard, {
            animate,
            color: blockLogo.color,
            env,
          })
        } else {
          panel.add(
            helpDetails(renderer, header, command, localClipboard, panel),
          )
        }
      }
      mountHelp(
        renderer,
        panel,
        sections,
        finish,
        appearance,
        graphics,
        animate,
        readAppearance,
        graphics ? watchPointer(renderer) : undefined,
      )
      watchHelpResize(renderer, panel, graphics, animate)
      return panel as unknown as JSX.Element
    },
    {
      title: screenTitles.help,
      env,
      syncGraphics: Boolean(graphics),
      quitKey: 'q',
      reportModifiers: true,
      escapeToQuit: false,
      debounceDelay: helpResizeDelay,
    },
  )
  return true
}

export async function showNativePrompt(
  prompt: NativePrompt,
  signal: AbortSignal,
): Promise<number | string | undefined> {
  return await showScreen<number | string>(
    (renderer, finish) => {
      const panel = createPanel(' Socket ')
      const roomy = renderer.height >= 14
      setProp(panel, 'paddingX', renderer.width >= 60 ? 2 : 1)
      setProp(panel, 'paddingY', roomy ? 1 : 0)
      setProp(panel, 'rowGap', roomy ? 1 : 0)
      addCommand(panel, renderer)
      addText(panel, prompt.message)
      if (prompt.kind === 'select') {
        const list = createSelect()
        setProp(list, 'options', prompt.options)
        setProp(list, 'selectedIndex', prompt.selectedIndex)
        const showDescription = prompt.options.some(
          option => option.description,
        )
        setProp(list, 'showDescription', showDescription)
        setProp(
          list,
          'height',
          Math.min(prompt.options.length * (showDescription ? 2 : 1), 16),
        )
        list.on(SelectRenderableEvents.ITEM_SELECTED, (index: number) =>
          finish(index),
        )
        insertNode(panel, list)
        list.focus()
      } else {
        const field = createElement('input') as InputRenderable
        let { defaultValue } = prompt
        // Keep the default as a hint so typing starts with an empty field.
        field.placeholder = defaultValue
        field.minLength = prompt.required && !defaultValue ? 1 : 0
        renderer.keyInput.on('keypress', key => {
          if (!defaultValue || field.value) {
            return
          }
          if (key.name === 'tab') {
            key.preventDefault()
            field.value = defaultValue
          } else if (key.name !== 'backspace') {
            return
          }
          defaultValue = ''
          field.placeholder = ''
          field.minLength = prompt.required ? 1 : 0
        })
        if (prompt.kind === 'password') {
          // Keep the editor out of the rendered tree's layout. Only its mask is visible.
          setProp(field, 'visible', false)
          const mask = addText(panel, '(input hidden)', '#a5b6c8')
          field.on(InputRenderableEvents.INPUT, (value: string) => {
            setProp(
              mask,
              'content',
              value ? '•'.repeat(value.length) : '(input hidden)',
            )
          })
        }
        const feedback = prompt.validate
          ? addText(panel, '', '#ff7878')
          : undefined
        if (feedback) {
          setProp(feedback, 'visible', false)
        }
        field.on(InputRenderableEvents.ENTER, (value: string) => {
          const answer = value || defaultValue
          const valid = prompt.validate?.(answer) ?? true
          if (valid !== true && feedback) {
            setProp(
              feedback,
              'content',
              stripVTControlCharacters(
                typeof valid === 'string' ? valid : 'Invalid value',
              ),
            )
            setProp(feedback, 'visible', true)
            return
          }
          finish(answer)
        })
        insertNode(panel, field)
        field.focus()
      }
      addText(
        panel,
        prompt.kind === 'select'
          ? '↑/↓ Move   Enter Select   Esc Cancel'
          : prompt.defaultValue
            ? 'Enter Submit   Tab Edit Default   Esc Cancel'
            : 'Enter Submit   Esc Cancel',
        '#88a6bb',
      )
      return panel as unknown as JSX.Element
    },
    { signal },
  )
}

function screenPanel(title: string) {
  const panel = createPanel(' ' + title + ' ') as BoxRenderable
  panel.borderStyle = 'rounded'
  panel.borderColor = '#73717c'
  panel.backgroundColor = '#18181b'
  panel.titleColor = '#bbb3be'
  panel.height = '100%'
  return panel
}

function dashboardPanel(title: string, renderer: CliRenderer, command: string) {
  const panel = screenPanel(title)
  panel.paddingX = 1
  addCommand(panel, renderer, command)
  return panel
}

type AnalyticsSections = ReadonlyArray<{
  heading?: string | undefined
  severity: AnalyticsSeverity
  title: string
  values: Record<string, number>
}>

export async function showAnalyticsDashboard(
  sections: AnalyticsSections,
  topAlertTypes: Record<string, number>,
  save: CsvWriter,
): Promise<void> {
  await showScreen(
    (_, finish, theme) =>
      mountAnalyticsDashboard(
        sections,
        topAlertTypes,
        currentCommand(),
        theme,
        { save, finish },
      ),
    { escapeToQuit: false, title: screenTitles.analytics },
  )
}

export function mountAnalyticsDashboard(
  sections: AnalyticsSections,
  topAlertTypes: Record<string, number>,
  command: string,
  theme: Appearance = {},
  csv?: CsvExport,
) {
  const renderer = useRenderer()
  const panel = dashboardPanel(screenTitles.analytics, renderer, command)
  const appearance = theme.appearance ?? renderer.themeMode ?? 'dark'
  let colors = helpPalette[appearance]
  let chartColors = analyticsPalette[appearance]
  setProp(panel, 'paddingTop', 1)
  const chartArea = createElement('scrollbox') as ScrollBoxRenderable
  setProp(chartArea, 'flexGrow', 1)
  setProp(chartArea, 'flexShrink', 1)
  setProp(chartArea, 'minHeight', 0)
  insertNode(panel, chartArea)

  const heading = createElement('box')
  setProp(heading, 'flexDirection', 'row')
  setProp(heading, 'flexWrap', 'wrap')
  setProp(heading, 'columnGap', 1)
  setProp(heading, 'flexShrink', 0)
  insertNode(chartArea, heading)
  const headings = [addText(heading, 'Top alert types', chartColors.labels)]
  const topAlerts = Object.entries(topAlertTypes).map(([name, count]) => ({
    name:
      name === 'vuln'
        ? 'Vulnerabilities'
        : name === 'malware'
          ? 'Malware'
          : name,
    count,
  }))
  const maxAlert = Math.max(1, ...topAlerts.map(({ count }) => count))
  const countWidth = Math.max(
    ...topAlerts.map(({ count }) => String(count).length),
    1,
  )
  const bars = new BoxRenderable(renderer.root.ctx, {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: 2,
    flexShrink: 0,
    marginBottom: 1,
  })
  chartArea.add(bars)
  const rankLabels = topAlerts.map(({ name }, index) => {
    const label = addText(bars, '', name === 'Malware' ? '#ff7878' : '#a6bcd0')
    setProp(label, 'visible', index < 2)
    return label
  })
  if (!rankLabels.length) {
    addText(bars, 'No alerts for this period')
  }
  const hiddenLabels = rankLabels.slice(2)
  if (hiddenLabels.length) {
    let expanded = false
    const hint = addText(heading, '(press A to expand)', '#a6bcd0')
    renderer.keyInput.on('keypress', key => {
      if (
        chartArea.focused &&
        key.name.toLowerCase() === 'a' &&
        !key.ctrl &&
        !key.meta
      ) {
        expanded = !expanded
        for (const label of hiddenLabels) {
          setProp(label, 'visible', expanded)
        }
        setProp(
          hint,
          'content',
          expanded ? '(press A to collapse)' : '(press A to expand)',
        )
      }
    })
  }

  const grid = createElement('box')
  setProp(grid, 'flexDirection', 'row')
  setProp(grid, 'flexWrap', 'wrap')
  setProp(grid, 'columnGap', 2)
  setProp(grid, 'rowGap', 1)
  setProp(grid, 'flexShrink', 0)
  insertNode(chartArea, grid)

  const cards = sections.map(({ heading, severity, title, values }, index) => {
    const group = heading ?? (index === 0 ? 'Current alerts' : undefined)
    if (group) {
      const label = addText(grid, group, chartColors.labels)
      headings.push(label)
      setProp(label, 'width', '100%')
    }
    const card = createElement('box')
    setProp(card, 'flexDirection', 'column')
    setProp(card, 'flexShrink', 0)
    setProp(card, 'backgroundColor', chartColors.surface)
    setProp(card, 'paddingX', 1)
    insertNode(grid, card)
    const entries = Object.entries(values)
    const cardHeading = new BoxRenderable(renderer.root.ctx, {
      flexDirection: 'row',
      columnGap: 1,
      marginBottom: 1,
    })
    card.add(cardHeading)
    const label = addText(cardHeading, title, chartColors[severity])
    const latest = addText(
      cardHeading,
      String(entries.at(-1)?.[1] ?? '—'),
      chartColors[severity],
    )
    setProp(latest, 'marginLeft', 'auto')
    const plot = new TextRenderable(renderer.root.ctx, { flexShrink: 0 })
    insertNode(card, plot)
    const maximum = entries.reduce((max, [, count]) => Math.max(max, count), 0)
    const ceiling = Math.max(2, Math.ceil(maximum / 2) * 2)
    return { card, ceiling, entries, label, latest, plot, severity }
  })

  const sharedCeiling = Math.max(2, ...cards.map(card => card.ceiling))
  let zoomed = false
  const palette = () => colors
  const groups = () => reportLegend('analytics', isMac, Boolean(csv))
  const updateLegend = csv
    ? mountCsvExport(
        renderer,
        panel,
        chartArea,
        csv.save,
        csv.finish,
        palette,
        groups,
      )
    : mountLegend(renderer, panel, groups(), palette)
  const refreshLegend = () => updateLegend.refresh(groups())
  const layout = (width: number) => {
    // Leave room for the panel border, padding, and scroll indicator.
    const available = Math.max(8, width - 6)
    const columns = available >= 102 ? 2 : 1
    const cardWidth =
      columns === 2 ? Math.floor((available - 2) / 2) : available
    const chartRows = Math.max(1, Math.ceil(cards.length / columns))
    // Align the rank labels and counts to the same columns as the charts.
    const nameWidth = Math.min(22, Math.max(8, Math.floor(cardWidth * 0.45)))
    const barWidth = Math.max(1, cardWidth - nameWidth - countWidth - 2)
    topAlerts.forEach(({ count, name }, index) => {
      const label = rankLabels[index]!
      const caption =
        name.length > nameWidth ? name.slice(0, nameWidth - 1) + '…' : name
      const bar = '━'.repeat(
        Math.round((Math.max(0, count) / maxAlert) * barWidth),
      )
      setProp(label, 'width', cardWidth)
      setProp(
        label,
        'content',
        caption.padEnd(nameWidth) +
          ' ' +
          bar.padEnd(barWidth) +
          ' ' +
          String(count).padStart(countWidth),
      )
    })
    const headerAndFooter = 10 + Math.ceil(topAlerts.length / columns)
    // Each chart also needs a title, title spacing, date labels, and a gutter.
    const room = Math.floor((renderer.height - headerAndFooter) / chartRows) - 4
    const plotRows = room >= 9 ? 9 : room >= 7 ? 7 : 5
    for (const { card, ceiling, entries, plot, severity } of cards) {
      setProp(card, 'width', cardWidth)
      const trend = formatAnalyticsTrend(
        entries,
        cardWidth - 2,
        plotRows,
        zoomed ? ceiling : sharedCeiling,
        String(sharedCeiling).length,
      )
      plot.content = styleAnalyticsTrend(
        trend,
        chartColors.labels,
        chartColors[severity],
      )
    }
  }
  layout(renderer.width)
  watchTheme(
    renderer,
    mode => {
      colors = helpPalette[mode]
      chartColors = analyticsPalette[mode]
      for (const heading of headings) {
        setProp(heading, 'fg', chartColors.labels)
      }
      for (const { card, label, latest, severity } of cards) {
        setProp(card, 'backgroundColor', chartColors.surface)
        setProp(label, 'fg', chartColors[severity])
        setProp(latest, 'fg', chartColors[severity])
      }
      layout(renderer.width)
      refreshLegend()
    },
    theme,
  )
  renderer.on('resize', layout)
  renderer.once('destroy', () => renderer.off('resize', layout))

  renderer.keyInput.on('keypress', key => {
    if (!chartArea.focused || key.ctrl || key.meta || key.super || key.hyper) {
      return
    }
    // Accept = on keyboards where typing + requires Shift.
    const direction = zoomDirection(key.name)
    const zoomIn = direction > 0
    const zoomOut = direction < 0
    if ((zoomIn && !zoomed) || (zoomOut && zoomed)) {
      zoomed = zoomIn
      layout(renderer.width)
    }
    if (zoomIn || zoomOut) {
      updateLegend.press(zoomIn ? 'plus' : 'minus')
    } else if (['a', 'up', 'down'].includes(key.name)) {
      updateLegend.press(key.name)
    }
  })
  chartArea.focus()
  return panel as unknown as JSX.Element
}

export async function showNativeTable(
  title: TableReportTitle,
  rows: string[][],
  details: (index: number) => string,
  save: CsvWriter,
): Promise<void> {
  await showScreen<void>(
    (_renderer, finish, theme) =>
      mountNativeTable(title, rows, details, currentCommand(), theme, {
        save,
        finish,
      }),
    { escapeToQuit: false, title },
  )
}

export function mountNativeTable(
  title: TableReportTitle,
  rows: string[][],
  details: (index: number) => string,
  command: string,
  theme: Appearance = {},
  csv?: CsvExport,
) {
  const renderer = useRenderer()
  const panel = dashboardPanel(title, renderer, command)
  if (!rows.length) {
    addText(panel, '(no results)')
    const colors = () =>
      helpPalette[renderer.themeMode ?? theme.appearance ?? 'dark']
    const groups = () =>
      reportLegend('table', isMac, Boolean(csv)).slice(csv ? -2 : -1)
    if (csv) {
      mountCsvExport(
        renderer,
        panel,
        { focus() {} },
        csv.save,
        csv.finish,
        colors,
        groups,
      )
    } else {
      mountLegend(renderer, panel, groups(), colors)
    }
  } else {
    addReportRows(renderer, panel, theme, '', [], details, csv, {
      title,
      rows: reportTableRows(title, rows),
    })
  }
  return panel as unknown as JSX.Element
}

type CsvWriter = (file: string) => Promise<string>

type CsvExport = { save: CsvWriter; finish: () => void }

function rowOptions(values: readonly string[]) {
  return values.map(name => ({ name: '  ' + name, description: '' }))
}

function fitReportCell(value: string, columns: number) {
  const text = stripVTControlCharacters(value).replace(/\p{Cc}/gu, ' ')
  const chars = Array.from(text)
  return chars.length > columns
    ? chars.slice(0, columns - 1).join('') + '…'
    : text + ' '.repeat(columns - chars.length)
}

function addReportRows(
  renderer: CliRenderer,
  panel: BoxRenderable,
  theme: Appearance,
  headers: string,
  rows: string[],
  detailAt: (index: number) => string,
  csv: CsvExport | undefined,
  table?: { title: TableReportTitle; rows: string[][] },
  images?: { file: ImageTable['file']; source: ImagePreviewSource },
) {
  const kind = table ? 'table' : 'images'
  let colors = helpPalette[theme.appearance ?? renderer.themeMode ?? 'dark']
  const palette = () => colors
  const ctx = renderer.root.ctx
  const body =
    table || images
      ? new BoxRenderable(ctx, {
          flexDirection: 'column',
          flexGrow: 1,
          flexShrink: 1,
          minHeight: 0,
          marginTop: 1,
        })
      : panel
  const tablePane =
    table || images
      ? new BoxRenderable(ctx, {
          flexDirection: 'column',
          flexGrow: 1,
          flexShrink: 1,
          minHeight: 2,
          minWidth: 0,
        })
      : panel
  const detailPane = table
    ? new BoxRenderable(ctx, {
        flexDirection: 'column',
        flexShrink: 1,
        minHeight: 2,
        minWidth: 0,
        marginBottom: 1,
      })
    : panel
  if (table || images) {
    panel.add(body)
    body.add(tablePane)
  }
  if (table) {
    body.add(detailPane)
  }
  const preview =
    images && mountImagePreview(renderer, body, images.source, colors.accent)
  const view = table && reportTableLayout[table.title]
  const listTitle =
    table && view
      ? addText(
          tablePane,
          view.label + ' · ' + table.rows.length,
          colors.accent,
        )
      : undefined
  // One inset cell and two cells for the selection marker.
  const headings = addText(
    tablePane,
    '   ' + headers,
    view ? '#a6bcd0' : colors.accent,
  )
  const list = createSelect()
  list.options = rowOptions(rows)
  const paint = styleReportList(list, palette)
  list.flexGrow = 1
  list.minHeight = 2
  insertNode(tablePane, list)
  const label = preview
    ? undefined
    : addText(
        detailPane,
        view ? view.details : reportLabels.details,
        colors.accent,
      )
  const detail = addText(preview?.pane ?? detailPane, detailAt(0), '#e3e2e5')
  setProp(detail, 'maxHeight', table ? '100%' : '35%')
  setProp(detail, 'flexShrink', 1)
  setProp(detail, 'overflow', 'hidden')
  const full =
    table && csv
      ? new ScrollBoxRenderable(ctx, {
          visible: false,
          flexGrow: 1,
          flexShrink: 1,
          minHeight: 1,
        })
      : undefined
  const fullDetail = full ? addText(full, '', '#e3e2e5') : undefined
  if (full) {
    detailPane.add(full)
  }
  let expanded = false
  const groups = () =>
    reportLegend(expanded ? 'details' : kind, isMac, Boolean(csv))
  function showDetails(open: boolean) {
    if (!full || !fullDetail) {
      return
    }
    expanded = open
    tablePane.visible = !open
    layout(renderer.width)
    setProp(detail, 'visible', !open)
    setProp(full, 'visible', open)
    if (open) {
      setProp(
        fullDetail,
        'content',
        stripVTControlCharacters(detailAt(list.getSelectedIndex())),
      )
      full.scrollTo(0)
      full.focus()
    } else {
      list.focus()
    }
    legend.refresh(groups())
  }
  function layout(width: number) {
    if (preview) {
      const wide = width >= reportPaneMinWidth
      body.flexDirection = wide ? 'row' : 'column'
      preview.pane.width = wide ? '36%' : '100%'
      preview.pane.height = wide ? '100%' : '34%'
      preview.pane.paddingLeft = wide ? 2 : 0
      preview.pane.borderColor = '#424249'
      preview.pane.border = wide ? ['left'] : ['top']
      preview.pane.marginLeft = wide ? 1 : 0
    }
    if (!table || !view) {
      return
    }
    const sideBySide = width >= reportPaneMinWidth && !expanded
    const available = Math.max(12, width - 4)
    const sideWidth = Math.floor(available * 0.36)
    const tableWidth = sideBySide ? available - sideWidth : available
    body.flexDirection = sideBySide ? 'row' : 'column'
    detailPane.width = sideBySide ? sideWidth : '100%'
    detailPane.flexGrow = expanded ? 1 : 0
    detailPane.maxHeight = sideBySide || expanded ? '100%' : '47%'
    detailPane.paddingLeft = sideBySide ? 2 : 0
    detailPane.borderColor = '#424249'
    detailPane.border = sideBySide ? ['left'] : []
    detailPane.marginTop = sideBySide || expanded ? 0 : 1
    tablePane.paddingRight = sideBySide ? 1 : 0
    if (expanded) {
      return
    }
    const hasDate = tableWidth >= reportDateMinWidth
    const availableCells = tableWidth - (sideBySide ? 5 : 4)
    const dateWidth = hasDate ? 10 : 0
    const nameWidth = Math.max(
      8,
      Math.floor((availableCells - dateWidth) * 0.52),
    )
    const typeWidth = Math.max(
      4,
      availableCells - nameWidth - dateWidth - (hasDate ? 4 : 2),
    )
    const format = (cells: readonly string[]) =>
      [
        fitReportCell(cells[0] ?? '', nameWidth),
        fitReportCell(cells[1] ?? '', typeWidth),
        ...(hasDate ? [fitReportCell(cells[2] ?? '', dateWidth)] : []),
      ].join('  ')
    setProp(headings, 'content', '   ' + format(view.headers))
    list.options = rowOptions(table.rows.map(format))
  }
  if (table || images) {
    layout(renderer.width)
    renderer.on('resize', layout)
    renderer.once('destroy', () => renderer.off('resize', layout))
  }
  if (images) {
    preview?.select(images.file(0))
  }
  list.on(SelectRenderableEvents.SELECTION_CHANGED, (index: number) => {
    setProp(detail, 'content', stripVTControlCharacters(detailAt(index)))
    preview?.select(images?.file(index))
  })
  if (full) {
    list.on(SelectRenderableEvents.ITEM_SELECTED, () => showDetails(true))
  }
  const legend = csv
    ? mountCsvExport(
        renderer,
        panel,
        { focus: () => (expanded && full ? full : list).focus() },
        csv.save,
        csv.finish,
        palette,
        groups,
        () => {
          if (!expanded) {
            return false
          }
          showDetails(false)
          return true
        },
      )
    : mountLegend(renderer, panel, groups(), palette)
  renderer.keyInput.on('keypress', key => {
    const direction = zoomDirection(key.name)
    if (preview && list.focused && direction && !key.ctrl && !key.meta) {
      preview.zoom(direction)
      legend.press(direction > 0 ? 'plus' : 'minus')
    }
    if (
      (list.focused || full?.focused) &&
      (key.name === 'up' || key.name === 'down')
    ) {
      legend.press(key.name)
    }
  })
  paint()
  watchTheme(
    renderer,
    mode => {
      colors = helpPalette[mode]
      if (listTitle) {
        setProp(listTitle, 'fg', colors.accent)
      }
      if (!table) {
        setProp(headings, 'fg', colors.accent)
      }
      if (label) {
        setProp(label, 'fg', colors.accent)
      }
      if (preview) {
        preview.title.fg = colors.accent
      }
      paint()
      legend.refresh()
    },
    theme,
  )
  list.focus()
  return list
}

export function mountImageReport(
  table: ImageTable,
  save: CsvWriter,
  finish: () => void,
  command: string,
  theme: Appearance = {},
  source?: ImagePreviewSource,
) {
  const renderer = useRenderer()
  const panel = dashboardPanel(
    screenTitles.images + ' · ' + table.summary,
    renderer,
    command,
  )
  addReportRows(
    renderer,
    panel,
    theme,
    table.headers.join('  '),
    table.rows.map(row => row.join('  ')),
    table.detail,
    { save, finish },
    undefined,
    source && { file: table.file, source },
  )
  return panel as unknown as JSX.Element
}

export async function showImageReport(
  table: ImageTable,
  save: CsvWriter,
  source: ImagePreviewSource,
  command = currentCommand(),
) {
  return await showScreen<void>(
    (_renderer, finish, theme) =>
      mountImageReport(table, save, finish, command, theme, source),
    { escapeToQuit: false, title: screenTitles.images },
  )
}
