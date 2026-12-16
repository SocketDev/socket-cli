/* global document getComputedStyle location history window HTMLElement HTMLCanvasElement HTMLButtonElement SVGStopElement */

import { motionLighting } from './motion-lights.mts'
import {
  headerBlockGlyphs,
  sextantMask,
  textLogoRows,
} from './text-fallback.mts'
import {
  headerBoltColor,
  headerCellColor,
  headerCellHasBolt,
  headerShieldColumns,
  headerWordmarkColumn,
  headerWordmarkOffset,
} from '../../../src/utils/terminal/header/art.mts'
import {
  projectTextMotion,
  textMotionColor,
} from '../../../src/utils/terminal/header/text-motion.mts'

import type { Design } from './design.mts'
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

const rgb = (color: string) => color.split(';').map(Number)

export function mountTextFallback({
  imageSlot,
  initialText,
  onModeChange,
  onShow,
  settings,
  wordShear,
}: {
  imageSlot: HTMLElement
  settings: Design
  initialText: boolean
  onModeChange: (showText: boolean) => void
  onShow: () => void
  wordShear: number
}) {
  const buttons = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[data-logo-mode]'),
  )
  const logo = document.createElement('canvas')
  logo.className = 'text-fallback-logo'
  logo.setAttribute('role', 'img')
  logo.setAttribute('aria-label', 'Socket text logo')
  imageSlot.after(logo)

  const logoContext = logo.getContext('2d')!
  const fontSize = 12
  const family = 'Monaco, Menlo, monospace'
  const scale = 4
  logoContext.font = `${fontSize}px ${family}`
  const primary = logoContext.measureText('M')
  const columnWidth = Math.round(primary.width)
  const rowHeight =
    primary.fontBoundingBoxAscent + primary.fontBoundingBoxDescent + 2
  const head = imageSlot.parentElement!
  head.style.setProperty('--text-logo-font', family)
  head.style.setProperty(
    '--text-logo-line-height',
    String(rowHeight / fontSize),
  )

  const height = settings.textShield.length * rowHeight
  const halfWidth = columnWidth / 2
  const boltColor = rgb(headerBoltColor)
  // Snap adjoining tiles to the same canvas pixel.
  const boundary = (tileRow: number, rows: number) =>
    Math.round((tileRow * rowHeight * scale) / rows) / scale
  const rows = textLogoRows(settings.textShield, settings.blockFallback)
  const previewColumns = Math.max(
    headerWordmarkColumn,
    headerWordmarkOffset,
    ...rows.map(row => Array.from(row.trimEnd()).length),
  )
  const width = previewColumns * columnWidth
  const wordSlant = (wordShear * height) / width
  logo.width = width * scale
  logo.height = height * scale
  logo.style.inlineSize = `${width / fontSize}em`
  logo.dataset['tileColumnWidth'] = String(columnWidth * scale)
  const lighting = readMotionLights()
  const originalLighting = {
    ...lighting,
    particles: lighting.originalParticles,
  }
  logo.dataset['motionLighting'] = JSON.stringify(lighting)
  logoContext.scale(scale, scale)

  const shieldTileRows = 3
  const tiles = rows.flatMap((line, row) =>
    Array.from(line).flatMap((glyph, column) => {
      if (column === headerShieldColumns) {
        return []
      }
      const shield = column < headerShieldColumns
      const tileRows = shield ? shieldTileRows : 2
      const boltCell = headerCellHasBolt(row, column)
      const ink = rgb(headerCellColor(row, column))
      const mask = shield
        ? sextantMask(glyph)
        : headerBlockGlyphs.indexOf(glyph)
      const cells = []
      for (let tile = 0; tile < tileRows * 2; tile++) {
        const filled = (mask & (1 << tile)) !== 0
        if (!filled && !boltCell) {
          continue
        }
        const tileRow = Math.floor(tile / 2)
        const y = row * rowHeight + boundary(tileRow, tileRows)
        const bolt = boltCell && !filled
        cells.push({
          x: column * columnWidth + (tile % 2) * halfWidth,
          y,
          height: boundary(tileRow + 1, tileRows) - boundary(tileRow, tileRows),
          kind: bolt ? 'bolt' : shield ? 'shield' : 'word',
          color: bolt ? boltColor : ink,
        } as const)
      }
      return cells
    }),
  )
  const shield = tiles.filter(tile => tile.kind !== 'word')
  const right = Math.max(...shield.map(tile => tile.x + halfWidth))
  const top = Math.min(...shield.map(tile => tile.y))
  const bottom = Math.max(...shield.map(tile => tile.y + tile.height))
  const word = tiles.filter(tile => tile.kind === 'word')
  const wordLeft = Math.min(...word.map(tile => tile.x))
  const wordRight = Math.max(...word.map(tile => tile.x + halfWidth))
  const wordTop = Math.min(...word.map(tile => tile.y))
  const wordBottom = Math.max(...word.map(tile => tile.y + tile.height))
  const handoff = (right + wordLeft) / (2 * width)
  const points = tiles.map(tile => {
    const x = tile.x + halfWidth / 2
    const y = tile.y + tile.height / 2
    return {
      ...tile,
      u: x / width,
      v: y / height - 0.5,
      driftX:
        tile.kind === 'word'
          ? ((x - wordLeft) * 2) / (wordRight - wordLeft) - 1
          : (x * 2) / right - 1,
      driftY:
        tile.kind === 'word'
          ? ((y - wordTop) * 2) / (wordBottom - wordTop) - 1
          : ((y - top) * 2) / (bottom - top) - 1,
    }
  })
  function draw(
    frame?: ReturnType<typeof projectTextMotion>,
    layers?: TextMotionLayers,
    originalShield = false,
  ) {
    logoContext.clearRect(0, 0, width, height)
    for (const point of points) {
      const color =
        frame && layers
          ? textMotionColor(
              point,
              frame,
              layers,
              wordSlant,
              originalShield ? originalLighting : lighting,
            )
          : point.color
      logoContext.fillStyle = `rgb(${color.map(Math.round).join(' ')})`
      logoContext.fillRect(point.x, point.y, halfWidth, point.height)
    }
  }

  function show(text: boolean, notify = true) {
    for (const button of buttons) {
      button.setAttribute(
        'aria-pressed',
        String((button.dataset['logoMode'] === 'text') === text),
      )
    }
    head.toggleAttribute('data-text-logo', text)
    imageSlot.hidden = text
    logo.hidden = !text
    if (text && notify) {
      onShow()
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
  show(initialText, false)
  draw()
  return {
    get visible() {
      return !logo.hidden
    },
    paint(
      position: number,
      activity: number,
      split: number,
      shield: TextParticleLayer,
      word: TextParticleLayer,
      layers: TextMotionLayers,
      originalShield: boolean,
      bolt: Parameters<typeof projectTextMotion>[6],
    ) {
      draw(
        projectTextMotion(
          position,
          activity,
          split,
          handoff,
          shield,
          word,
          bolt,
        ),
        layers,
        originalShield,
      )
    },
  }
}
