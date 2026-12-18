import { stripVTControlCharacters } from 'node:util'

import {
  BoxRenderable,
  InputRenderableEvents,
  SelectRenderableEvents,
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

import { formatAnalyticsTrend } from './analytics-chart.mts'
import { mountCsvExport } from './csv-export.mts'
import { addHelpBlockLogo, addHelpLogo, helpDetails } from './help/header.mts'
import { mountHelp } from './help/panel.mts'
import { watchPointer } from './help/pointer.mts'
import { watchHelpResize } from './help/resize.mts'
import { mountLegend, styleReportList, watchTheme } from './screen.mts'
import { reportLabels } from '../commands/optimize/images/view.mts'
import { createSystemAppearanceReader } from '../utils/terminal/appearance.mts'
import { copyFeedbackMs } from '../utils/terminal/header/art.mts'
import { helpPalette } from '../utils/terminal/help/palette.mts'
import { helpResizeDelay } from '../utils/terminal/help/resize.mts'
import { reportLegend } from '../utils/terminal/help/shortcuts.mts'
import { screenTitles } from '../utils/terminal/screen-titles.mts'
import { isMac, isSshSession } from '../utils/terminal/session.mts'

import type { Appearance } from './screen.mts'
import type { ImageTable } from '../commands/optimize/images/report.mts'
import type { getHelpLogo } from '../utils/terminal/header/render.mts'
import type { HelpSection } from '../utils/terminal/help/commands.mts'
import type { ScreenTitle } from '../utils/terminal/screen-titles.mts'
import type {
  CliRenderer,
  InputRenderable,
  MouseEvent,
  ScrollBoxRenderable,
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
  title: string
  values: Record<string, number>
}>

export async function showAnalyticsDashboard(
  sections: AnalyticsSections,
  topAlertTypes: Record<string, number>,
): Promise<void> {
  await showScreen(
    (_, __, theme) =>
      mountAnalyticsDashboard(sections, topAlertTypes, currentCommand(), theme),
    { quitKey: 'q', title: screenTitles.analytics },
  )
}

export function mountAnalyticsDashboard(
  sections: AnalyticsSections,
  topAlertTypes: Record<string, number>,
  command: string,
  theme: Appearance = {},
) {
  const renderer = useRenderer()
  const panel = dashboardPanel(screenTitles.analytics, renderer, command)
  let colors = helpPalette[theme.appearance ?? renderer.themeMode ?? 'dark']
  setProp(panel, 'paddingTop', 1)
  const chartArea = createElement('scrollbox') as ScrollBoxRenderable
  setProp(chartArea, 'flexGrow', 1)
  setProp(chartArea, 'minHeight', 0)
  insertNode(panel, chartArea)

  const heading = createElement('box')
  setProp(heading, 'flexDirection', 'row')
  setProp(heading, 'flexWrap', 'wrap')
  setProp(heading, 'columnGap', 1)
  setProp(heading, 'flexShrink', 0)
  insertNode(chartArea, heading)
  const headings = [addText(heading, 'Top alert types', colors.accent)]
  setProp(heading, 'marginBottom', 1)
  const topAlerts = Object.entries(topAlertTypes)
  if (topAlerts.length) {
    const max = Math.max(1, ...topAlerts.map(([, count]) => count))
    const bars = createElement('box')
    setProp(bars, 'flexDirection', 'row')
    setProp(bars, 'flexWrap', 'wrap')
    setProp(bars, 'columnGap', 3)
    setProp(bars, 'flexShrink', 0)
    insertNode(chartArea, bars)
    const previewCount = 2
    const labels = topAlerts.map(([name, count], index) => {
      const bar = '━'.repeat(Math.round((Math.max(0, count) / max) * 18))
      const title =
        name === 'vuln'
          ? 'Vulnerabilities'
          : name === 'malware'
            ? 'Malware'
            : name
      const label = addText(
        bars,
        `${title} ${bar} ${count}`,
        name === 'malware' ? '#ff7878' : '#a5b6c8',
      )
      setProp(label, 'visible', index < previewCount)
      return label
    })
    const hiddenLabels = labels.slice(previewCount)
    if (hiddenLabels.length) {
      let expanded = false
      const expandHint = '(press A to expand)'
      const hint = addText(heading, expandHint, '#a5b6c8')
      renderer.keyInput.on('keypress', key => {
        if (key.name.toLowerCase() === 'a' && !key.ctrl && !key.meta) {
          expanded = !expanded
          for (const label of hiddenLabels) {
            setProp(label, 'visible', expanded)
          }
          setProp(
            hint,
            'content',
            expanded ? '(press A to collapse)' : expandHint,
          )
        }
      })
    }
  } else {
    addText(chartArea, 'No alerts for this period')
  }
  addText(chartArea, ' ')

  const grid = createElement('box')
  setProp(grid, 'flexDirection', 'row')
  setProp(grid, 'flexWrap', 'wrap')
  setProp(grid, 'columnGap', 2)
  setProp(grid, 'rowGap', 1)
  setProp(grid, 'flexShrink', 0)
  insertNode(chartArea, grid)

  const cards = sections.map(({ heading, title, values }, index) => {
    if (heading) {
      const label = addText(grid, heading, colors.accent)
      headings.push(label)
      setProp(label, 'width', '100%')
    }
    const card = createElement('box')
    const accent = index % 2 === 0 ? colors.accent : colors.shortcut
    setProp(card, 'flexDirection', 'column')
    setProp(card, 'flexShrink', 0)
    setProp(card, 'backgroundColor', colors.fill)
    setProp(card, 'paddingX', 1)
    insertNode(grid, card)
    const label = addText(card, title, accent)
    setProp(label, 'marginBottom', 1)
    const entries = Object.entries(values)
    const plot = addText(card, '', accent)
    const maximum = entries.reduce((max, [, count]) => Math.max(max, count), 0)
    const ceiling = Math.max(2, Math.ceil(maximum / 2) * 2)
    return { card, ceiling, entries, label, plot }
  })

  const sharedCeiling = Math.max(2, ...cards.map(card => card.ceiling))
  let zoomed = false
  const legend = mountLegend(
    renderer,
    panel,
    reportLegend('analytics', isMac),
    () => colors,
  )
  watchTheme(
    renderer,
    mode => {
      colors = helpPalette[mode]
      for (const heading of headings) {
        setProp(heading, 'fg', colors.accent)
      }
      cards.forEach(({ card, label, plot }, index) => {
        const accent = index % 2 === 0 ? colors.accent : colors.shortcut
        setProp(card, 'backgroundColor', colors.fill)
        setProp(label, 'fg', accent)
        setProp(plot, 'fg', accent)
      })
      legend.refresh()
    },
    theme,
  )
  const layout = (width: number) => {
    // Leave room for the panel border, padding, and scroll indicator.
    const available = Math.max(8, width - 6)
    const columns = available >= 102 ? 2 : 1
    const cardWidth =
      columns === 2 ? Math.floor((available - 2) / 2) : available
    const chartRows = Math.max(1, Math.ceil(cards.length / columns))
    // Allow each alert bar to wrap onto its own row.
    const headerAndFooter = 10 + Math.max(1, topAlerts.length)
    // Each chart also needs a title, title spacing, date labels, and a gutter.
    const room = Math.floor((renderer.height - headerAndFooter) / chartRows) - 4
    const plotRows = room >= 9 ? 9 : room >= 7 ? 7 : 5
    for (const { card, ceiling, entries, plot } of cards) {
      setProp(card, 'width', cardWidth)
      setProp(
        plot,
        'content',
        formatAnalyticsTrend(
          entries,
          cardWidth - 2,
          plotRows,
          zoomed ? ceiling : sharedCeiling,
        ),
      )
    }
  }
  layout(renderer.width)
  renderer.on('resize', layout)
  renderer.once('destroy', () => renderer.off('resize', layout))

  renderer.keyInput.on('keypress', key => {
    if (key.ctrl || key.meta || key.super || key.hyper) {
      return
    }
    // Accept = on keyboards where typing + requires Shift.
    const zoomIn = ['+', '=', 'kpplus', 'kpequal'].includes(key.name)
    const zoomOut = key.name === '-' || key.name === 'kpminus'
    if ((zoomIn && !zoomed) || (zoomOut && zoomed)) {
      zoomed = zoomIn
      legend.refresh(reportLegend('analytics', isMac, zoomed))
      layout(renderer.width)
    }
    if (zoomIn || zoomOut) {
      legend.press(zoomIn ? 'plus' : 'minus')
    } else if (['a', 'up', 'down'].includes(key.name)) {
      legend.press(key.name)
    }
  })
  chartArea.focus()
  return panel as unknown as JSX.Element
}

export async function showNativeTable(
  title: ScreenTitle,
  headers: readonly string[],
  rows: string[][],
  details: (index: number) => string,
): Promise<number | undefined> {
  return await showScreen<number>(
    (_renderer, finish, theme) =>
      mountNativeTable(
        title,
        headers,
        rows,
        details,
        currentCommand(),
        finish,
        theme,
      ),
    { quitKey: 'q', title },
  )
}

export function mountNativeTable(
  title: string,
  headers: readonly string[],
  rows: string[][],
  details: (index: number) => string,
  command: string,
  finish: (index: number) => void,
  theme: Appearance = {},
) {
  const renderer = useRenderer()
  const panel = dashboardPanel(title, renderer, command)
  if (!rows.length) {
    addText(panel, '(no results)')
    mountLegend(
      renderer,
      panel,
      reportLegend('table', isMac).slice(-1),
      () => helpPalette.dark,
    )
  } else {
    // Align columns once, outside the selection and theme handlers. The
    // last column takes the remaining space and needs no padding.
    const widths = headers.slice(0, -1).map(text => text.length)
    const cells = rows.map(row =>
      row.map((value, i) => {
        const text = stripVTControlCharacters(value).trim()
        if (i < widths.length) {
          widths[i] = Math.min(
            renderer.width,
            Math.max(widths[i]!, text.length),
          )
        }
        return text
      }),
    )
    const format = (row: readonly string[]) =>
      row.map((text, i) => text.padEnd(widths[i] ?? 0)).join('  │  ')
    const list = addReportRows(
      renderer,
      panel,
      theme,
      format(headers),
      cells.map(format),
      details,
    )
    list.on(SelectRenderableEvents.ITEM_SELECTED, finish)
  }
  return panel as unknown as JSX.Element
}

type CsvWriter = (file: string) => Promise<string>

function addReportRows(
  renderer: CliRenderer,
  panel: BoxRenderable,
  theme: Appearance,
  headers: string,
  rows: string[],
  detailAt: (index: number) => string,
  csv?: { save: CsvWriter; finish: () => void },
) {
  let colors = helpPalette[theme.appearance ?? renderer.themeMode ?? 'dark']
  const palette = () => colors
  // One inset cell and two cells for the selection marker.
  const headings = addText(panel, '   ' + headers, colors.accent)
  const list = createSelect()
  list.options = rows.map(name => ({ name, description: '' }))
  const paint = styleReportList(list, palette)
  list.flexGrow = 1
  list.minHeight = 2
  insertNode(panel, list)
  const label = addText(panel, reportLabels.details, colors.accent)
  const detail = addText(panel, detailAt(0), '#e3e2e5')
  setProp(detail, 'maxHeight', csv ? '35%' : '45%')
  setProp(detail, 'overflow', 'hidden')
  list.on(SelectRenderableEvents.SELECTION_CHANGED, (index: number) => {
    setProp(detail, 'content', stripVTControlCharacters(detailAt(index)))
  })
  const legend = csv
    ? mountCsvExport(renderer, panel, list, csv.save, csv.finish, palette)
    : mountLegend(renderer, panel, reportLegend('table', isMac), palette)
  renderer.keyInput.on('keypress', key => {
    if (list.focused && (key.name === 'up' || key.name === 'down')) {
      legend.press(key.name)
    }
  })
  paint()
  watchTheme(
    renderer,
    mode => {
      colors = helpPalette[mode]
      setProp(headings, 'fg', colors.accent)
      setProp(label, 'fg', colors.accent)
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
  )
  return panel as unknown as JSX.Element
}

export async function showImageReport(
  table: ImageTable,
  save: CsvWriter,
  command = currentCommand(),
) {
  return await showScreen<void>(
    (_renderer, finish, theme) =>
      mountImageReport(table, save, finish, command, theme),
    { escapeToQuit: false, title: screenTitles.images },
  )
}
