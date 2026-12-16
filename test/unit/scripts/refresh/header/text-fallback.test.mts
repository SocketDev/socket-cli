import { readFile } from 'node:fs/promises'
import { stripVTControlCharacters } from 'node:util'

import { expect, it } from 'vitest'

import {
  designPath,
  prepareHeaderArtwork,
  readLogo,
} from '../../../../../scripts/refresh/header/artwork.mts'
import { parseDesign } from '../../../../../scripts/refresh/header/design.mts'
import { textMotionSource } from '../../../../../scripts/refresh/header/motion-asset.mts'
import {
  headerRowsSource,
  parseBlockWordmark,
  parseSextantShield,
  sextantMask,
  textLogoRows,
} from '../../../../../scripts/refresh/header/text-fallback.mts'
import {
  headerCellHasBolt,
  headerRow,
  headerRows,
  headerTextColumns,
} from '../../../../../src/utils/terminal/header/art.mts'

it('generates the same sextant logo for the designer and terminal', async () => {
  const design = parseDesign(await readFile(designPath, 'utf8'))
  const generated = new URL(
    '../../../../../src/utils/terminal/header/fallback.generated.mts',
    import.meta.url,
  )
  expect(await readFile(generated, 'utf8')).toEqual(
    headerRowsSource(design.textShield, design.blockFallback),
  )
  const rows = textLogoRows(design.textShield, design.blockFallback)
  expect(rows).toEqual(headerRows)
  expect(rows.map(row => Array.from(row).length)).toEqual(
    rows.map(() => headerTextColumns),
  )
  expect(stripVTControlCharacters(headerRow(0, true))).toBe(rows[0])
  expect(headerRow(1, true)).toContain('\x1b[48;2;247;243;239m')
  expect(headerRow(1, true)).toContain('\x1b[49m')
  expect(headerRow(0, false)).toBe(rows[0])
})

it('generates terminal motion from the drawn SVG tracks and gradient styles', async () => {
  const design = parseDesign(await readFile(designPath, 'utf8'))
  const template = await readFile(
    new URL('../../../../../dev/designer/header.html', import.meta.url),
    'utf8',
  )
  const artwork = await prepareHeaderArtwork(await readLogo(), design)
  const source = textMotionSource(design, artwork, template)
  const generated = new URL(
    '../../../../../src/utils/terminal/header/text-motion.generated.json',
    import.meta.url,
  )
  expect(await readFile(generated, 'utf8')).toBe(source)
  for (const gleam of [{ shield: 1 }, { word: 1 }, {}]) {
    const { timing } = JSON.parse(
      textMotionSource({ ...design, gleam }, artwork, template),
    )
    expect(timing).toMatchObject({
      shieldGleam: Boolean(gleam.shield),
      wordGleam: Boolean(gleam.word),
    })
  }

  const changed = template
    .replace('skewX(-37)', 'skewX(-45)')
    .replace('stop-color: #fffaff', 'stop-color: lime')
  const motion = JSON.parse(textMotionSource(design, artwork, changed))
  expect(motion.wordShear).toBeCloseTo(1)
  expect(motion.lighting.word[2]).toMatchObject({ r: 0, g: 255, b: 0 })
  expect(motion.particles).toEqual(JSON.parse(source).particles)

  const css = template.replace('#fffaff', 'rgb(0% 100% 0% / 50%)')
  const { lighting } = JSON.parse(textMotionSource(design, artwork, css))
  expect(lighting.word[2]).toMatchObject({ r: 0, g: 255, b: 0, opacity: 0.5 })
})

it('keeps the tapered shield and stepped bolt within five cells', () => {
  const pixels = parseSextantShield(undefined).flatMap((row, y) => {
    const masks = Array.from(row, sextantMask)
    return [0, 2, 4].map(bit =>
      masks
        .map((mask, column) =>
          [bit, bit + 1]
            .map(i =>
              mask & (1 << i) ? '#' : headerCellHasBolt(y, column) ? '+' : '.',
            )
            .join(''),
        )
        .join(''),
    )
  })
  expect(pixels).toEqual([
    '..........',
    '..######..',
    '##########',
    '####++####',
    '###++++###',
    '####++####',
    '.###+####.',
    '..######..',
    '....##....',
  ])
})

it('round-trips custom shield and wordmark rows', async () => {
  const design = parseDesign(await readFile(designPath, 'utf8'))
  const textShield = ['█🬹🬹🬹🬭', ...design.textShield.slice(1)]
  const blockFallback = parseBlockWordmark([
    '     █▄▖' + ' '.repeat(120),
    ...design.blockFallback.slice(1),
  ])
  expect(Array.from(textLogoRows(textShield, blockFallback)[0]!).length).toBe(
    headerTextColumns,
  )
  expect(
    parseDesign(JSON.stringify({ ...design, textShield, blockFallback })),
  ).toEqual({ ...design, textShield, blockFallback })
  const { textShield: _, ...legacyDesign } = design
  expect(
    parseDesign(JSON.stringify({ ...legacyDesign, sextantShield: textShield })),
  ).toEqual({ ...design, textShield })
})

it('fits older shield drafts to five cells', () => {
  expect(parseSextantShield(['🬻█🬬🬺', '█🬐🬠█', '🬊🬺█🬆'])).toEqual(
    parseSextantShield(undefined),
  )
  expect(parseSextantShield(['🬹█🬝█🬹', '█🬴 🬸█', '🬂🬬🬻🬝🬂'])).toEqual(
    parseSextantShield(undefined),
  )
  expect(
    parseSextantShield(['██████', '██████', '██████']).map(
      row => Array.from(row).length,
    ),
  ).toEqual([5, 5, 5])
  expect(sextantMask('▌')).toBe(21)
  expect(sextantMask('▐')).toBe(42)
  expect(sextantMask('█')).toBe(63)
  expect(() => parseSextantShield(['🬀', '    ', '    '])).toThrow(
    'Use 5 text shield cells',
  )
  expect(() => parseBlockWordmark(['⣿', '', ''])).toThrow(
    'Use block characters',
  )
})
