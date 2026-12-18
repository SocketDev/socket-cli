import { BoxRenderable, RGBA, StyledText, TextRenderable } from '@opentui/core'

import {
  changePreviewZoom,
  previewSize,
  previewZoom,
  resizePixels,
} from '../utils/terminal/image-pixels.mts'

import type {
  ImagePreviewSource,
  ImageThumbnail,
} from '../commands/optimize/images/preview.mts'
import type { CliRenderer, TextChunk } from '@opentui/core'

const canvas = RGBA.fromHex('#66666c')
const checker = RGBA.fromHex('#4a4a50')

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
  accent: string,
) {
  const ctx = renderer.root.ctx
  const pane = new BoxRenderable(ctx, {
    flexDirection: 'column',
    flexShrink: 0,
    minHeight: 3,
    overflow: 'hidden',
  })
  parent.add(pane)
  const title = new TextRenderable(ctx, {
    content: 'Image preview',
    fg: accent,
  })
  pane.add(title)
  const dimensions = new TextRenderable(ctx, {
    fg: '#bbb3be',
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
  let zoom: number = previewZoom.max
  let requested: string | undefined
  let loading = false
  let closed = false
  renderer.once('destroy', () => {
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
      const file = requested
      // eslint-disable-next-line no-await-in-loop -- Load only one thumbnail at a time.
      const next = await source(file).catch(() => undefined)
      if (file === requested && !closed) {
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

  function select(file: string | undefined) {
    if (file === requested) {
      return
    }
    requested = file
    image = undefined
    dimensions.content = ''
    surface.content = file ? 'Loading…' : 'Preview unavailable'
    if (!loading) {
      void update()
    }
  }
  return {
    pane,
    title,
    select,
    zoom(direction: number) {
      const next = changePreviewZoom(zoom, direction)
      if (next !== zoom) {
        zoom = next
        paint()
      }
    },
  }
}
