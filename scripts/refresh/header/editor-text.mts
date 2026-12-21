/* eslint-disable n/no-unsupported-features/node-builtins -- This module runs in the browser. */
/* global Blob document getComputedStyle Image URL HTMLElement SVGStopElement requestAnimationFrame */

import { sampleBlockArtwork } from './block-artwork.mts'
import { buildHeaderArtwork, imageHeight, imageWidth } from './logo-artwork.mts'
import { motionLighting } from './motion-lights.mts'
import {
  blockMask,
  blockMotionHandoff,
  blockMotionSlant,
  blockRgb,
  blockTiles,
  projectBlockArtwork,
  sampleBlockCell,
} from '../../../src/utils/terminal/header/block-grid.mts'
import { projectTextMotion } from '../../../src/utils/terminal/header/text-motion.mts'
import fallback from '../../../src/utils/terminal/header/unicode-block.generated.json' with {
  type: 'json',
}

import type { Design } from './design.mts'
import type { BlockArtwork } from '../../../src/utils/terminal/header/block-grid.mts'
import type {
  TextLightStop,
  TextMotionLayers,
  TextParticleLayer,
} from '../../../src/utils/terminal/header/text-motion.mts'

function readMotionLights() {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const context = canvas.getContext('2d')!
  function stopsFor(id: string): TextLightStop[] {
    const gradient = document.getElementById(id)!
    const stops = Array.from(gradient.querySelectorAll<SVGStopElement>('stop'))
    if (!stops.length) {
      return stopsFor(gradient.getAttribute('href')!.slice(1))
    }
    return stops.map(stop => {
      const { stopColor, stopOpacity } = getComputedStyle(stop)
      context.clearRect(0, 0, 1, 1)
      context.fillStyle = stopColor
      context.fillRect(0, 0, 1, 1)
      const [r, g, b, alpha] = context.getImageData(0, 0, 1, 1).data
      return {
        offset: stop.offset.baseVal,
        r: r!,
        g: g!,
        b: b!,
        opacity: (Number(stopOpacity) * alpha!) / 255,
      }
    })
  }
  return motionLighting(stopsFor)
}

async function rasterize(markup: string) {
  const image = new Image()
  const url = URL.createObjectURL(new Blob([markup], { type: 'image/svg+xml' }))
  try {
    image.src = url
    await image.decode()
    const surface = document.createElement('canvas')
    surface.width = imageWidth
    surface.height = imageHeight
    const context = surface.getContext('2d')!
    context.drawImage(image, 0, 0, surface.width, surface.height)
    return context.getImageData(0, 0, surface.width, surface.height)
  } finally {
    URL.revokeObjectURL(url)
  }
}

function appearanceKey({
  gleam: _gleam,
  particles: _particles,
  ...appearance
}: Design) {
  return JSON.stringify(appearance)
}

