import { stripVTControlCharacters } from 'node:util'

import {
  BoxRenderable,
  ImageRenderable,
  InputRenderableEvents,
  NativeImage,
  RGBA,
  SelectRenderableEvents,
  StyledText,
  TextAttributes,
  TextRenderable,
  createCliRenderer,
  resolveRenderLib,
  setRenderLibPath,
} from '@opentui/core'
import { createElement, insertNode, render, setProp } from '@opentui/solid'

import { formatAnalyticsTrend } from './analytics-chart.mts'

import type { getHelpLogo } from '../utils/terminal/header/render.mts'
import type {
  CliRenderer,
  InputRenderable,
  MouseEvent,
  ScrollBoxRenderable,
  SelectRenderable,
  TextChunk,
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
  ) => JSX.Element,
  { quitKey, signal }: { quitKey?: string; signal?: AbortSignal } = {},
): Promise<Result | undefined> {
  if (signal?.aborted) {
    return undefined
  }
  const renderer = await createCliRenderer({
    screenMode: 'alternate-screen',
    externalOutputMode: 'passthrough',
    consoleMode: 'disabled',
    exitOnCtrlC: false,
    useMouse: true,
  })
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
    void renderer.closed.then(() => {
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
        key.name === 'escape' ||
        key.name === quitKey ||
        (key.ctrl && key.name === 'c')
      ) {
        key.preventDefault()
        finish()
      }
    })

    void render(() => draw(renderer, finish), renderer).catch(error => {
      failure = { error }
      finish()
    })
  })
}

