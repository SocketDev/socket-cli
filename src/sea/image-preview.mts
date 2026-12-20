import {
  BoxRenderable,
  RGBA,
  StyledText,
  TextAttributes,
  TextRenderable,
} from '@opentui/core'

import { mint, terminalColors } from '../utils/terminal/help/palette.mts'
import {
  changePreviewZoom,
  previewSize,
  previewZoom,
  resizePixels,
  zoomLimitFeedback,
} from '../utils/terminal/image-pixels.mts'
import {
  imageControls,
  imageReasonPlacement,
} from '../utils/terminal/image-report.mts'
import { reportLabels } from '../utils/terminal/report-actions.mts'
import { reportText } from '../utils/terminal/report-csv.mts'

import type { Palette } from './screen.mts'
import type {
  ImagePreviewSource,
  ImageThumbnail,
} from '../commands/optimize/images/preview.mts'
import type { ImageTable } from '../commands/optimize/images/report.mts'
import type {
  ImageAction,
  ImageOperation,
} from '../utils/terminal/image-report.mts'
import type { CliRenderer, SelectRenderable, TextChunk } from '@opentui/core'

const canvas = RGBA.fromHex(terminalColors.canvas)
const checker = RGBA.fromHex(terminalColors.checker)

function pixel(data: Uint8Array, offset: number, background: RGBA) {
  const alpha = data[offset + 3]! / 255
  return RGBA.fromValues(
    (data[offset]! / 255) * alpha + background.r * (1 - alpha),
    (data[offset + 1]! / 255) * alpha + background.g * (1 - alpha),
    (data[offset + 2]! / 255) * alpha + background.b * (1 - alpha),
    1,
  )
}

