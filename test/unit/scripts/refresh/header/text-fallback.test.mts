import { readFile } from 'node:fs/promises'
import { stripVTControlCharacters } from 'node:util'

import { decodePngRgba } from '@termless/core'
import { expect, it } from 'vitest'

import {
  designPath,
  prepareHeaderArtwork,
  readLogo,
} from '../../../../../scripts/refresh/header/artwork.mts'
import { sampleBlockArtwork } from '../../../../../scripts/refresh/header/block-artwork.mts'
import {
  density,
  parseDesign,
} from '../../../../../scripts/refresh/header/design.mts'
import { unicodeBlockMotion } from '../../../../../scripts/refresh/header/motion-asset.mts'
import {
  mapShieldParticles,
  mapWordParticles,
  textMotionData,
} from '../../../../../scripts/refresh/header/text-motion.mts'
import { blockTiles } from '../../../../../src/utils/terminal/header/block-grid.mts'
import {
  headerRow,
  headerRows,
  headerTextColumns,
} from '../../../../../src/utils/terminal/header/block-logo.mts'
import {
  particleAge,
  particleOpacity,
  particleRadiusAt,
} from '../../../../../src/utils/terminal/header/particle-sample.mts'
import {
  sampleTextParticle,
  sampleTextParticleCells,
} from '../../../../../src/utils/terminal/header/text-motion.mts'
import generated from '../../../../../src/utils/terminal/header/unicode-block.generated.json' with {
  type: 'json',
}

import type { BlockArtwork } from '../../../../../src/utils/terminal/header/block-grid.mts'

const shield = (logo: ReturnType<typeof sampleBlockArtwork>) =>
  logo.rows.map(row => row.slice(0, 6))

const glyphs = (logo: ReturnType<typeof sampleBlockArtwork>) =>
  logo.rows.map(row => row.map(([glyph]) => glyph))

const green = (logo: ReturnType<typeof sampleBlockArtwork>) =>
  logo.rows
    .flat()
    .some(
      ([, color]) =>
        ((color >> 8) & 255) > color >> 16 &&
        ((color >> 8) & 255) > (color & 255),
    )

async function blocks(source: string, design: ReturnType<typeof parseDesign>) {
  const artwork = await prepareHeaderArtwork(source, design)
  return sampleBlockArtwork(
    decodePngRgba(artwork.images[2]),
    decodePngRgba(await artwork.boltMask()),
    artwork.inkSplit,
    design,
  )
}

it('frames the wordmark with a wider shield above and below the S', () => {
  const artwork = generated.artwork as unknown as BlockArtwork
  const tiles = blockTiles(artwork)
  const bounds = (part: typeof tiles) => [
    Math.min(...part.map(tile => tile.y)),
    Math.max(...part.map(tile => tile.y + tile.height)),
  ]
  expect(bounds(tiles.filter(tile => tile.kind === 'shield'))).toEqual([0, 18])
  expect(bounds(tiles.filter(tile => tile.kind === 'word'))).toEqual([3, 16])
  const shieldRows = Array.from({ length: 9 }, (_, y) =>
    tiles.filter(tile => tile.kind !== 'word' && tile.y === y * 2),
  )
  expect(shieldRows.map(row => row.length)).toEqual([
    7, 11, 11, 11, 11, 11, 9, 7, 3,
  ])
  expect(
    shieldRows.map(row =>
      row.filter(tile => tile.kind === 'bolt').map(tile => tile.x),
    ),
  ).toEqual([[], [], [5], [4, 5], [3, 4, 5, 6, 7], [5, 6], [5], [], []])
})

