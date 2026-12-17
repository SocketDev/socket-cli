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
import { parseDesign } from '../../../../../scripts/refresh/header/design.mts'
import { unicodeBlockMotion } from '../../../../../scripts/refresh/header/motion-asset.mts'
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
import { sampleTextParticle } from '../../../../../src/utils/terminal/header/text-motion.mts'
import generated from '../../../../../src/utils/terminal/header/unicode-block.generated.json' with {
  type: 'json',
}

const shield = (logo: ReturnType<typeof sampleBlockArtwork>) =>
  logo.rows.map(row => row.slice(0, 5))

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

it('projects colors onto the original shield, bolt, and lettering glyphs', async () => {
  const design = parseDesign(await readFile(designPath, 'utf8'))
  const source = await readLogo()
  const artwork = await blocks(source, design)
  expect(artwork).toEqual(generated.artwork)
  expect(artwork.columns).toBe(29)
  expect(headerRows).toEqual([
    '🬭🬹🬹🬹🬭 ▗▄▖       ▗       ▖    ',
    '█🬴 🬸█ ▚▄ ▗▀▚ ▞▀▘▐▄▘ ▞▚ ▝▛▘   ',
    '🬁🬎🬻🬎🬀 ▄▄▘▝▄▞ ▚▄▖▐ ▚ ▜▙  ▚▄   ',
  ])
  expect(
    artwork.rows.map(row =>
      row.flatMap((cell, column) => (cell[2] === undefined ? [] : [column])),
    ),
  ).toEqual([[], [1, 2, 3], [2]])
  for (const row of shield(artwork)) {
    expect(row.map(cell => cell[1])).toEqual([
      0xff00aa, 0xe21fc6, 0xc630de, 0xa93fef, 0x8c50ff,
    ])
  }
  expect(artwork.rows.flat().flatMap(cell => cell.slice(2))).toEqual(
    Array(4).fill(0xf7f3ef),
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
  expect(motion.wordShear).toBeCloseTo(1)
  expect(motion.lighting.word[2]).toMatchObject({ r: 0, g: 255, b: 0 })
  expect(motion.particles).toEqual(source.particles)
  expect(motion.gleamColors.peak).toEqual([0, 255, 0])

  const css = template.replace('#fffaff', 'rgb(0% 100% 0% / 50%)')
  const { lighting } = unicodeBlockMotion(design, artwork, css)
  expect(lighting.word[2]).toMatchObject({ r: 0, g: 255, b: 0, opacity: 0.5 })
})

it('uses the raster fade, growth, and direction within the v1.x glint window', () => {
  const track = generated.motion.particles[0]!
  expect(track.visibleFraction).toBe(0.45)
  for (const phase of [0.01, 0.07, 0.25, 0.48, 0.75, 1.25]) {
    const age = Math.min(1, particleAge(phase - track.delay) / 0.45)
    const sample = sampleTextParticle(track, phase)
    expect(sample.light).toBe(particleOpacity(age, track.fade))
    expect(sample.radius).toBe(particleRadiusAt(track.radius, age))
    expect(sample.x).toBeCloseTo(track.from.x * (1 - age) + track.to.x * age)
    expect(sample.y).toBeCloseTo(track.from.y * (1 - age) + track.to.y * age)
  }
})