export function mountImagePreview(
  renderer: CliRenderer,
  parent: BoxRenderable,
  source: ImagePreviewSource,
  palette: () => Palette,
  onZoom: (direction: number) => void,
) {
  const ctx = renderer.root.ctx
  const pane = new BoxRenderable(ctx, {
    flexDirection: 'column',
    flexShrink: 0,
    minHeight: 3,
    overflow: 'hidden',
  })
  parent.add(pane)
  const header = new BoxRenderable(ctx, {
    flexDirection: 'row',
    flexShrink: 0,
    columnGap: 1,
  })
  pane.add(header)
  const title = new TextRenderable(ctx, {
    content: reportLabels.imagePreview,
    flexGrow: 1,
    wrapMode: 'none',
  })
  header.add(title)
  let zoom: number = previewZoom.max
  let pressed = ''
  let blocked = ''
  const limit = zoomLimitFeedback(key => {
    blocked = key
    refresh()
  })
  const buttons = (['minus', 'plus'] as const).map(name => {
    const direction = name === 'plus' ? 1 : -1
    const button = new TextRenderable(ctx, {
      selectable: false,
      flexShrink: 0,
    })
    header.add(button)
    button.onMouseDown = event => {
      if (event.button === 0) {
        onZoom(direction)
      }
    }
    return { button, direction, name }
  })
  function refresh() {
    const colors = palette()
    title.fg = colors.accent
    for (const { button, direction, name } of buttons) {
      const disabled = changePreviewZoom(zoom, direction) === zoom
      const active = !disabled && name === pressed
      const symbol = direction > 0 ? '+' : '−'
      const content = name === blocked ? '[' + symbol + ']' : ' ' + symbol + ' '
      if (button.plainText !== content) {
        button.content = content
      }
      button.fg =
        name === blocked
          ? terminalColors.label
          : disabled
            ? terminalColors.border
            : active
              ? colors.accent
              : colors.shortcut
      button.bg = active ? colors.fill : terminalColors.bg
    }
  }
  refresh()
  const dimensions = new TextRenderable(ctx, {
    fg: terminalColors.label,
    flexShrink: 0,
    wrapMode: 'none',
  })
  pane.add(dimensions)
  const surface = new TextRenderable(ctx, {
    flexGrow: 1,
    flexShrink: 1,
    selectable: false,
  })
  pane.add(surface)

  let image: ImageThumbnail | undefined
  let requested: { file: string } | undefined
  let loading = false
  let closed = false
  renderer.once('destroy', () => {
    limit.dispose()
    closed = true
  })
  function paint() {
    if (!image) {
      return
    }
    dimensions.content = previewSize(
      image.originalWidth,
      image.originalHeight,
      zoom,
    )
    if (surface.width < 3 || surface.height < 1) {
      return
    }
    const scale =
      Math.min(
        (surface.width - 2) / image.width,
        Math.max(2, surface.height * 2 - 4) / image.height,
      ) *
      (zoom / previewZoom.max)
    const width = Math.max(1, Math.round(image.width * scale))
    const height = Math.max(1, Math.round(image.height * scale))
    const frame = resizePixels(image, width, height)
    const inset = ' '.repeat(Math.floor((surface.width - width) / 2))
    const top = Math.floor((surface.height - Math.ceil(height / 2)) / 2)
    const cells: TextChunk[] = [{ __isChunk: true, text: '\n'.repeat(top) }]
    for (let y = 0; y < height; y += 2) {
      cells.push({ __isChunk: true, text: (y ? '\n' : '') + inset })
      for (let x = 0; x < width; x += 1) {
        const bg = (Math.floor(x / 2) + y / 2) % 2 ? canvas : checker
        const offset = (y * width + x) * 4
        cells.push({
          __isChunk: true,
          text: '▀',
          fg: pixel(frame.data, offset, bg),
          bg: y + 1 < height ? pixel(frame.data, offset + width * 4, bg) : bg,
        })
      }
    }
    surface.content = new StyledText(cells)
  }
  surface.onSizeChange = paint

  async function update() {
    loading = true
    while (!closed && requested) {
      const request = requested
      // eslint-disable-next-line no-await-in-loop -- Load only one thumbnail at a time.
      const next = await source(request.file).catch(() => undefined)
      if (request === requested && !closed) {
        image = next
        if (next) {
          paint()
        } else {
          surface.content = 'Preview unavailable'
        }
        break
      }
    }
    loading = false
  }

  function select(file: string | undefined, refresh = false) {
    if (!refresh && file === requested?.file) {
      return
    }
    // A recheck can supersede an in-flight thumbnail for the same path.
    requested = file ? { file } : undefined
    image = undefined
    dimensions.content = ''
    surface.content = file ? 'Loading…' : 'Preview unavailable'
    if (!loading) {
      void update()
    }
  }
  return {
    pane,
    refresh,
    press(key: string) {
      const next = key === 'minus' || key === 'plus' ? key : ''
      if (pressed !== next) {
        pressed = next
        refresh()
      }
    },
    select,
    zoom(direction: number) {
      const next = changePreviewZoom(zoom, direction)
      if (next === zoom) {
        limit.press(direction)
      } else {
        limit.clear()
        zoom = next
        refresh()
        paint()
      }
    },
  }
}

export function mountImageActions(
  renderer: CliRenderer,
  pane: BoxRenderable,
  list: SelectRenderable,
  table: () => ImageTable,
  update: (index: number, action: ImageOperation) => Promise<void>,
  setAction: (action: ImageAction | undefined) => void,
) {
  const action = new TextRenderable(pane.ctx, {
    fg: terminalColors.label,
    selectable: false,
    flexShrink: 0,
  })
  pane.add(action)
  const all = new TextRenderable(pane.ctx, {
    flexShrink: 0,
    selectable: false,
  })
  const saveAll = { link: all, enabled: false }
  const controls = imageControls(
    index => table().action(index),
    () => table().eligible,
    update,
    (label, shortcut, canSaveAll) => {
      if (renderer.isDestroyed) {
        return
      }
      all.content = table().saveAll
      all.visible = Boolean(table().saveAll)
      saveAll.enabled = canSaveAll
      all.attributes = canSaveAll ? TextAttributes.UNDERLINE : 0
      all.fg = canSaveAll ? terminalColors.text : terminalColors.label
      setAction(shortcut)
      action.visible = Boolean(label)
      action.content = reportText(label)
    },
  )
  all.onMouseDown = event => {
    if (event.button === 0 && list.focused) {
      void controls.saveAll()
    }
  }
  renderer.keyInput.on('keypress', key => {
    if (
      !list.focused ||
      key.ctrl ||
      key.meta ||
      key.super ||
      key.hyper ||
      key.shift ||
      key.repeated
    ) {
      return
    }
    if (key.name === 's' && table().eligible) {
      key.preventDefault()
      void controls.saveAll()
      return
    }
    if (key.name === 'return' || key.name === 'enter') {
      key.preventDefault()
      void controls.activate()
    }
  })
  return {
    all: saveAll,
    activate: controls.activate,
    select: controls.select,
  }
}