it('projects colors onto the bolt, shield, and lettering glyphs', async () => {
  const design = parseDesign(await readFile(designPath, 'utf8'))
  const source = await readLogo()
  const artwork = await blocks(source, design)
  expect(
    parseDesign(
      JSON.stringify({ ...design, textShield: ['🬭🬹🬹🬹🬭', '█🬴 🬸█', '🬁🬎🬻🬎🬀'] }),
    ).textShield,
  ).toEqual(design.textShield)
  expect(artwork).toEqual(generated.artwork)
  expect(artwork.columns).toBe(29)
  expect(headerRows).toEqual([
    '🬹█🬝█🬺🬓  ▗▄▖       ▗       ▖  ',
    '█🬴🬏🬡█▌  ▚▄ ▗▀▚ ▞▀▘▐▄▘ ▞▚ ▝▛▘ ',
    '🬁🬎🬺🬝🬆   🬋🬋🬀🬁🬋🬅 🬈🬋🬃🬉 🬈 🬊🬌  🬈🬋 ',
  ])
  expect(
    artwork.rows.map(row =>
      row.flatMap((cell, column) => (cell[2] === undefined ? [] : [column])),
    ),
  ).toEqual([[2], [1, 2, 3], [2]])
  for (const row of shield(artwork)) {
    expect(row.map(cell => cell[1])).toEqual([
      0xff00aa, 0xe719c0, 0xd029d5, 0xb837e6, 0xa044f5, 0x8c50ff,
    ])
  }
  expect(artwork.rows.flat().flatMap(cell => cell.slice(2))).toEqual(
    Array(5).fill(0xf7f3ef),
  )
  for (const [row, line] of headerRows.entries()) {
    expect(Array.from(line)).toHaveLength(headerTextColumns)
    expect(stripVTControlCharacters(headerRow(row, true))).toBe(line)
    expect(headerRow(row, false)).toBe(line)
  }

  const larger = await blocks(source, { ...design, layout: 'larger' })
  const tighter = await blocks(source, { ...design, layout: 'tighter' })
  expect(glyphs(larger)).toEqual(glyphs(artwork))
  expect(shield(larger)).toEqual(shield(artwork))
  expect(shield(tighter)).toEqual(shield(artwork))
  expect(glyphs(tighter)).toEqual(glyphs(artwork))

  const smallerDots = await blocks(source, {
    ...design,
    shield: { ...design.shield, size: 65, taper: 20, edgeTaper: 5 },
  })
  expect(glyphs(smallerDots)).toEqual(glyphs(artwork))
  expect(shield(smallerDots)).toEqual(shield(artwork))
  const outlined = await blocks(source, {
    ...design,
    shieldOutline: true,
    shieldOutlineColor: '#16a34a',
    shieldOutlineWidth: 1.4,
  })
  expect(glyphs(outlined)).toEqual(glyphs(artwork))
  expect(outlined).not.toEqual(artwork)
  expect(green(artwork)).toBe(false)
  expect(green(outlined)).toBe(true)
})