export function mountUnicodeBlockFallback({
  fields,
  imageSlot,
  onShow,
  saved,
  settings,
  source,
  wordShear,
}: {
  imageSlot: HTMLElement
  settings: Design
  saved: Design | undefined
  fields: Parameters<typeof buildHeaderArtwork>[0]
  source: { refs: Parameters<typeof buildHeaderArtwork>[2]; shield: string }
  onShow: () => void
  wordShear: number
}) {
  const logo = document.createElement('canvas')
  logo.className = 'unicode-block-logo'
  logo.setAttribute('role', 'img')
  logo.setAttribute('aria-label', 'Socket logo, Unicode block fallback')
  imageSlot.after(logo)

  const context = logo.getContext('2d')!
  const lighting = readMotionLights()
  const family = 'Monaco, Menlo, monospace'
  const fontSize = 12
  const scale = 4
  context.font = `${fontSize}px ${family}`
  const font = context.measureText('M')
  const cellWidth = Math.round(font.width) * scale
  const cellHeight =
    (font.fontBoundingBoxAscent + font.fontBoundingBoxDescent + 2) * scale
  logo.style.fontFamily = family
  let artwork: BlockArtwork = fallback.artwork as unknown as BlockArtwork
  let frame: ReturnType<typeof projectTextMotion> | undefined
  let layers: TextMotionLayers | undefined
  let scheduled = false
  const savedKey = saved && appearanceKey(saved)
  let previous = savedKey
  let slant: number
  let drawable: Array<{
    projection: ReturnType<typeof projectBlockArtwork>[number][number]
    tiles: ReturnType<typeof blockTiles>
    ink?: number
    background?: number | undefined
    glyph?: string | undefined
  }>

  function resize() {
    // Reserve the same whole cells as the terminal, including trailing spaces.
    logo.width = artwork.columns * cellWidth
    logo.height = artwork.rows.length * cellHeight
    logo.style.inlineSize = `${artwork.columns}ch`
    logo.style.blockSize = `${logo.height / (scale * fontSize)}em`
    logo.dataset['tileColumnWidth'] = String(cellWidth)
    slant = blockMotionSlant(artwork, wordShear)
    const cells = projectBlockArtwork(artwork, lighting).map(row =>
      row.map(projection => ({
        projection,
        tiles: [] as ReturnType<typeof blockTiles>,
      })),
    )
    for (const tile of blockTiles(artwork, cellWidth, cellHeight)) {
      cells[tile.row]![tile.column]!.tiles.push(tile)
    }
    drawable = cells.flat().filter(cell => cell.tiles.length)
  }
  function draw() {
    for (const cell of drawable) {
      const [ink, background, glyph] =
        frame && layers
          ? sampleBlockCell(cell.projection, frame, layers, slant, lighting)
          : cell.projection.rest
      if (
        cell.ink === ink &&
        cell.background === background &&
        cell.glyph === glyph
      ) {
        continue
      }
      const mask = glyph ? blockMask(glyph, 3) : undefined
      for (const tile of cell.tiles) {
        const filled =
          mask === undefined ? tile.kind !== 'bolt' : mask & tile.bit
        const color = filled ? ink : background!
        context.fillStyle = `rgb(${blockRgb(color).join(' ')})`
        context.fillRect(tile.x, tile.y, tile.width, tile.height)
      }
      cell.ink = ink
      cell.background = background
      cell.glyph = glyph
    }
  }
  function refresh() {
    if (logo.hidden || scheduled) {
      return
    }
    scheduled = true
    requestAnimationFrame(async () => {
      const key = appearanceKey(settings)
      if (key === previous || logo.hidden) {
        scheduled = false
        return
      }
      try {
        if (key === savedKey) {
          // Reset to the exact generated colors, independent of browser antialiasing.
          artwork = fallback.artwork as unknown as BlockArtwork
          previous = key
          resize()
          onShow()
          return
        }
        const art = buildHeaderArtwork(
          fields,
          settings,
          source.refs,
          source.shield,
          false,
        )
        const [image, bolt] = await Promise.all([
          rasterize(art.artwork()),
          rasterize(art.boltMask),
        ])
        if (!logo.hidden && key === appearanceKey(settings)) {
          previous = key
          artwork = sampleBlockArtwork(image, bolt, art.inkSplit, settings)
          resize()
          onShow()
          draw()
        }
      } catch {
        previous = ''
      } finally {
        scheduled = false
        if (key !== appearanceKey(settings)) {
          refresh()
        }
      }
    })
  }

  resize()
  logo.hidden = true
  return {
    show(visible: boolean) {
      logo.hidden = !visible
      if (visible) {
        refresh()
        onShow()
      }
    },
    refresh,
    paint(
      position: number,
      activity: number,
      split: number,
      shield: TextParticleLayer,
      word: TextParticleLayer,
      effects: TextMotionLayers,
      bolt: Parameters<typeof projectTextMotion>[6],
      elapsed: number,
    ) {
      frame = projectTextMotion(
        position,
        activity,
        split,
        blockMotionHandoff(artwork),
        shield,
        word,
        bolt,
        elapsed,
      )
      layers = effects
      draw()
    },
  }
}