// Translate the foreground and bold styles emitted by the CLI header.
function styledHeader(header: string): StyledText {
  // eslint-disable-next-line no-control-regex -- Split SGR styles from their text.
  const spans = header.split(/\x1b\[([0-9;]*)m/u)
  const chunks: TextChunk[] = []
  let fg: RGBA | undefined
  let attributes = 0
  for (let i = 0; i < spans.length; i += 2) {
    const text = stripVTControlCharacters(spans[i]!)
    if (text) {
      chunks.push({ __isChunk: true, text, attributes, ...(fg && { fg }) })
    }
    const style = spans[i + 1]
    if (!style) {
      continue
    }
    if (style.startsWith('38;2;')) {
      const [, , r, g, b] = style.split(';').map(Number)
      fg = RGBA.fromInts(r!, g!, b!)
    } else if (style === '39') {
      fg = undefined
    } else if (style === '1' || style === '22') {
      attributes = style === '1' ? TextAttributes.BOLD : 0
    } else if (style === '0') {
      attributes = 0
      fg = undefined
    } else if (/^3[0-7]$/u.test(style)) {
      fg = RGBA.fromIndex(Number(style) - 30)
    }
  }
  return new StyledText(chunks)
}

function addHelpLogo(
  renderer: CliRenderer,
  panel: BoxRenderable,
  details: string,
  graphics: ReturnType<typeof getHelpLogo>,
  animate: boolean,
) {
  const { columns, crop, frames, interval, rows } = graphics
  const context = renderer.root.ctx
  const header = new BoxRenderable(context, {
    width: '100%',
    height: rows,
    flexDirection: 'row',
    flexShrink: 0,
    gap: 2,
  })
  const source = NativeImage.decode(Buffer.from(graphics.sheet, 'base64'))
  void renderer.closed.then(() => source.dispose())
  // The last intro frame contains the unlit, resting logo.
  const resting = { ...crop, top: crop.top - crop.height }
  const logo = new ImageRenderable(context, {
    width: columns,
    height: rows,
    fit: 'fit',
    protocol: 'kitty',
    source,
    crop: animate ? crop : resting,
  })
  header.add(logo)
  header.add(
    new TextRenderable(context, {
      content: styledHeader(details),
      height: rows,
      flexGrow: 1,
    }),
  )
  panel.add(header)
  if (animate) {
    let frame = 0
    // Advance on rendered frames so a slow terminal sees the sweep after the
    // initial sprite upload. Navigation stays live while the image loads.
    const stop = renderer.onAnimationTick(1000 / interval, () => {
      frame += 1
      if (frame >= frames) {
        logo.crop = resting
        stop()
      } else {
        logo.crop = { ...crop, top: crop.top + frame * crop.height }
      }
    })
    renderer.once('destroy', stop)
  }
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
): void {
  const command = currentCommand()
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
      restore = setTimeout(() => setProp(label, 'content', command), 3000)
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
  sections: ReadonlyArray<{ title: string; lines: string[] }>,
  header: string | undefined,
  graphics: ReturnType<typeof getHelpLogo> | undefined,
  animate: boolean,
  initialOpenCount: number,
): Promise<boolean> {
  await showScreen(
    renderer => {
      const panel = createPanel(' Socket CLI help ') as BoxRenderable
      setProp(panel, 'height', '100%')
      setProp(panel, 'paddingX', 1)
      if (header && renderer.height >= 10) {
        if (graphics) {
          addHelpLogo(renderer, panel, header, graphics, animate)
        } else {
          panel.add(
            new TextRenderable(renderer.root.ctx, {
              content: styledHeader(header),
              flexShrink: 0,
            }),
          )
        }
      }
      const scroll = createElement('scrollbox') as ScrollBoxRenderable
      setProp(scroll, 'flexGrow', 1)
      setProp(scroll, 'minHeight', 0)
      insertNode(panel, scroll)

      let selected = 0
      const items = sections.map(({ lines, title }, index) => {
        const heading = addText(scroll, '')
        const body = addText(scroll, lines.join('\n').trimEnd())
        const expanded = index < initialOpenCount
        setProp(body, 'visible', expanded)
        setProp(heading, 'onMouseDown', (event: MouseEvent) => {
          if (event.button === 0) {
            select(index)
            toggle()
          }
        })
        return { body, expanded, heading, title }
      })
      function update(index: number) {
        const { expanded, heading, title } = items[index]!
        const marker = index === selected ? '›' : ' '
        setProp(
          heading,
          'content',
          `${marker} ${expanded ? '▾' : '▸'} ${title}`,
        )
        setProp(heading, 'fg', index === selected ? '#57c5ff' : '#f2f7ff')
      }
      function select(index: number) {
        const previous = selected
        selected = Math.max(0, Math.min(index, items.length - 1))
        update(previous)
        update(selected)
        scroll.scrollChildIntoView(items[selected]!.heading.id)
      }
      function toggle() {
        const item = items[selected]!
        item.expanded = !item.expanded
        setProp(item.body, 'visible', item.expanded)
        update(selected)
        scroll.scrollChildIntoView(item.heading.id)
      }
      items.forEach((_item, index) => update(index))
      renderer.keyInput.on('keypress', key => {
        switch (key.name) {
          case 'up':
          case 'down':
            select(selected + (key.name === 'up' ? -1 : 1))
            break
          case 'right':
          case 'left':
            if (items[selected]!.expanded === (key.name === 'right')) {
              break
            }
            toggle()
            break
          case 'return':
          case 'space':
            toggle()
            break
          case 'pageup':
          case 'pagedown':
            scroll.scrollBy(key.name === 'pageup' ? -1 : 1, 'viewport')
            break
          default:
            return
        }
        key.preventDefault()
      })
      addText(
        panel,
        '↑/↓ Choose   Enter Expand/collapse   PgUp/PgDn Scroll   q Quit',
        '#a6bcd0',
      )
      return panel as unknown as JSX.Element
    },
    { quitKey: 'q' },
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

function dashboardPanel(title: string, renderer: CliRenderer) {
  const panel = createPanel(title)
  setProp(panel, 'height', '100%')
  setProp(panel, 'paddingX', 1)
  addCommand(panel, renderer)
  return panel
}

export async function showAnalyticsDashboard(
  sections: ReadonlyArray<{
    heading?: string | undefined
    title: string
    values: Record<string, number>
  }>,
  topAlertTypes: Record<string, number>,
): Promise<void> {
  await showScreen(
    renderer => {
      const panel = dashboardPanel('Socket Alert Analytics', renderer)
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
      addText(heading, 'Top alert types', '#57c5ff')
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
          setProp(addText(grid, heading, '#57c5ff'), 'width', '100%')
        }
        const card = createElement('box')
        const accent = index % 2 === 0 ? '#57c5ff' : '#c4a7ff'
        setProp(card, 'flexDirection', 'column')
        setProp(card, 'flexShrink', 0)
        setProp(card, 'backgroundColor', '#182232')
        setProp(card, 'paddingX', 1)
        insertNode(grid, card)
        setProp(addText(card, title, accent), 'marginBottom', 1)
        const entries = Object.entries(values)
        const plot = addText(card, '', accent)
        const maximum = entries.reduce(
          (max, [, count]) => Math.max(max, count),
          0,
        )
        const ceiling = Math.max(2, Math.ceil(maximum / 2) * 2)
        return { card, ceiling, entries, plot }
      })

      const sharedCeiling = Math.max(2, ...cards.map(card => card.ceiling))
      let zoomed = false
      const controls = addText(panel, '', '#88a6bb')
      const layout = (width: number) => {
        // A circled sign and a low diagonal form the lens and its handle.
        const zoomControl = zoomed ? '- ⊖⸜' : '+ ⊕⸜'
        setProp(
          controls,
          'content',
          `${zoomControl}   ● Sample   ↑/↓ Scroll   q / Esc Quit`,
        )
        // Leave room for the panel border, padding, and scroll indicator.
        const available = Math.max(8, width - 6)
        const columns = available >= 102 ? 2 : 1
        const cardWidth =
          columns === 2 ? Math.floor((available - 2) / 2) : available
        const chartRows = Math.max(1, Math.ceil(cards.length / columns))
        // Allow each alert bar to wrap onto its own row.
        const headerAndFooter = 10 + Math.max(1, topAlerts.length)
        // Each chart also needs a title, title spacing, date labels, and a gutter.
        const room =
          Math.floor((renderer.height - headerAndFooter) / chartRows) - 4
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
          layout(renderer.width)
        }
      })
      chartArea.focus()
      return panel as unknown as JSX.Element
    },
    { quitKey: 'q' },
  )
}