it('generates terminal motion from the drawn SVG tracks and gradient styles', async () => {
  const design = parseDesign(await readFile(designPath, 'utf8'))
  const template = await readFile(
    new URL('../../../../../dev/designer/header.html', import.meta.url),
    'utf8',
  )
  const artwork = await prepareHeaderArtwork(await readLogo(), design)
  const source = unicodeBlockMotion(design, artwork, template)
  expect(source).toEqual(generated.motion)
  expect(unicodeBlockMotion(design, artwork, template)).toEqual(source)
  expect(source.particles).toHaveLength(4)
  expect(source.wordParticles).toEqual([])
  const grid = generated.artwork as unknown as BlockArtwork
  const shieldInk = new Set(
    blockTiles(grid)
      .filter(tile => tile.kind === 'shield')
      .map(tile => tile.row * grid.columns + tile.column),
  )
  for (const track of source.particles) {
    const [first, second] = track.cells
    expect(shieldInk.has(first) && shieldInk.has(second)).toBe(true)
    // The bolt now separates the solid cells. Each dot travels inside one.
    expect(first).toBe(second)
    const [start, end] = track.steps!
    const from = Math.log2(start)
    const to = Math.log2(end)
    expect((to % 2) - (from % 2)).toBe(Math.sign(track.to.x - track.from.x))
    expect(Math.floor(to / 2) - Math.floor(from / 2)).toBe(
      Math.sign(track.to.y - track.from.y),
    )
    expect(grid.rows.flat()[first]![0]).toBe('█')
    const original = artwork.particles.shield.find(
      dot => dot.delay === track.delay && dot.fade === track.fade,
    )!
    expect(original).toBeDefined()
    const { height, width, x, y } = artwork.fields.shield
    expect(track.from.x).toBeCloseTo(
      (2 * density * (original.x - x)) / width - 1,
    )
    expect(track.from.y).toBeCloseTo(
      (2 * density * (original.y - y)) / height - 1,
    )
    expect(track.to.x - track.from.x).toBeCloseTo(
      (2 * density * original.dx) / width,
    )
    expect(track.to.y - track.from.y).toBeCloseTo(
      (2 * density * original.dy) / height,
    )
    expect(track.radius).toBeCloseTo(
      (2 * density * original.radius) / Math.min(width, height),
    )
  }
  const gap = Math.abs(source.particles[0]!.delay - source.particles[1]!.delay)
  expect(Math.min(gap, 1 - gap)).toBeGreaterThan(0.25)
  const faster = {
    ...design,
    particles: {
      ...design.particles,
      shield: { ...design.particles.shield, speed: 1.6 },
    },
  }
  const fasterMotion = unicodeBlockMotion(faster, artwork, template)
  expect(fasterMotion.timing.particleMs).toBe(source.timing.particleMs / 2)
  expect(fasterMotion.particles).toEqual(source.particles)
  const reversedGravity = {
    ...design,
    particles: {
      ...design.particles,
      shield: { ...design.particles.shield, gravity: 1 },
    },
  }
  const changedArtwork = await prepareHeaderArtwork(
    await readLogo(),
    reversedGravity,
  )
  expect(
    unicodeBlockMotion(reversedGravity, changedArtwork, template).particles,
  ).not.toEqual(source.particles)
  for (const gleam of [{ shield: 1 }, { word: 1 }, {}]) {
    const { timing } = unicodeBlockMotion(
      { ...design, gleam },
      artwork,
      template,
    )
    expect(timing).toMatchObject({
      shieldGleam: Boolean(gleam.shield),
      wordGleam: Boolean(gleam.word),
    })
  }

  const changed = template
    .replace('skewX(-37)', 'skewX(-45)')
    .replace('stop-color: #fffaff', 'stop-color: lime')
  const motion = unicodeBlockMotion(design, artwork, changed)
  expect(motion.wordAngleDegrees).toBe(-45)
  expect(motion.wordShear).toBeCloseTo(1)
  expect(motion.lighting.word[2]).toMatchObject({ r: 0, g: 255, b: 0 })
  expect(motion.particles).toEqual(source.particles)
  expect(motion.gleamColors.peak).toEqual([0, 255, 0])

  const css = template.replace('#fffaff', 'rgb(0% 100% 0% / 50%)')
  const { lighting } = unicodeBlockMotion(design, artwork, css)
  expect(lighting.word[2]).toMatchObject({ r: 0, g: 255, b: 0, opacity: 0.5 })
})

it('uses the raster fade, growth, and direction throughout the particle cycle', () => {
  const source = generated.motion.particles[0]!
  const track = {
    ...source,
    cells: [0, 1] as const,
    handoff: [0.25, 0.75] as const,
  }
  for (const phase of [0.01, 0.07, 0.25, 0.48, 0.75, 1.25]) {
    const age = particleAge(phase - track.delay)
    const sample = sampleTextParticle(track, phase)
    const weights = sampleTextParticleCells(track, phase)
    expect(sample.light).toBe(particleOpacity(age, track.fade))
    expect(weights.first + weights.second).toBeCloseTo(sample.light)
    expect(weights.radius).toBe(particleRadiusAt(track.radius, age))
    expect(sample.radius).toBe(weights.radius)
    expect(sample.x).toBeCloseTo(track.from.x * (1 - age) + track.to.x * age)
    expect(sample.y).toBeCloseTo(track.from.y * (1 - age) + track.to.y * age)
  }
  const first = sampleTextParticleCells(track, track.delay + 0.2)
  const second = sampleTextParticleCells(track, track.delay + 0.8)
  expect(first.first).toBeGreaterThan(first.second)
  expect(second.first).toBeLessThan(second.second)
  expect(sampleTextParticle(track, track.delay).light).toBe(0)
  expect(sampleTextParticle(track, track.delay + 0.95).light).toBeGreaterThan(0)
  const [start, end] = track.handoff
  const middle = sampleTextParticleCells(track, track.delay + (start + end) / 2)
  expect(middle.first).toBeCloseTo(middle.second)
})

