import { expect, it } from 'vitest'

import {
  blockMask,
  blockMotionHandoff,
  blockMotionSlant,
  blockRgb,
  blockTiles,
  projectBlockArtwork,
  sampleBlockCell,
} from '../../../../../../src/utils/terminal/header/block-grid.mts'
import {
  animatedBlockRows,
  createBlockFrame,
  headerRow,
  unicodeBlockArtwork,
} from '../../../../../../src/utils/terminal/header/block-logo.mts'
import {
  projectTextMotion,
  textMotionFrame,
} from '../../../../../../src/utils/terminal/header/text-motion.mts'
import fallback from '../../../../../../src/utils/terminal/header/unicode-block.generated.json' with {
  type: 'json',
}

import type {
  TextMotion,
  TextParticleTrack,
} from '../../../../../../src/utils/terminal/header/text-motion.mts'

const artwork = unicodeBlockArtwork
const { lighting, wordShear } = fallback.motion
const handoff = blockMotionHandoff(artwork)
const slant = blockMotionSlant(artwork, wordShear)
const projected = projectBlockArtwork(artwork, lighting)
const track: TextParticleTrack = {
  cells: [artwork.columns, artwork.columns + 1],
  delay: 0.6,
  steps: [2, 4],
  fade: 0.15,
  from: { x: -0.4, y: 0 },
  handoff: [0.2, 0.8],
  radius: 0.07,
  to: { x: 0, y: 0 },
}
const effects = {
  shieldGleam: false,
  shieldParticles: true,
  wordGleam: false,
  wordParticles: true,
}

it('staggers diagonal dots without sharing a row or column', () => {
  const frame = createBlockFrame()
  const tiles = blockTiles(artwork, 2, 3).filter(tile => tile.kind === 'shield')
  const last = new Map<number, { x: number; y: number }>()
  const moved = new Set<number>()
  let peak = 0
  let mostDots = 0
  let expanded = false
  for (let ms = 0; ms < fallback.motion.timing.cycleMs; ms += 25) {
    frame.update(ms)
    const xs = new Set<number>()
    const ys = new Set<number>()
    const cells = new Set<number>()
    for (const { bit, column, row, x, y } of tiles) {
      const [glyph, ink, dot] = frame.rows[row]!.cells[column]!
      if (blockMask(glyph, 3) & bit) {
        continue
      }
      expect(xs.has(x), `shared column at ${ms} ms`).toBe(false)
      expect(ys.has(y), `shared row at ${ms} ms`).toBe(false)
      xs.add(x)
      ys.add(y)
      const cell = row * artwork.columns + column
      if (cells.has(cell)) {
        expanded = true
      }
      cells.add(cell)
      const prior = last.get(cell)
      if (prior && (prior.x !== x || prior.y !== y)) {
        expect(Math.abs(prior.x - x)).toBe(1)
        expect(Math.abs(prior.y - y)).toBe(1)
        moved.add(cell)
      }
      last.set(cell, { x, y })
      const base = blockRgb(ink)
      const shift = blockRgb(dot!).map((channel, i) =>
        Math.abs(channel - base[i]!),
      )
      peak = Math.max(peak, ...shift)
    }
    mostDots = Math.max(mostDots, cells.size)
  }
  expect(expanded).toBe(true)
  expect(mostDots).toBe(4)
  expect(moved.size).toBe(4)
  expect(peak).toBeGreaterThan(0)
  expect(peak).toBeLessThan(90)
})

it('starts at the resting colors and keeps particle time through loop boundaries', () => {
  expect(animatedBlockRows(0)).toEqual(
    artwork.rows.map((_, index) => headerRow(index, true)),
  )

  const motion: TextMotion = {
    ...fallback.motion,
    particles: [track],
    wordParticles: [],
  }
  const period = motion.timing.particleMs
  const cell = track.cells[0]
  const lightAt = (time: number) =>
    textMotionFrame(time, handoff, motion).lights.get(cell)?.level ?? 0
  expect(lightAt(0)).toBe(0)
  expect(lightAt(30)).toBeGreaterThan(0)
  expect(lightAt(30)).toBeLessThan(lightAt(90))
  expect(lightAt(period)).toBeGreaterThan(0)
  expect(lightAt(period - 0.01)).toBeCloseTo(lightAt(period), 4)
  expect(lightAt(period + 0.01)).toBeCloseTo(lightAt(period), 4)
})

it('colors shield and word foreground cells and leaves bolt backgrounds for the gleam', () => {
  const col = artwork.wordColumn
  const wordTrack = { ...track, cells: [col, col + 1] as const }
  const frame = projectTextMotion(
    0.1,
    0,
    0.24,
    handoff,
    { phase: 0.95, tracks: [track] },
    { phase: 0.95, tracks: [wordTrack] },
  )
  const sample = (row: number, column: number) =>
    sampleBlockCell(projected[row]![column]!, frame, effects, slant, lighting)

  const [base, dot, glyph] = sample(1, 0)
  expect(base).toBe(artwork.rows[1]![0]![1])
  expect(dot).not.toBe(base)
  expect(glyph).toBeDefined()
  const [, shieldInk, white] = artwork.rows[1]![1]!
  const [litInk, litBolt] = sample(1, 1)
  expect(litInk).not.toBe(shieldInk)
  expect(litBolt).toBe(white)
  // A solid white cell in a custom shield has no foreground to light.
  const rows = artwork.rows.map(row => [...row])
  const [, ink, bolt] = rows[1]![1]!
  rows[1]![1] = [' ', ink, bolt!]
  const solid = { ...artwork, rows }
  const blank = projectBlockArtwork(solid, lighting)[1]![1]!
  expect(sampleBlockCell(blank, frame, effects, slant, lighting)).toEqual(
    blank.rest,
  )
  expect(sample(0, col)[0]).not.toBe(artwork.rows[0]![col]![1])
  expect(sample(0, col + 1)[0]).not.toBe(artwork.rows[0]![col + 1]![1])
  expect(sample(0, col + 2)).toEqual([artwork.rows[0]![col + 2]![1], undefined])
})

it('caps overlapping glints at the stronger contribution for a cell', () => {
  const empty = { phase: undefined, tracks: [] }
  const sample = (tracks: readonly TextParticleTrack[]) =>
    projectTextMotion(0.1, 0, 0.24, handoff, { phase: 0.95, tracks }, empty)
      .lights
  expect(sample([track, { ...track, radius: track.radius / 2 }])).toEqual(
    sample([track]),
  )
})
