import {
  BoxRenderable,
  RGBA,
  ScrollBarRenderable,
  StyledText,
  TextRenderable,
} from '@opentui/core'

import { watchSystemAppearance } from '../utils/terminal/appearance.mts'
import {
  terminalColors,
  terminalScrollbar,
} from '../utils/terminal/help/palette.mts'
import { headerLayout, legendGap } from '../utils/terminal/help/resize.mts'
import {
  shortcutFeedback,
  zoomDirection,
} from '../utils/terminal/help/shortcuts.mts'

import type { SystemAppearanceReader } from '../utils/terminal/appearance.mts'
import type { helpPalette } from '../utils/terminal/help/palette.mts'
import type { LegendGroup } from '../utils/terminal/help/shortcuts.mts'
import type {
  CliRenderer,
  ScrollBoxOptions,
  SelectRenderable,
  TextChunk,
} from '@opentui/core'

type Theme = keyof typeof helpPalette
export type Palette = (typeof helpPalette)[Theme]
export type Appearance = {
  appearance?: Theme | undefined
  readAppearance?: SystemAppearanceReader | undefined
}

const trackOptions = {
  backgroundColor: terminalScrollbar.track,
  foregroundColor: terminalScrollbar.thumb,
}
export const terminalScrollOptions = {
  scrollX: false,
  scrollY: true,
  contentOptions: { paddingRight: terminalScrollbar.gutter },
  scrollbarOptions: { trackOptions },
} satisfies ScrollBoxOptions

function legendChunk(text: string, fg: RGBA): TextChunk {
  return { __isChunk: true, text, fg, attributes: 0 }
}

export function mountLegend(
  renderer: CliRenderer,
  panel: BoxRenderable,
  groups: LegendGroup[],
  palette: () => Palette,
  links?: BoxRenderable,
  onPress?: (key: string) => void,
) {
  const labels = RGBA.fromHex(terminalColors.label)
  const footer = new TextRenderable(renderer.root.ctx, {
    selectable: false,
    flexShrink: 0,
  })
  let pressed = ''
  function renderLegend() {
    const colors = palette()
    const idle = RGBA.fromHex(colors.shortcut)
    const active = RGBA.fromHex(colors.accent)
    const chunks: TextChunk[] = []
    for (const { action, keys } of groups) {
      if (chunks.length) {
        chunks.push(legendChunk(' '.repeat(legendGap), labels))
      }
      for (const [name, label] of Object.entries(keys)) {
        chunks.push(legendChunk(label, pressed === name ? active : idle))
      }
      chunks.push(legendChunk(' ' + action, labels))
    }
    footer.content = new StyledText(chunks)
  }
  renderLegend()
  const row = new BoxRenderable(renderer.root.ctx, {
    width: '100%',
    flexDirection: 'row',
    flexWrap: 'wrap',
    flexShrink: 0,
    columnGap: 2,
  })
  function fitPanel() {
    const { padding } = headerLayout(renderer.width, renderer.height)
    panel.paddingY = padding
    row.marginTop = padding
  }
  fitPanel()
  renderer.on('resize', fitPanel)
  row.add(footer)
  if (links) {
    row.add(links)
  }
  panel.add(row)
  const feedback = shortcutFeedback(name => {
    pressed = name
    onPress?.(name)
    renderLegend()
  })
  renderer.once('destroy', () => {
    renderer.off('resize', fitPanel)
    feedback.dispose()
  })
  return {
    ...feedback,
    row,
    refresh(next = groups) {
      groups = next
      renderLegend()
    },
  }
}

// OpenTUI moves the selection. Only flash the key while the report has focus.
export function watchReportKeys(
  renderer: CliRenderer,
  legend: { press: (key: string) => void },
  focused: () => boolean,
  zoom?: (direction: number) => void,
) {
  renderer.keyInput.on('keypress', key => {
    if (!focused() || key.ctrl || key.meta || key.super || key.hyper) {
      return
    }
    if (key.name === 'up' || key.name === 'down') {
      legend.press(key.name)
    } else if (zoom) {
      const direction = zoomDirection(key.name)
      if (direction) {
        zoom(direction)
        legend.press(direction > 0 ? 'plus' : 'minus')
      }
    }
  })
}

export function watchTheme(
  renderer: CliRenderer,
  updatePalette: (theme: Theme) => void,
  { appearance, readAppearance }: Appearance = {},
) {
  let stopPolling = readAppearance
    ? watchSystemAppearance(appearance, updatePalette, readAppearance)
    : undefined
  function stopFallback() {
    stopPolling?.()
    stopPolling = undefined
  }
  if (stopPolling) {
    renderer.once('destroy', stopFallback)
  }

  // OpenTUI also emits theme_mode for its initial OSC 11 query. Only a
  // subsequent change or a mode 2031 notification proves live support.
  let previous = renderer.themeMode
  function onBackground(theme: Theme) {
    if (previous && previous !== theme) {
      stopFallback()
    }
    previous = theme
    if (!stopPolling || !appearance) {
      updatePalette(theme)
    }
  }
  renderer.on('theme_mode', onBackground)
  renderer.prependInputHandler(sequence => {
    if (sequence === '\x1b[?997;1n' || sequence === '\x1b[?997;2n') {
      // The explicit scheme takes precedence over inferred background colors.
      renderer.off('theme_mode', onBackground)
      stopFallback()
      updatePalette(sequence === '\x1b[?997;1n' ? 'dark' : 'light')
    }
    return false
  })
}