it('selects real word tracks only while their layer is active', async () => {
  const saved = parseDesign(await readFile(designPath, 'utf8'))
  const design = {
    ...saved,
    wordStyle: 'rim' as const,
    particles: {
      ...saved.particles,
      word: { ...saved.particles.word, animate: true as const },
    },
  }
  const { fields, particles } = await prepareHeaderArtwork(
    await readLogo(),
    design,
  )
  const source = textMotionData(design, fields, particles)
  expect(source.wordParticles).toHaveLength(2)
  expect(
    source.wordParticles.every(track => track.cells[0] !== track.cells[1]),
  ).toBe(true)
  expect(
    source.wordParticles.every(track =>
      particles.word.some(
        dot => dot.delay === track.delay && dot.fade === track.fade,
      ),
    ),
  ).toBe(true)

  const { timing, wordParticles } = textMotionData(
    { ...design, wordStyle: 'solid' },
    fields,
    particles,
  )
  expect(timing.wordParticleMs).toBe(0)
  expect(wordParticles).toEqual([])
  const disabled = textMotionData(saved, fields, particles)
  expect(disabled.wordParticles).toEqual([])
  const shieldDisabled = textMotionData(
    {
      ...design,
      particles: {
        ...design.particles,
        shield: { agitation: 1, gravity: 0 },
      },
    },
    fields,
    particles,
  )
  expect(shieldDisabled.timing.particleMs).toBe(0)
  expect(shieldDisabled.particles).toEqual([])
  expect(shieldDisabled.wordParticles).toEqual(source.wordParticles)
})

it('rejects shield paths in the same row or column, even at different delays', () => {
  const design = {
    textShield: ['██████', '██████', '██████'],
    blockFallback: ['     ', '     ', '     '],
  }
  const field = {
    x: 0,
    y: 0,
    width: 12 * density,
    height: 9 * density,
    data: new Uint16Array(0),
  }
  const first = {
    x: 0.5,
    y: 0.5,
    dx: 1,
    dy: 1,
    delay: 0,
    fade: 0.15,
    radius: 0.3,
  }
  const pair = (x: number, y: number) =>
    mapShieldParticles(field, [first, { ...first, x, y, delay: 0.4 }], design)
  // The same dot can differ by one floating-point step across Node versions.
  const rounded = { ...first, radius: 0.1 + 0.2 }
  expect(mapShieldParticles(field, [rounded], design)).toEqual(
    mapShieldParticles(field, [first], design),
  )
  expect(pair(8.5, 0.5)).toHaveLength(1)
  expect(pair(0.5, 3.5)).toHaveLength(1)
  expect(pair(8.5, 3.5)).toHaveLength(2)
})

it('adapts handoffs to custom glyphs and skips empty ink', async () => {
  const design = parseDesign(await readFile(designPath, 'utf8'))
  const empty = {
    textShield: ['      ', '      ', '      '],
    blockFallback: design.blockFallback.map(row => ' '.repeat(row.length)),
  }
  const field = {
    x: 0,
    y: 0,
    width: 100 * density,
    height: 100 * density,
    data: new Uint16Array(0),
  }
  const track = {
    x: 35,
    y: 50,
    dx: 30,
    dy: 0,
    delay: 0.2,
    fade: 0.15,
    radius: 2,
  }
  expect(mapShieldParticles(field, [track], empty)).toEqual([])
  expect(mapWordParticles(field, [track], empty)).toEqual([])
  const sparse = {
    ...empty,
    blockFallback: ['     █', ...empty.blockFallback.slice(1)],
  }
  expect(mapWordParticles(field, [track], sparse)).toMatchObject([
    { cells: [8, 8] },
  ])
  const pair = {
    ...sparse,
    blockFallback: ['     ██', ...empty.blockFallback.slice(1)],
  }
  expect(mapWordParticles(field, [track], pair)).toMatchObject([
    { cells: [8, 9] },
  ])
  expect(
    mapWordParticles(field, [{ ...track, x: 65, dx: -track.dx }], pair),
  ).toMatchObject([{ cells: [9, 8] }])
})