export function mountImageReason(
  renderer: CliRenderer,
  pane: BoxRenderable,
  headings: TextRenderable,
  list: SelectRenderable,
  table: () => ImageTable,
  compact: () => boolean,
  sort: (column: number) => void,
) {
  const dialog = new TextRenderable(pane.ctx, {
    position: 'absolute',
    zIndex: 2,
    paddingX: 1,
    wrapMode: 'word',
    fg: terminalColors.text,
    bg: terminalColors.rule,
    visible: false,
    selectable: false,
  })
  pane.add(dialog)
  function close() {
    const open = dialog.visible
    dialog.visible = false
    return open
  }
  function explain(index: number, cell: { x: number; y: number }) {
    const text = table().reason(index)
    const width = Math.min(list.width, 46, text.length + 2)
    const row = cell.y - pane.y
    const { above, left, space } = imageReasonPlacement(
      list.width,
      pane.height,
      cell.x - list.x,
      row,
      row + 1,
      width,
    )
    dialog.width = width
    dialog.left = list.x - pane.x + left
    dialog.top = above ? undefined : row + 1
    dialog.bottom = above ? pane.height - row : undefined
    dialog.maxHeight = Math.max(1, space)
    dialog.content = text
    dialog.scrollY = 0
    dialog.visible = true
  }
  function columnAt(x: number) {
    const { headers } = table()
    let start = 3
    for (const i of table().columns(compact())) {
      const header = headers[i]!
      if (x >= start && x < start + header.length) {
        return i
      }
      start += header.length + 2
    }
    return -1
  }
  const hoverInk = RGBA.fromHex(mint)
  const idleInk = RGBA.fromHex(terminalColors.label)
  let hover = -1
  function refresh() {
    const chunks: TextChunk[] = [{ __isChunk: true, text: '   ' }]
    const { columns, headers, sort: activeSort } = table()
    for (const index of columns(compact())) {
      if (chunks.length > 1) {
        chunks.push({ __isChunk: true, text: '  ' })
      }
      const header = headers[index]!
      const text = header.trim()
      const padding = ' '.repeat(header.length - text.length)
      const label: TextChunk = {
        __isChunk: true,
        text,
        attributes: TextAttributes.UNDERLINE,
        fg:
          index === hover
            ? hoverInk
            : index === activeSort?.column
              ? headings.fg
              : idleInk,
      }
      const space: TextChunk = { __isChunk: true, text: padding }
      if (index < 3) {
        chunks.push(space, label)
      } else {
        chunks.push(label, space)
      }
    }
    headings.content = new StyledText(chunks)
  }
  function point(index: number) {
    if (index !== hover) {
      hover = index
      refresh()
    }
  }
  // Keep text selection from consuming the next sort click.
  headings.selectable = false
  headings.onMouseMove = event => point(columnAt(event.x - headings.x))
  headings.onMouseOut = () => point(-1)
  headings.onMouseDown = event => {
    if (event.button !== 0 || !list.focused) {
      return
    }
    const column = columnAt(event.x - headings.x)
    if (column >= 0) {
      close()
      sort(column)
    }
  }
  dialog.onMouseDown = close
  renderer.on('resize', close)
  list.on('blur', close)
  list.on('selectionChanged', close)
  renderer.keyInput.on('keypress', event => {
    if (event.name !== 'escape') {
      close()
    }
  })
  return {
    close,
    refresh,
    explain,
  }
}
