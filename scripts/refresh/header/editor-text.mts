/* eslint-disable n/no-unsupported-features/node-builtins -- This module runs in the browser. */
/* global Blob document getComputedStyle history Image location URL window HTMLButtonElement HTMLElement SVGStopElement requestAnimationFrame */

import { sampleBlockArtwork } from './block-artwork.mts'
import { buildHeaderArtwork, imageHeight, imageWidth } from './logo-artwork.mts'
import { motionLighting } from './motion-lights.mts'
import { headerImageColumns } from '../../../src/utils/terminal/header/art.mts'
import { blockTiles } from '../../../src/utils/terminal/header/block-grid.mts'
import {
  projectTextMotion,
  textMotionColor,
} from '../../../src/utils/terminal/header/text-motion.mts'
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
  initialText,
  onModeChange,
  onShow,
  saved,
  settings,
  source,
  wordShear,
}: {
  imageSlot: HTMLElement
  settings: Design
  saved: Design
  fields: Parameters<typeof buildHeaderArtwork>[0]
  source: { refs: Parameters<typeof buildHeaderArtwork>[2]; shield: string }
  initialText: boolean
  onModeChange: (showText: boolean) => void
  onShow: () => void
  wordShear: number
}) {
  const buttons = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[data-logo-mode]'),
  )
  const logo = document.createElement('canvas')
  logo.className = 'unicode-block-logo'
  logo.setAttribute('role', 'img')
  logo.setAttribute('aria-label', 'Socket logo, Unicode block fallback')
  imageSlot.after(logo)

  const context = logo.getContext('2d')!
  const head = imageSlot.parentElement!
  const lighting = readMotionLights()
  const originalLighting = {
    ...lighting,
    particles: lighting.originalParticles,
  }
  const family = 'Monaco, Menlo, monospace'
  const fontSize = 12
  const scale = 4
  context.font = `${fontSize}px ${family}`
  const font = context.measureText('M')
  const cellWidth = Math.round(font.width) * scale
  const cellHeight =
    (font.fontBoundingBoxAscent + font.fontBoundingBoxDescent + 2) * scale
  head.style.setProperty('--unicode-block-font', family)
  head.style.setProperty(
    '--unicode-block-line-height',
    String(cellHeight / scale / fontSize),
  )
  let artwork: BlockArtwork = fallback.artwork as unknown as BlockArtwork
  let columns = headerImageColumns
  let frame: ReturnType<typeof projectTextMotion> | undefined
  let layers: TextMotionLayers | undefined
  let originalShield = false
  let scheduled = false
  const savedKey = appearanceKey(saved)
  let previous = savedKey
  let tiles: ReturnType<typeof blockTiles>
  const colors: string[] = []

  function setColumns(value: number) {
    columns = value
    logo.style.inlineSize = `${(artwork.inkColumns * cellWidth * columns) / (fontSize * scale * headerImageColumns)}em`
  }

  function resize() {
    logo.width = artwork.inkColumns * cellWidth
    logo.height = artwork.rows.length * cellHeight
    setColumns(columns)
    logo.dataset['tileColumnWidth'] = String(cellWidth)
    tiles = blockTiles(artwork, cellWidth, cellHeight)
    colors.length = 0
  }
  function draw() {
    const slant = (wordShear * logo.height) / logo.width
    for (const [i, tile] of tiles.entries()) {
      const rgb =
        frame && layers
          ? textMotionColor(
              tile,
              frame,
              layers,
              slant,
              originalShield ? originalLighting : lighting,
            )
          : tile.color
      const color = `rgb(${rgb.map(Math.round).join(' ')})`
      if (colors[i] !== color) {
        colors[i] = color
        context.fillStyle = color
        context.fillRect(tile.x, tile.y, tile.width, tile.height)
      }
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

  function show(text: boolean, notify = true) {
    for (const button of buttons) {
      button.setAttribute(
        'aria-pressed',
        String((button.dataset['logoMode'] === 'text') === text),
      )
    }
    head.toggleAttribute('data-unicode-block-logo', text)
    imageSlot.hidden = text
    logo.hidden = !text
    if (text) {
      refresh()
      if (notify) {
        onShow()
      }
    }
  }
  for (const button of buttons) {
    button.addEventListener('click', () => {
      const text = button.dataset['logoMode'] === 'text'
      if (!text && ['#text', '#sextants'].includes(location.hash)) {
        const url = new URL(location.href)
        url.hash = ''
        history.replaceState(history.state, '', url)
      }
      show(text)
      onModeChange(text)
    })
  }
  window.addEventListener('hashchange', () => {
    if (['#text', '#sextants'].includes(location.hash)) {
      show(true)
    }
  })
  resize()
  show(initialText, false)
  draw()
  return {
    get visible() {
      return !logo.hidden
    },
    refresh,
    setColumns,
    paint(
      position: number,
      activity: number,
      split: number,
      shield: TextParticleLayer,
      word: TextParticleLayer,
      effects: TextMotionLayers,
      original: boolean,
      bolt: Parameters<typeof projectTextMotion>[6],
    ) {
      frame = projectTextMotion(
        position,
        activity,
        split,
        (artwork.wordColumn - 0.5) / artwork.inkColumns,
        shield,
        word,
        bolt,
      )
      layers = effects
      originalShield = original
      draw()
    },
  }
}