// All report lists use one line per item. OpenTUI centers the selection
// while scrolling, then pins the first and last page at either end.
export function mountReportList(
  parent: BoxRenderable,
  list: SelectRenderable,
  palette: () => Palette,
  rowAction?: {
    start: () => number
    cell: (
      index: number,
      hover?: boolean,
    ) =>
      | {
          label: string
          color: string
        }
      | undefined
    click: (index: number, cell?: { x: number; y: number }) => void
  },
) {
  list.showDescription = false
  list.showSelectionIndicator = false
  list.showScrollIndicator = false
  list.focusedTextColor = list.textColor = terminalColors.text
  list.focusedBackgroundColor = list.backgroundColor = terminalColors.bg
  let hover = -1
  let overAction = false
  function offset() {
    return Math.max(
      0,
      Math.min(
        list.getSelectedIndex() - Math.floor(list.height / 2),
        list.options.length - list.height,
      ),
    )
  }
  const wrapper = new BoxRenderable(parent.ctx, {
    flexDirection: 'row',
    flexGrow: 1,
    flexShrink: 1,
    minHeight: 2,
    ...(rowAction && { maxHeight: Math.max(2, list.options.length) }),
  })
  let syncing = false
  const bar = new ScrollBarRenderable(parent.ctx, {
    orientation: 'vertical',
    width: 1,
    marginLeft: terminalScrollbar.gutter,
    trackOptions,
    onChange(position) {
      if (!syncing) {
        list.setSelectedIndex(
          Math.min(
            list.options.length - 1,
            position + Math.floor(list.height / 2),
          ),
        )
      }
    },
  })
  bar.viewportSize = 1
  list.flexGrow = 1
  list.flexShrink = 1
  list.minWidth = 0
  wrapper.add(list)
  wrapper.add(bar)
  parent.add(wrapper)
  function syncScrollbar() {
    if (bar.isDestroyed) {
      return
    }
    syncing = true
    bar.viewportSize = Math.max(1, list.height)
    bar.scrollSize = list.options.length
    bar.scrollPosition = offset()
    syncing = false
  }
  function point(row: number, active = false) {
    if (hover !== row || overAction !== active) {
      hover = row
      overAction = active
      list.requestRender()
    }
  }
  function onAction(index: number, column: number) {
    if (!rowAction) {
      return false
    }
    const cell = rowAction.cell(index)
    const x = column - list.x - 3 - rowAction.start()
    return Boolean(
      cell &&
        x >= cell.label.length - cell.label.trimStart().length &&
        x < cell.label.length,
    )
  }
  list.onMouseMove = event => {
    const row = event.y - list.y
    point(row, onAction(offset() + row, event.x))
  }
  list.onMouseOut = () => point(-1)
  list.onMouseDown = event => {
    if (event.button === 0 && list.focused) {
      const index = offset() + event.y - list.y
      if (list.options[index]) {
        list.setSelectedIndex(index)
        // Selecting a row can scroll it to the center of the list.
        rowAction?.click(
          index,
          onAction(index, event.x)
            ? { x: event.x, y: list.y + index - offset() }
            : undefined,
        )
      }
    }
  }
  list.on('selectionChanged', () => {
    point(-1)
    syncScrollbar()
  })
  let viewportSize = 0
  let rowCount = 0
  list.renderAfter = buffer => {
    if (viewportSize !== list.height || rowCount !== list.options.length) {
      viewportSize = list.height
      rowCount = list.options.length
      // Updating the scrollbar can relayout the row after the current paint.
      queueMicrotask(syncScrollbar)
    }
    if (!list.height || list.width < 5) {
      return
    }
    const selected = list.getSelectedIndex()
    const first = offset()
    const colors = palette()
    if (list.options[selected] && selected - first < list.height) {
      buffer.drawText(
        '•',
        list.x + 1,
        list.y + selected - first,
        RGBA.fromHex(colors.accent),
        RGBA.fromHex(colors.fill),
      )
    }
    const index = first + hover
    const row = list.options[index]
    if (
      hover >= 0 &&
      hover < list.height &&
      list.focused &&
      row &&
      index !== selected
    ) {
      const y = list.y + hover
      const bg = RGBA.fromHex(colors.hover)
      const width = list.width
      buffer.fillRect(list.x, y, width, 1, bg)
      buffer.drawTextFit(
        '• ' + row.name.slice(2),
        list.x + 1,
        y,
        width - 1,
        RGBA.fromHex(colors.shortcut),
        bg,
      )
    }
    if (rowAction) {
      const x = 3 + rowAction.start()
      for (let y = 0; y < list.height && first + y < list.options.length; y++) {
        const cell = rowAction.cell(first + y, y === hover && overAction)
        if (cell && x + cell.label.length <= list.width) {
          buffer.drawText(
            cell.label,
            list.x + x,
            list.y + y,
            RGBA.fromHex(cell.color),
            first + y === selected
              ? RGBA.fromHex(colors.fill)
              : RGBA.fromHex(
                  y === hover && list.focused
                    ? colors.hover
                    : terminalColors.bg,
                ),
          )
        }
      }
    }
  }
  return () => {
    list.selectedBackgroundColor = palette().fill
    list.selectedTextColor = palette().accent
  }
}
