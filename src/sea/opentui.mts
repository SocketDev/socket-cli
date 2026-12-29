import { stripVTControlCharacters } from 'node:util'

import {
  BoxRenderable,
  InputRenderableEvents,
  RGBA,
  ScrollBoxRenderable,
  SelectRenderableEvents,
  StyledText,
  TextRenderable,
  bold,
  createCliRenderer,
  fg,
  measureEditText,
  resolveRenderLib,
  setRenderLibPath,
  t,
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
import { mountReportFooter } from './csv-export.mts'
import { addHelpBlockLogo, addHelpLogo, helpDetails } from './help/header.mts'
import { reportShortcut } from './help/modifiers.mts'
import { mountHelp } from './help/panel.mts'
import { watchPointer } from './help/pointer.mts'
import { watchHelpResize } from './help/resize.mts'
import { mountLoginPanel } from './login.mts'
import {
  mountLegend,
  mountReportList,
  terminalScrollOptions,
  watchReportKeys,
  watchTheme,
} from './screen.mts'
import { mountStartChoices } from './start-choices.mts'
import { createAlertBars } from '../utils/terminal/analytics-bars.mts'
import { analyticsPalette } from '../utils/terminal/analytics-palette.mts'
import { createSystemAppearanceReader } from '../utils/terminal/appearance.mts'
import { copyFeedbackMs } from '../utils/terminal/header/art.mts'
import { helpPalette, terminalColors } from '../utils/terminal/help/palette.mts'
import {
  headerLayout,
  helpResizeDelay,
  panelInset,
} from '../utils/terminal/help/resize.mts'
import {
  promptLegend,
  reportLegend,
} from '../utils/terminal/help/shortcuts.mts'
import {
  columnTracks,
  createReportColumns,
  reportColumnSize,
  sortReportRows,
} from '../utils/terminal/report-columns.mts'
import { reportText } from '../utils/terminal/report-csv.mts'
import {
  createFieldExpansion,
  isThreatLinkOrPackage,
  reportDetailParts,
  reportLayout,
  reportPaneGap,
  reportPaneHeight,
  reportTableLayout,
  reportTableRows,
  reportTableTitle,
} from '../utils/terminal/report-layout.mts'
import { screenTitles } from '../utils/terminal/screen-titles.mts'
import { isMac, isSshSession } from '../utils/terminal/session.mts'

import type { CsvExport, CsvWriter } from './csv-export.mts'
import type { LoginOutcome, SignIn } from './login.mts'
import type { Appearance } from './screen.mts'
import type { AlertBar } from '../utils/terminal/analytics-bars.mts'
import type { AnalyticsSeverity } from '../utils/terminal/analytics-palette.mts'
import type { StartChoices } from '../utils/terminal/choices.mts'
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
      startChoices?: StartChoices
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

type ReportHeader = {
  animate: boolean
  details: string
  graphics?: ReturnType<typeof getHelpLogo> | undefined
  color: boolean
  env: NodeJS.ProcessEnv
}

let currentCommand: () => string
let readReportHeader:
  | ((command: string) => ReportHeader | undefined)
  | undefined

export function openNativePromptLibrary(
  library: string,
  getCommand: () => string,
  getReportHeader?: (command: string) => ReportHeader | undefined,
): void {
  currentCommand = getCommand
  readReportHeader = getReportHeader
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
        signal?.removeEventListener('abort', abort)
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

  const label = addText(panel, command, terminalColors.hint)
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
  await showScreen(
    (renderer, finish, { appearance, readAppearance }) => {
      renderer.setMousePointer('default')
      const { panel, screen } = screenPanel(
        renderer,
        'Help',
        command,
        header && renderer.height >= 10
          ? {
              animate,
              color: blockLogo?.color ?? false,
              details: header,
              env,
              graphics,
              compact: !graphics && !blockLogo,
            }
          : undefined,
        true,
      )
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
      watchHelpResize(renderer, screen, graphics, animate)
      return screen as unknown as JSX.Element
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

export async function showLogin(signIn: SignIn, signal: AbortSignal) {
  const command = 'socket login'
  const header = readReportHeader?.(command)
  return await showScreen<LoginOutcome>(
    (renderer, finish, theme) => {
      const { panel, screen } = screenPanel(
        renderer,
        screenTitles.login,
        command,
        header,
      )
      mountLoginPanel(renderer, panel, theme, signIn, finish)
      return screen as unknown as JSX.Element
    },
    {
      escapeToQuit: false,
      signal,
      title: screenTitles.login,
      syncGraphics: Boolean(header?.graphics),
      ...(header && { env: header.env }),
    },
  )
}

export async function showNativePrompt(
  prompt: NativePrompt,
  signal: AbortSignal,
): Promise<number | string | undefined> {
  const start = prompt.kind === 'select' && prompt.startChoices
  if (start) {
    const command = currentCommand()
    const header = readReportHeader?.(command)
    return await showScreen<number>(
      (renderer, finish, theme) => {
        const { panel, screen } = screenPanel(
          renderer,
          start.title,
          command,
          header,
        )
        const body = new ScrollBoxRenderable(renderer.root.ctx, {
          ...terminalScrollOptions,
          flexGrow: 1,
          minHeight: 0,
        })
        panel.add(body)
        body.add(
          new TextRenderable(renderer.root.ctx, {
            content: start.question,
            fg: terminalColors.text,
            marginBottom: 1,
            flexShrink: 0,
          }),
        )
        let colors =
          helpPalette[theme.appearance ?? renderer.themeMode ?? 'dark']
        const palette = () => colors
        const choices = mountStartChoices(
          renderer,
          body,
          start.choices,
          start.action,
          palette,
          finish,
          prompt.selectedIndex,
        )
        const legend = mountLegend(
          renderer,
          panel,
          promptLegend(isMac, start.action),
          palette,
        )
        renderer.keyInput.on('keypress', key => {
          if (key.ctrl || key.meta || key.super || key.hyper) {
            return
          }
          if (
            (key.name === 'return' || key.name === 'enter') &&
            !key.repeated
          ) {
            finish(choices.index)
          } else if (key.name === 'up' || key.name === 'down') {
            choices.move(key.name === 'up' ? -1 : 1)
            legend.press(key.name)
          }
        })
        watchTheme(
          renderer,
          mode => {
            colors = helpPalette[mode]
            choices.paint()
            legend.refresh()
          },
          theme,
        )
        return screen as unknown as JSX.Element
      },
      {
        signal,
        quitKey: 'q',
        syncGraphics: Boolean(header?.graphics),
        ...(header && { env: header.env }),
      },
    )
  }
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

// The header sits above the border. Only the command body scrolls.
function screenPanel(
  renderer: CliRenderer,
  title: string,
  command: string,
  header?: ReportHeader & { compact?: boolean },
  help = false,
) {
  const screen = new BoxRenderable(renderer.root.ctx, {
    width: '100%',
    height: '100%',
    flexDirection: 'column',
    backgroundColor: terminalColors.bg,
  })
  const panel = createPanel(' ' + title + ' ') as BoxRenderable
  panel.borderStyle = 'rounded'
  panel.borderColor = terminalColors.border
  panel.backgroundColor = terminalColors.bg
  panel.titleColor = terminalColors.label
  panel.flexGrow = 1
  panel.minHeight = 0
  panel.paddingX = panelInset + Number(help && !!header?.graphics)
  if (header) {
    addScreenHeader(renderer, screen, command, header, help)
  } else if (!help) {
    addCommand(screen, renderer, command)
  }
  screen.add(panel)
  return { panel, screen }
}

function addScreenHeader(
  renderer: CliRenderer,
  screen: BoxRenderable,
  command: string,
  header: ReportHeader & { compact?: boolean },
  help: boolean,
) {
  const { animate, color, details, env, graphics } = header
  const localClipboard = isMac && !isSshSession(env)
  if (header.compact) {
    screen.add(helpDetails(renderer, details, command, localClipboard, screen))
    return
  }
  const { header: row, logo } = graphics
    ? addHelpLogo(renderer, screen, details, command, graphics, {
        animate,
        env,
        localClipboard,
      })
    : addHelpBlockLogo(renderer, screen, details, command, localClipboard, {
        animate,
        color,
        env,
      })
  function fitHeader() {
    const { padding, visible } = headerLayout(renderer.width, renderer.height)
    logo.visible = visible
    row.marginY = padding
  }
  fitHeader()
  renderer.on('resize', fitHeader)
  renderer.once('destroy', () => renderer.off('resize', fitHeader))
  if (graphics && !help) {
    watchHelpResize(renderer, screen, graphics, animate, process.stdout, false)
  }
}

function showReportScreen(
  title: ScreenTitle,
  command: string,
  mount: (
    finish: () => void,
    theme: Appearance,
    header?: ReportHeader,
  ) => JSX.Element,
) {
  const header = readReportHeader?.(command)
  return showScreen<void>((_, finish, theme) => mount(finish, theme, header), {
    escapeToQuit: false,
    reportModifiers: true,
    syncGraphics: Boolean(header?.graphics),
    ...(header && { env: header.env }),
    title,
  })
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
  const command = currentCommand()
  await showReportScreen(
    screenTitles.analytics,
    command,
    (finish, theme, header) =>
      mountAnalyticsDashboard(
        sections,
        topAlertTypes,
        command,
        theme,
        { save, finish, report: 'analytics' },
        header,
        header?.animate ?? !process.env['NO_MOTION'],
      ),
  )
}

export function mountAnalyticsDashboard(
  sections: AnalyticsSections,
  topAlertTypes: Record<string, number>,
  command: string,
  theme: Appearance = {},
  csv?: CsvExport,
  header?: ReportHeader,
  animate = false,
) {
  const renderer = useRenderer()
  const { panel, screen } = screenPanel(
    renderer,
    screenTitles.analytics,
    command,
    header,
  )
  const appearance = theme.appearance ?? renderer.themeMode ?? 'dark'
  let colors = helpPalette[appearance]
  let chartColors = analyticsPalette[appearance]
  const chartArea = new ScrollBoxRenderable(renderer.root.ctx, {
    flexGrow: 1,
    flexShrink: 1,
    minHeight: 0,
    ...terminalScrollOptions,
  })
  panel.add(chartArea)

  const alertRow = new BoxRenderable(renderer.root.ctx, {
    flexDirection: 'row',
    columnGap: 2,
    flexShrink: 0,
    marginBottom: 1,
  })
  chartArea.add(alertRow)
  const alertTitle = new TextRenderable(renderer.root.ctx, {
    flexShrink: 0,
    selectable: false,
  })
  alertRow.add(alertTitle)
  const headings: TextRenderable[] = []
  const bars = new BoxRenderable(renderer.root.ctx, {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: 2,
    flexGrow: 1,
    minWidth: 0,
  })
  alertRow.add(bars)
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
  const rankLabels = topAlerts.map(({ name }, index) => {
    const label = new TextRenderable(renderer.root.ctx, {
      fg: name === 'Malware' ? '#ff7878' : terminalColors.hint,
      flexShrink: 0,
      visible: index < 2,
    })
    bars.add(label)
    return label
  })
  if (!rankLabels.length) {
    addText(bars, 'No alerts for this period')
  }
  const intro = createAlertBars()
  renderer.once('destroy', intro.dispose)
  let alertBars: AlertBar[] = []
  let lastWidth = 0
  const hiddenLabels = rankLabels.slice(2)
  let expanded = false
  let headingText = ''
  function paintAlertTitle() {
    const arrow = expanded ? '▼ ' : '▶ '
    alertTitle.content = (hiddenLabels.length ? arrow : '') + headingText
    alertTitle.fg = hiddenLabels.length ? colors.shortcut : chartColors.labels
  }
  function toggleAlerts() {
    expanded = !expanded
    for (const label of hiddenLabels) {
      label.visible = expanded
    }
    paintAlertTitle()
    intro.show(expanded ? alertBars : alertBars.slice(0, 2), animate)
  }
  if (hiddenLabels.length) {
    alertTitle.onMouseOver = () => renderer.setMousePointer('pointer')
    alertTitle.onMouseOut = () => renderer.setMousePointer('default')
    alertTitle.onMouseDown = event => {
      if (event.button === 0 && inDashboard()) {
        // A click should not leave the keyboard highlight on the chart.
        event.preventDefault()
        chartArea.focus()
        // Setting a border color also enables a hidden OpenTUI border.
        if (panel.border) {
          panel.borderColor = terminalColors.border
        }
        toggleAlerts()
      }
    }
    renderer.keyInput.on('keypress', key => {
      if (inDashboard() && reportShortcut(key, 'a') && !key.repeated) {
        key.preventDefault()
        toggleAlerts()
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

  const cards = sections.map(({ heading, severity, title, values }) => {
    if (heading) {
      const [before, branch, after] = heading.split(/\b(main)\b/u)
      const label = new TextRenderable(renderer.root.ctx, {
        content: branch ? t`${before!}${bold(branch)}${after!}` : heading,
        fg: chartColors.labels,
        flexShrink: 0,
        width: '100%',
      })
      grid.add(label)
      headings.push(label)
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
  const updateLegend = mountReportFooter(renderer, panel, csv, {
    focus: () => chartArea.focus(),
    groups: () => reportLegend('analytics'),
    palette: () => colors,
  })
  const actions: Array<{
    link: TextRenderable
    activate: () => void | Promise<void>
  }> = []
  if (hiddenLabels.length) {
    actions.push({ link: alertTitle, activate: toggleAlerts })
  }
  if ('exportLink' in updateLegend) {
    actions.push({ link: updateLegend.exportLink, activate: updateLegend.edit })
  }
  const stops = [chartArea, ...actions.map(action => action.link)]
  function inDashboard() {
    return stops.some(stop => stop.focused)
  }
  for (const { link } of actions) {
    link.focusable = true
    link.on('focused', () => {
      panel.borderColor = terminalColors.border
      link.bg = colors.hover
      if (link === alertTitle) {
        chartArea.scrollChildIntoView(alertRow)
      }
    })
    link.on('blurred', () => {
      link.bg = undefined
    })
  }
  renderer.keyInput.on('keypress', key => {
    if (
      key.defaultPrevented ||
      key.ctrl ||
      key.meta ||
      key.super ||
      key.hyper
    ) {
      return
    }
    const index = stops.findIndex(stop => stop.focused)
    if (index < 0) {
      return
    }
    if (key.name === 'tab') {
      key.preventDefault()
      const next = (index + (key.shift ? -1 : 1) + stops.length) % stops.length
      stops[next]!.focus()
      if (!next) {
        panel.borderColor = colors.shortcut
      }
    } else if (
      index &&
      (key.name === 'return' || key.name === 'enter' || key.name === 'space')
    ) {
      key.preventDefault()
      if (!key.repeated) {
        void actions[index - 1]!.activate()
      }
    } else if (index && (key.name === 'up' || key.name === 'down')) {
      chartArea.focus()
      panel.borderColor = colors.shortcut
      chartArea.scrollBy(key.name === 'up' ? -1 : 1)
    }
  })
  const layout = (width: number) => {
    // Leave room for the panel border, padding, and scroll indicator.
    const available = Math.max(8, width - 6)
    const columns = available >= 102 ? 2 : 1
    const cardWidth =
      columns === 2 ? Math.floor((available - 2) / 2) : available
    const chartRows = Math.max(1, Math.ceil(cards.length / columns))
    headingText = available >= 40 ? 'Top alert types' : 'Alerts'
    paintAlertTitle()
    const space = available - alertTitle.plainText.length - 2
    const ranks = space >= 50 && topAlerts.length > 1 ? 2 : 1
    const rankWidth = Math.max(1, Math.floor((space - (ranks - 1) * 2) / ranks))
    if (lastWidth !== rankWidth) {
      lastWidth = rankWidth
      intro.finish()
      const nameWidth = Math.min(22, Math.max(1, Math.floor(rankWidth * 0.55)))
      const barWidth = Math.max(1, rankWidth - nameWidth - countWidth - 2)
      alertBars = topAlerts.map(({ count, name }, index) => {
        const label = rankLabels[index]!
        const caption =
          name.length > nameWidth ? name.slice(0, nameWidth - 1) + '…' : name
        const prefix = caption.padEnd(nameWidth) + ' '
        const suffix = ' ' + String(count).padStart(countWidth)
        const cells = Math.round((Math.max(0, count) / maxAlert) * barWidth)
        const draw: AlertBar['draw'] = (bar, tip) => {
          if (!tip) {
            label.content = prefix + bar.padEnd(barWidth) + suffix
            return
          }
          const ink = RGBA.clone(label.fg)
          ink.a = tip.opacity
          const tail = ' '.repeat(barWidth - bar.length - 1) + suffix
          label.content = t`${prefix + bar}${fg(ink)(tip.glyph)}${tail}`
        }
        label.width = rankWidth
        draw('━'.repeat(cells))
        return { cells, draw }
      })
    }
    const headerAndFooter = 9 + Math.max(1, Math.ceil(topAlerts.length / ranks))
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
  intro.show(alertBars.slice(0, 2), animate)
  watchTheme(
    renderer,
    mode => {
      colors = helpPalette[mode]
      chartColors = analyticsPalette[mode]
      for (const { link } of actions) {
        if (link.focused) {
          link.bg = colors.hover
        }
      }
      for (const heading of headings) {
        heading.fg = chartColors.labels
      }
      for (const { card, label, latest, severity } of cards) {
        setProp(card, 'backgroundColor', chartColors.surface)
        setProp(label, 'fg', chartColors[severity])
        setProp(latest, 'fg', chartColors[severity])
      }
      layout(renderer.width)
      updateLegend.refresh()
    },
    theme,
  )
  renderer.on('resize', layout)
  renderer.once('destroy', () => renderer.off('resize', layout))

  watchReportKeys(renderer, updateLegend, inDashboard, direction => {
    const next = direction > 0
    if (next !== zoomed) {
      zoomed = next
      layout(renderer.width)
    }
  })
  chartArea.focus()
  return screen as unknown as JSX.Element
}

export async function showNativeTable(
  title: TableReportTitle,
  rows: string[][],
  details: (index: number) => string,
  save: CsvWriter,
  dateAt?: (index: number) => string,
): Promise<void> {
  const command = currentCommand()
  await showReportScreen(title, command, (finish, theme, header) =>
    mountNativeTable(
      title,
      rows,
      details,
      command,
      theme,
      {
        save,
        finish,
        report: title === screenTitles.auditLog ? 'audit-log' : 'threat-feed',
      },
      header,
      dateAt,
    ),
  )
}

export function mountNativeTable(
  title: TableReportTitle,
  rows: string[][],
  details: (index: number) => string,
  command: string,
  theme: Appearance = {},
  csv?: CsvExport,
  header?: ReportHeader,
  dateAt?: (index: number) => string,
) {
  const renderer = useRenderer()
  const { panel, screen } = screenPanel(
    renderer,
    reportTableTitle(title, rows.length),
    command,
    header,
  )
  if (!rows.length) {
    addText(panel, '(no results)')
    let colors = helpPalette[theme.appearance ?? renderer.themeMode ?? 'dark']
    const footer = mountReportFooter(renderer, panel, csv, {
      groups: () => reportLegend('empty'),
      palette: () => colors,
    })
    watchTheme(
      renderer,
      mode => {
        colors = helpPalette[mode]
        footer.refresh()
      },
      theme,
    )
  } else {
    addReportRows(
      renderer,
      panel,
      theme,
      title,
      reportTableRows(title, rows),
      details,
      csv,
      dateAt,
    )
  }
  return screen as unknown as JSX.Element
}

let reportSegmenter: Intl.Segmenter | undefined
const printableAscii = /^[ -~]*$/u

// The renderer counts cells, so a wide glyph can take two columns and a
// combining mark can share one. Most names and URLs only need an ASCII slice.
export function fitReportCell(
  value: string,
  columns: number,
  widthMethod: CliRenderer['widthMethod'],
  pad = true,
) {
  if (columns <= 0) {
    return ''
  }
  const ascii = printableAscii.test(value)
  const text = ascii ? value : reportText(value)
  const width = ascii ? text.length : measureEditText(text, { widthMethod })
  if (width <= columns) {
    return pad ? text + ' '.repeat(columns - width) : text
  }
  if (ascii) {
    return text.slice(0, columns - 1) + '…'
  }
  let used = 0
  let prefix = ''
  reportSegmenter ??= new Intl.Segmenter()
  for (const { segment } of reportSegmenter.segment(text)) {
    const cells = measureEditText(segment, { widthMethod })
    if (used + cells >= columns) {
      break
    }
    prefix += segment
    used += cells
  }
  return prefix + '…' + (pad ? ' '.repeat(columns - used - 1) : '')
}

const reportDetailColors = {
  label: terminalColors.hint,
  separator: terminalColors.border,
  value: terminalColors.text,
}

function addReportRows(
  renderer: CliRenderer,
  panel: BoxRenderable,
  theme: Appearance,
  title: TableReportTitle,
  rows: string[][],
  detailAt: (index: number) => string,
  csv: CsvExport | undefined,
  dateAt?: (index: number) => string,
) {
  let colors = helpPalette[theme.appearance ?? renderer.themeMode ?? 'dark']
  const palette = () => colors
  const ctx = renderer.root.ctx
  const body = new BoxRenderable(ctx, {
    flexDirection: 'column',
    flexGrow: 1,
    flexShrink: 1,
    minHeight: 0,
  })
  const paneOptions = {
    flexDirection: 'column',
    flexShrink: 1,
    minHeight: 2,
    minWidth: 0,
  } as const
  const tablePane = new BoxRenderable(ctx, { ...paneOptions, flexGrow: 1 })
  const detailPane = new BoxRenderable(ctx, paneOptions)
  panel.add(body)
  body.add(tablePane)
  body.add(detailPane)
  const view = reportTableLayout[title]
  const sizes = view.headers.map((name, index) =>
    reportColumnSize(
      name,
      rows.map(row => row[index]!),
      index === view.headers.length - 1,
      value =>
        printableAscii.test(value)
          ? value.length
          : measureEditText(reportText(value), {
              widthMethod: renderer.widthMethod,
            }),
    ),
  )
  const columns = createReportColumns(sizes)
  let tracks: number[] = []
  const original = rows.map((_, index) => index)
  let order = original
  let formatted: SelectRenderable['options'] = []
  let renderedOrder = original
  const headings = addText(tablePane, '', terminalColors.hint)
  const list = createSelect()
  const paint = mountReportList(tablePane, list, palette)
  const label = addText(detailPane, view.details, colors.accent)
  const detail = addText(detailPane, '', terminalColors.text) as TextRenderable
  const threat = title === screenTitles.threatFeed
  const expansion = createFieldExpansion()
  let detailWidth = 0
  const detailsContent = (index: number, fullView = false) => {
    let text = stripVTControlCharacters(detailAt(order[index]!))
    if (threat && !fullView) {
      text = text
        .split('\n')
        .map((line, row) => {
          if (!isThreatLinkOrPackage(line)) {
            return line
          }
          const fitted = fitReportCell(
            line,
            detailWidth,
            renderer.widthMethod,
            false,
          )
          return expansion.update(row, fitted !== line) ? line : fitted
        })
        .join('\n')
    }
    return new StyledText(
      reportDetailParts(text)
        .filter(part => part.text)
        .map(part => fg(reportDetailColors[part.kind])(part.text)),
    )
  }
  if (threat) {
    detail.onMouseDown = event => {
      if (event.button !== 0 || !list.focused) {
        return
      }
      // Wrapped rows all belong to the same field.
      const [row] = detail.getLineSources(event.y - detail.y, 1)
      if (row === undefined || expansion.toggle(row) === undefined) {
        return
      }
      detail.content = detailsContent(list.getSelectedIndex())
    }
  } else {
    detail.content = detailsContent(0)
  }
  setProp(detail, 'maxHeight', '100%')
  setProp(detail, 'flexShrink', 1)
  setProp(detail, 'overflow', 'hidden')
  const full = csv
    ? new ScrollBoxRenderable(ctx, {
        visible: false,
        flexGrow: 1,
        flexShrink: 1,
        minHeight: 1,
        ...terminalScrollOptions,
      })
    : undefined
  const fullDetail = full
    ? (addText(full, '', terminalColors.text) as TextRenderable)
    : undefined
  if (full) {
    detailPane.add(full)
  }
  let expanded = false
  const groups = () => reportLegend(expanded ? 'details' : 'table')
  const showDetails =
    full &&
    fullDetail &&
    ((open: boolean) => {
      expanded = open
      expansion.clear()
      tablePane.visible = !open
      layout(renderer.width)
      setProp(detail, 'visible', !open)
      setProp(full, 'visible', open)
      if (open) {
        fullDetail.content = detailsContent(list.getSelectedIndex(), true)
        full.scrollTo(0)
        full.focus()
      } else {
        list.focus()
      }
      legend.refresh(groups())
    })
  function layout(width: number) {
    const layout = reportLayout(width)
    const { sideBySide, sideWidth, tableWidth } = layout
    const wide = sideBySide && !expanded
    const pane = detailPane
    body.flexDirection = wide ? 'row' : 'column'
    pane.width = wide ? sideWidth : '100%'
    pane.paddingLeft = wide ? reportPaneGap : 0
    pane.borderColor = terminalColors.rule
    pane.border = wide ? ['left'] : expanded ? [] : ['top']
    pane.flexGrow = expanded ? 1 : 0
    pane.maxHeight = wide || expanded ? '100%' : `${reportPaneHeight.table}%`
    pane.marginTop = wide || expanded ? 0 : 1
    tablePane.paddingRight = wide ? 1 : 0
    if (expanded) {
      return
    }
    if (threat) {
      detailWidth = wide ? sideWidth - 1 - reportPaneGap : tableWidth
      detail.content = detailsContent(list.getSelectedIndex())
    }
    updateColumns(layout)
  }

  // A sort or divider drag only changes the table. Leave the selected
  // detail and its open fields alone until the record or pane changes.
  let lastResizedColumn: number | undefined
  function updateColumns(layout = reportLayout(renderer.width)) {
    const { hasDate, sideBySide, tableWidth } = layout
    const availableCells = tableWidth - (sideBySide ? 5 : 4)
    const visible = hasDate ? sizes : sizes.slice(0, 2)
    // Terminal rows cannot scroll sideways. Keep room for the other fields
    // and the full date when a resize leaves fewer cells than requested.
    const minimum = visible.reduce((total, size) => total + size.minimum, 0)
    let spare = Math.max(0, availableCells - minimum)
    const bounded = visible.map((_, index) => columns.widths[index] ?? null)
    const priority = visible
      .map((_, index) => index)
      .sort((a, b) =>
        a === lastResizedColumn ? -1 : b === lastResizedColumn ? 1 : a - b,
      )
    for (const index of priority) {
      const { longest, minimum } = visible[index]!
      const width = bounded[index]
      const requested =
        width === 'fit' && longest !== undefined ? longest + 2 : width
      if (typeof requested !== 'number') {
        continue
      }
      const extra = Math.min(spare, Math.max(0, requested - minimum))
      spare -= extra
      bounded[index] = minimum + extra
    }
    const next =
      availableCells < minimum
        ? [Math.floor(availableCells / 2), Math.ceil(availableCells / 2)]
        : columnTracks(visible, bounded, availableCells)
    const resized =
      tracks.length !== next.length ||
      next.some((size, i) => size !== tracks[i])
    if (!resized && renderedOrder === order) {
      return
    }
    renderedOrder = order
    tracks = next
    const cells = tracks.map((track, index) =>
      Math.max(1, track - (index === tracks.length - 1 ? 0 : 2)),
    )
    const format = (values: readonly string[]) => {
      let line = ''
      for (let i = 0; i < cells.length; i++) {
        if (i) {
          line += '  '
        }
        line += fitReportCell(values[i] ?? '', cells[i]!, renderer.widthMethod)
      }
      return line
    }
    // Reuse the existing row text on sort. Keep only the latest widths.
    if (resized) {
      formatted = rows.map(row => ({
        name: '  ' + format(row),
        description: '',
      }))
    }
    const headers = view.headers.map((label, i) =>
      columns.sortColumn === i
        ? label + (columns.direction > 0 ? ' ↑' : ' ↓')
        : label,
    )
    setProp(headings, 'content', '   ' + format(headers))
    list.options =
      order === original ? formatted : order.map(index => formatted[index]!)
  }

  // Click a label to sort. Drag its trailing gap or double-click it to fit.
  let drag: { index: number; x: number; start: number } | undefined
  let lastGap: { index: number; time: number; x: number } | undefined
  const heading = headings as TextRenderable
  heading.selectable = false
  heading.onMouseDown = event => {
    drag = undefined
    if (event.button !== 0 || !list.focused) {
      return
    }
    let x = event.x - heading.x - 3
    for (const [index, track] of tracks.entries()) {
      if (x < 0) {
        break
      }
      if (x >= track) {
        x -= track
        continue
      }
      if (
        x <
        view.headers[index]!.length + (columns.sortColumn === index ? 2 : 0)
      ) {
        lastGap = undefined
        const selected = order[list.getSelectedIndex()]!
        columns.sort(index)
        const timestamp = index === view.headers.length - 1 ? dateAt : undefined
        order = sortReportRows(
          original,
          columns.direction,
          timestamp ?? (i => rows[i]![index]!),
          Boolean(timestamp),
        )
        updateColumns()
        list.setSelectedIndex(order.indexOf(selected))
      } else {
        const time = Date.now()
        if (
          lastGap?.index === index &&
          Math.abs(lastGap.x - event.x) <= 1 &&
          time - lastGap.time < 400
        ) {
          lastGap = undefined
          columns.widths[index] = 'fit'
          lastResizedColumn = index
          updateColumns()
        } else {
          lastGap = { index, time, x: event.x }
          drag = { index, x: event.x, start: track }
        }
      }
      break
    }
  }
  heading.onMouseDrag = event => {
    if (!drag || !list.focused) {
      return
    }
    lastGap = undefined
    const { index, start, x } = drag
    if (columns.resize(index, start + event.x - x, i => tracks[i]!)) {
      lastResizedColumn = index
      updateColumns()
    }
  }
  heading.onMouseDragEnd = heading.onMouseUp = () => {
    drag = undefined
  }
  layout(renderer.width)
  renderer.on('resize', layout)
  renderer.once('destroy', () => renderer.off('resize', layout))
  let activeRow = order[list.getSelectedIndex()]
  list.on(SelectRenderableEvents.SELECTION_CHANGED, (index: number) => {
    if (activeRow === order[index]) {
      return
    }
    activeRow = order[index]
    expansion.clear()
    detail.content = detailsContent(index)
  })
  if (showDetails) {
    list.on(SelectRenderableEvents.ITEM_SELECTED, () => showDetails(true))
  }
  const legend = mountReportFooter(renderer, panel, csv, {
    focus: () => (expanded && full ? full : list).focus(),
    palette,
    groups,
    back() {
      if (!expanded) {
        return false
      }
      showDetails?.(false)
      return true
    },
  })
  watchReportKeys(
    renderer,
    legend,
    () => list.focused || Boolean(full?.focused),
  )
  paint()
  watchTheme(
    renderer,
    mode => {
      colors = helpPalette[mode]
      setProp(label, 'fg', colors.accent)
      paint()
      legend.refresh()
    },
    theme,
  )
  list.focus()
  return list
}