export async function showNativeTable(
  title: string,
  headers: string[],
  rows: string[][],
  details: (index: number) => string,
): Promise<number | undefined> {
  return await showScreen<number>(
    (renderer, finish) => {
      const panel = dashboardPanel(title, renderer)
      addText(panel, headers.join('  │  '), '#57c5ff')
      if (!rows.length) {
        addText(panel, '(no results)')
      } else {
        const list = createSelect()
        setProp(
          list,
          'options',
          rows.map(row => ({
            name: stripVTControlCharacters(row.join('  │  ')),
            description: '',
          })),
        )
        setProp(list, 'flexGrow', 1)
        setProp(list, 'minHeight', 2)
        insertNode(panel, list)
        addText(panel, 'Details', '#57c5ff')
        const detail = addText(panel, details(0))
        setProp(detail, 'maxHeight', '45%')
        setProp(detail, 'overflow', 'hidden')
        list.on(SelectRenderableEvents.SELECTION_CHANGED, (index: number) => {
          setProp(detail, 'content', stripVTControlCharacters(details(index)))
        })
        list.on(SelectRenderableEvents.ITEM_SELECTED, (index: number) => {
          finish(index)
        })
        list.focus()
      }
      addText(panel, '↑/↓ Move   Enter Select   q / Esc Quit', '#88a6bb')
      return panel as unknown as JSX.Element
    },
    { quitKey: 'q' },
  )
}
