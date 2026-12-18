import { RGBA, StyledText, TextRenderable } from '@opentui/core'

import { watchSystemAppearance } from '../utils/terminal/appearance.mts'
import { shortcutFeedback } from '../utils/terminal/help/shortcuts.mts'

import type { SystemAppearanceReader } from '../utils/terminal/appearance.mts'
import type { helpPalette } from '../utils/terminal/help/palette.mts'
import type { LegendGroup } from '../utils/terminal/help/shortcuts.mts'
import type {
  BoxRenderable,
  CliRenderer,
  SelectRenderable,
  TextChunk,
} from '@opentui/core'

type Theme = keyof typeof helpPalette
export type Palette = (typeof helpPalette)[Theme]
export type Appearance = {
  appearance?: Theme | undefined
  readAppearance?: SystemAppearanceReader | undefined
}

function legendChunk(text: string, fg: RGBA): TextChunk {
  return { __isChunk: true, text, fg, attributes: 0 }
}

export function mountLegend(
  renderer: CliRenderer,
  panel: BoxRenderable,
  groups: LegendGroup[],
  palette: () => Palette,
) {
  const labels = RGBA.fromHex('#bbb3be')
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
        chunks.push(legendChunk('   ', labels))
      }
      for (const [name, label] of Object.entries(keys)) {
        chunks.push(legendChunk(label, pressed === name ? active : idle))
      }
      chunks.push(legendChunk(' ' + action, labels))
    }
    footer.content = new StyledText(chunks)
  }
  renderLegend()
  panel.add(footer)
  const feedback = shortcutFeedback(name => {
    pressed = name
    renderLegend()
  })
  renderer.once('destroy', feedback.dispose)
  return {
    ...feedback,
    refresh(next = groups) {
      groups = next
      renderLegend()
    },
  }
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
  renderer.once('destroy', stopFallback)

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
export function styleReportList(
  list: SelectRenderable,
  palette: () => Palette,
) {
  list.showDescription = false
  list.showSelectionIndicator = false
  list.focusedTextColor = list.textColor = '#e3e2e5'
  list.focusedBackgroundColor = list.backgroundColor = '#18181b'
  let hover = -1
  function offset() {
    return Math.max(
      0,
      Math.min(
        list.getSelectedIndex() - Math.floor(list.height / 2),
        list.options.length - list.height,
      ),
    )
  }
  function point(row: number) {
    if (hover !== row) {
      hover = row
      list.requestRender()
    }
  }
  list.onMouseMove = event => point(event.y - list.y)
  list.onMouseOut = () => point(-1)
  list.onMouseDown = event => {
    if (event.button === 0 && list.focused) {
      const index = offset() + event.y - list.y
      if (list.options[index]) {
        list.setSelectedIndex(index)
      }
    }
  }
  list.on('selectionChanged', () => point(-1))
  list.renderAfter = buffer => {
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
      hover < 0 ||
      hover >= list.height ||
      !list.focused ||
      !row ||
      index === selected
    ) {
      return
    }
    const y = list.y + hover
    const bg = RGBA.fromHex(colors.hover)
    const width = list.width - Number(list.options.length > list.height)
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
  return () => {
    list.selectedBackgroundColor = palette().fill
    list.selectedTextColor = palette().accent
  }
}
