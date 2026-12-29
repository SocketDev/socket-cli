import { readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'

import { decodePngRgba, encodePng } from '@termless/core'
import sharp from 'sharp'
import { expect, it } from 'vitest'

import { assertSamePngPixels } from '../../../../../scripts/assets/codecs/oxipng.mts'
import {
  designPath,
  logoFields,
  logoOutlines,
  makeField,
  prepareHeaderArtwork,
  readLogo,
  renderHeaderImages,
} from '../../../../../scripts/refresh/header/artwork.mts'
import {
  brushSegment,
  fillAt,
  readBrush,
  writeBrush,
} from '../../../../../scripts/refresh/header/brush.mts'
import {
  type Dot,
  brushGapPlan,
  density,
  dotRadius,
  dotSizeRange,
  fitDots,
  layouts,
  parseDesign,
  parts,
  renderDots,
  renderLogoOutline,
  renderLogoOutlineMask,
  renderPlacedDots,
  renderWordRim,
  renderWordRimCore,
  rimMinSpacing,
  shieldGrid,
  shieldRimDots,
  shieldRimPitch,
  touchesBolt,
  wordRimBleed,
  wordRimDots,
} from '../../../../../scripts/refresh/header/design.mts'
import {
  buildHeaderMotion,
  buildHeaderSprites,
  encodeMaskBlock,
  gleamFrames,
  headerSources,
  refreshHeaderGleam,
} from '../../../../../scripts/refresh/header/gleam.mts'
import {
  fitRestingParticle,
  fitWordRimParticles,
  particleTracks,
  prepareDottedWordParticleTracks,
  prepareShieldParticleTracks,
  prepareWordRimParticleTracks,
  sampleParticle,
  wordExterior,
  wordParticleTracks,
} from '../../../../../scripts/refresh/header/particles.mts'
import {
  animationTiming,
  mapGleamPhase,
  replayIssue,
} from '../../../../../scripts/refresh/header/timing.mts'
import {
  canCropSheet,
  compactPng as compactPreview,
  frameSchedule,
  gleamDuration,
  headerColumns,
  headerLayers,
  particleCrops,
  sheetPatch,
  spriteCrop,
} from '../../../../../src/utils/terminal/header/art.mts'
import {
  decodeMaskBlock,
  inkMask,
  lightBounds,
  lightStrip,
  paintStrip,
} from '../../../../../src/utils/terminal/header/light.mts'
import { sheetForRate } from '../../../../../src/utils/terminal/header/render.mts'
import { sheetUrl } from '../../../../../src/utils/terminal/header/sheet.mts'
import artwork from '../../../../../src/utils/terminal/header/sprites.generated.json' with {
  type: 'json',
}

const alpha = (data: Uint8Array) => data.filter((_, i) => i % 4 === 3)

function dottedTestDesign() {
  return parseDesign(
    JSON.stringify({
      layout: 'official',
      shield: { size: 90, taper: 0, gapFill: 0 },
      bolt: { size: 90, taper: 0, gapFill: 0 },
      word: { size: 90, taper: 60, gapFill: 0 },
    }),
  )
}

const solidFrame = (width: number, color: readonly number[]) =>
  encodePng({
    width,
    height: 1,
    data: Uint8Array.from({ length: width * 4 }, (_, i) => color[i % 4]!),
  })

it('stores changes across bitmap bytes and clears stale pixels on reuse', () => {
  const first = Uint8Array.of(0, 17, 0, 0, 0, 0, 0, 2, 0)
  const next = Uint8Array.of(0, 17, 0, 0, 0, 0, 0, 0, 255)
  const frames = [first, next, first]
  const packed = encodeMaskBlock(frames)
  const output = new Uint8Array(first.length * frames.length).fill(99)
  expect(packed.length).toBeLessThan(output.length)
  decodeMaskBlock(packed, first.length, output)
  expect(output).toEqual(Uint8Array.of(...first, ...next, ...first))
})

it('rejects a draft with a different loop before rebuilding the shipped art', async () => {
  const design = parseDesign(await readFile(designPath, 'utf8'))
  // At 75% the clocks can still align, but the cycle grows to 5.33 seconds.
  design.particles.shield.speed = 0.75
  const dir = await mkdtemp(join(tmpdir(), 'socket-logo-'))
  try {
    const path = join(dir, 'draft.json')
    await writeFile(path, JSON.stringify(design))
    await expect(refreshHeaderGleam(true, path)).rejects.toThrow('80%')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it(
  'ships the same timed motion that the frame renderer produces',
  { timeout: 90_000 },
  async () => {
    const design = parseDesign(await readFile(designPath, 'utf8'))
    const artworkSource = await prepareHeaderArtwork(await readLogo(), design)
    expect(
      replayIssue(animationTiming(design, artworkSource.fields), design.gleam),
    ).toBeUndefined()
    const dotted = artworkSource.images[2]
    for (const [index, file] of headerSources.entries()) {
      assertSamePngPixels(
        artworkSource.images[index]!,
        readFileSync(new URL(`../../../../../${file}`, import.meta.url)),
      )
    }
    const motion = await buildHeaderMotion(artworkSource, design)
    const { cropped, dots, sheet, ...layout } = buildHeaderSprites(
      dotted,
      motion,
    )
    if (motion) {
      // Rebuild every sweep from the shipped tiles. Compare even transparent
      // pixels so a bad crop, offset or row wrap can't hide in a screenshot.
      const poster = decodePngRgba(Buffer.from(artwork.dots, 'base64'))
      expect(
        Buffer.from(poster.data).equals(motion.frames[layout.loopFrame]!.data),
      ).toBe(true)
      const atlas = decodePngRgba(readFileSync(sheetUrl))
      const restored = Buffer.alloc(layout.width * layout.height * 4)
      for (let i = 0; i < layout.loopFrame; i++) {
        const crop = spriteCrop(layout, i)
        restored.fill(0)
        for (let y = 0; y < layout.height; y++) {
          const start = ((crop.top + y) * atlas.width + crop.left) * 4
          restored.set(
            atlas.data.subarray(start, start + crop.width * 4),
            (y * layout.width + crop.offset) * 4,
          )
        }
        expect(restored.equals(motion.frames[i]!.data), 'gleam ' + i).toBe(true)
      }
      for (const part of ['shield', 'word'] as const) {
        const blocks = artwork.masks[part]
        if (!artwork.light[part]) {
          expect(blocks).toHaveLength(0)
          continue
        }
        const { frameCount: count, framesPerBlock } = artwork.masks
        const { left, width } = lightBounds(part, layout.width)
        const size = width * layout.height
        expect(blocks).toHaveLength(Math.ceil(count / framesPerBlock))
        for (const [block, encoded] of blocks.entries()) {
          const first = block * framesPerBlock
          const length = Math.min(count - first, framesPerBlock)
          const deltas = brotliDecompressSync(Buffer.from(encoded, 'base64'))
          const masks = Buffer.alloc(size * length)
          decodeMaskBlock(deltas, size, masks)
          for (let i = 0; i < length; i++) {
            const frame = motion.frames[layout.loopFrame + first + i]!
            const expected = inkMask(
              frame.data,
              frame.width,
              left,
              width,
              frame.height,
            )
            expect(
              masks.subarray(i * size, (i + 1) * size).equals(expected),
            ).toBe(true)
          }
        }
      }
      expect(motion.ends).toHaveLength(motion.frames.length)
      const loopStart = motion.ends.indexOf(motion.loopStartMs!)
      expect(loopStart).toBeGreaterThanOrEqual(0)
      expect(motion.frames[loopStart + 1]!.data).not.toEqual(
        motion.frames.at(-1)!.data,
      )
      expect(
        motion.ends.every((end, i) => end > (motion.ends[i - 1] ?? 0)),
      ).toBe(true)
    }
    expect(artwork).toMatchObject(layout)
    for (const [original, encoded] of [
      [dots, artwork.dots],
      [sheet, readFileSync(sheetUrl, 'base64')],
      ...cropped.map(
        ({ png, rates }) =>
          [png, sheetForRate(rates[0]!).toString('base64')] as const,
      ),
    ] as const) {
      const shipped = Buffer.from(encoded, 'base64')
      assertSamePngPixels(original, shipped)
      expect(shipped.byteLength).toBeLessThan(original.byteLength)
    }
    const frames = gleamFrames(
      decodePngRgba(Buffer.from(artwork.dots, 'base64')),
    )
    const first = frames[0]!
    expect(frames.at(-1)!.data).toEqual(first.data)
    expect(alpha(first.data).every(value => !value)).toBe(true)

    // Check the moving pixels on the shield, middle letters, and final t.
    for (const [index, left, right] of [
      [19, 0, 64],
      [58, 110, 175],
      [106, 248, 295],
    ] as const) {
      const frame = frames[index]!
      const columns = []
      for (let i = 0; i < frame.data.length; i += 4) {
        if (frame.data[i + 3]! > 30) {
          columns.push((i / 4) % frame.width)
        }
      }
      expect(columns.length).toBeGreaterThan(0)
      expect(Math.min(...columns)).toBeGreaterThanOrEqual(left)
      expect(Math.max(...columns)).toBeLessThanOrEqual(right)
    }
  },
)

it('keeps masks for the whole sweep and none for the pause at any rate', () => {
  const { frameEnds, loopFrame, loopStartMs: sweep, masks, periods } = artwork
  const cutoff = loopFrame + masks.frameCount
  expect(frameEnds[cutoff - 2]!).toBeLessThan(2 * sweep)
  expect(frameEnds[cutoff - 1]!).toBeGreaterThanOrEqual(2 * sweep)
  const cycle = Math.max(periods.shield, periods.word)
  for (let fps = 1; fps <= 120; fps++) {
    const schedule = frameSchedule(artwork, fps)
    const { frameEnds: ends, loopFrame: split } = schedule
    for (let i = split; i < ends.length; i++) {
      const elapsed = cycle + ends[i - 1]! - sweep + 0.001
      const { base, overlay } = headerLayers(
        ends,
        split,
        elapsed,
        elapsed % cycle,
      )
      if (overlay >= 0 && schedule.source(base) >= cutoff) {
        throw new Error(`Missing mask at ${fps} FPS after ${elapsed} ms`)
      }
    }
  }
})

it('keeps every scheduled tile inside a pixel-identical sheet at each rate', () => {
  const png = readFileSync(sheetUrl)
  const full = decodePngRgba(png)
  // iTerm2 scales the whole sheet before Metal samples individual tiles.
  expect(Math.max(full.width, full.height)).toBeLessThanOrEqual(4096)
  const heights = new Map<number, number>()
  for (const patch of artwork.crops) {
    const { prefix, rates, suffix } = patch
    const small = sheetForRate(rates[0]!)
    expect(small.buffer.byteLength).toBe(small.byteLength)
    // Catch encoder changes that silently put another sheet in the bundle.
    expect(prefix.length + suffix.length).toBeLessThan(small.length / 20)
    expect(
      compactPreview(png.toString('base64'), patch) ===
        small.toString('base64'),
    ).toBe(true)
    const crop = decodePngRgba(small)
    expect(crop.height).toBeLessThan(full.height)
    expect(crop.width).toBe(full.width)
    expect(
      Buffer.from(crop.data).equals(full.data.subarray(0, crop.data.length)),
    ).toBe(true)
    for (const fps of rates) {
      expect(heights.has(fps)).toBe(false)
      expect(sheetPatch(artwork.crops, fps)).toBe(patch)
      heights.set(fps, crop.height)
    }
  }
  for (let fps = 1; fps <= 120; fps++) {
    const schedule = frameSchedule(artwork, fps)
    const height = heights.get(fps) ?? full.height
    expect(
      schedule.frameEnds.every((_, i) => {
        const crop = spriteCrop(artwork, schedule.source(i))
        return (
          crop.left + crop.width <= full.width &&
          crop.top + crop.height <= height
        )
      }),
      fps + ' Hz',
    ).toBe(true)
  }
})

it('packs exactly the 60 Hz tiles in the shortest sheet', () => {
  const schedule = frameSchedule(artwork, 60)
  const small = decodePngRgba(sheetForRate(60))
  const sampled = new Set(schedule.frameEnds.map((_, i) => schedule.source(i)))
  for (let i = 0; i < artwork.frameEnds.length; i++) {
    const crop = spriteCrop(artwork, i)
    expect(crop.top + crop.height <= small.height, 'tile ' + i).toBe(
      sampled.has(i),
    )
  }
})

it('fits each gleam to whole cells and keeps a blank clearing tile', () => {
  const blank = solidFrame(80, [0, 0, 0, 0])
  const frames = [blank, blank, blank].map(png => decodePngRgba(png))
  frames[0]!.data[3 * 4 + 3] = 255
  frames[0]!.data[8 * 4 + 3] = 255
  frames[1]!.data[79 * 4 + 3] = 255
  const layout = buildHeaderSprites(blank, {
    frames,
    ends: [20, 40, 60],
    loopStartMs: null,
  })
  expect(spriteCrop(layout, 0)).toMatchObject({ offset: 2, width: 8 })
  expect(spriteCrop(layout, 1)).toMatchObject({ offset: 78, width: 2 })
  expect(spriteCrop(layout, 2)).toMatchObject({ offset: 0, width: 2 })
})

it('places the resting artwork before the animated frames', () => {
  const dotted = solidFrame(2, [20, 30, 220, 255])
  const first = decodePngRgba(solidFrame(2, [80, 120, 180, 255]))
  const { sheet } = buildHeaderSprites(dotted, {
    frames: [first],
    ends: [60],
    loopStartMs: null,
  })
  const { data } = decodePngRgba(sheet)
  expect(data.subarray(0, 8)).toEqual(decodePngRgba(dotted).data)
  expect(data.subarray(8)).toEqual(first.data)
})

it('rejects changes to the dimensions, color, or alpha', () => {
  const data = Uint8Array.of(20, 40, 60, 255, 80, 100, 120, 128)
  const original = encodePng({ width: 2, height: 1, data })
  expect(() =>
    assertSamePngPixels(original, encodePng({ width: 1, height: 2, data })),
  ).toThrow('dimensions')
  for (const channel of [0, 1, 2, 3]) {
    const changed = data.slice()
    changed[channel] = changed[channel]! - 1
    expect(() =>
      assertSamePngPixels(
        original,
        encodePng({ width: 2, height: 1, data: changed }),
      ),
    ).toThrow('pixel data')
  }
})

it('keeps size and taper independent when importing an editor design', async () => {
  const design = dottedTestDesign()
  const source = await readLogo()
  const original = await renderHeaderImages(source, design)
  const edited = parseDesign(
    JSON.stringify({
      ...design,
      bolt: { ...design.bolt, taper: design.bolt.taper === 0 ? 100 : 0 },
    }),
  )
  const [full, pixelated, dotted] = await renderHeaderImages(source, edited)
  expect(full.equals(original[0])).toBe(true)
  expect(pixelated.equals(original[1])).toBe(true)
  expect(dotted.equals(original[2])).toBe(false)
  expect(() =>
    parseDesign(
      JSON.stringify({
        ...design,
        word: { size: 0, taper: 35 },
      }),
    ),
  ).toThrow('Invalid word size')
})

it('keeps the same gap and pitch through the lower bolt as its dots get bigger', async () => {
  const field = await makeField(await readLogo(), 'bolt')
  let previous = Infinity
  for (let size = dotSizeRange.min; size <= dotSizeRange.max; size += 1) {
    const { dots } = fitDots(field, 'bolt', size)
    expect(dots.length).toBeLessThanOrEqual(previous)
    previous = dots.length
    const rows = new Map<number, number[]>()
    for (const { x, y } of dots) {
      if (!rows.has(y)) {
        rows.set(y, [])
      }
      rows.get(y)!.push(x)
    }
    const ordered = [...rows]
    const pitch = ordered[1]![0] - ordered[0]![0]
    for (let i = 1; i < ordered.length; i += 1) {
      const [y, xs] = ordered[i]!
      const [above, neighbors] = ordered[i - 1]!
      expect(y - above).toBeCloseTo(pitch, 5)
      expect(xs.some(x => neighbors.includes(x))).toBe(true)
    }
  }
})

it('draws equal dot diameters across components and layouts with taper off', async () => {
  const fields = await logoFields(await readLogo())
  for (const part of parts) {
    const field = fields[part]
    for (const layout of ['official', 'larger', 'tighter'] as const) {
      const transformScale = part === 'word' ? 1 : layouts[layout].scale
      for (const size of [dotSizeRange.min, 50, 100, dotSizeRange.max]) {
        const grid = fitDots(field, part, size, layout)
        const svg = renderDots(part, grid, 0)
        const radii = new Set(
          [...svg.matchAll(/ r="([\d.]+)"/gu)].map(match => Number(match[1])),
        )
        expect(radii.size).toBe(1)
        expect([...radii][0]! * 2 * transformScale).toBeCloseTo(
          (1.27 * size) / 100,
          2,
        )
      }
    }
  }
})

it('visibly tapers the outer bolt dots while keeping the core and grid in place', async () => {
  const field = await makeField(await readLogo(), 'bolt')
  for (const layout of ['official', 'larger'] as const) {
    for (let size = dotSizeRange.min; size <= dotSizeRange.max; size += 1) {
      const grid = fitDots(field, 'bolt', size, layout)
      const shallowest = Math.min(...grid.dots.map(dot => dot.depth))
      const deepest = Math.max(...grid.dots.map(dot => dot.depth))
      const outline = grid.dots.findIndex(dot => dot.depth === shallowest)
      const core = grid.dots.findIndex(dot => dot.depth === deepest)
      for (const taper of [0, 50, 100]) {
        const circles = [
          ...renderDots('bolt', grid, taper).matchAll(
            /cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"/gu,
          ),
        ]
        expect(circles.length).toBe(grid.dots.length)
        expect(circles[outline]!.slice(1, 3)).toEqual([
          grid.dots[outline]!.x.toFixed(3),
          grid.dots[outline]!.y.toFixed(3),
        ])
        expect(circles[outline]![3]).toBe(
          (grid.radius * (1 - (0.65 * taper) / 100)).toFixed(3),
        )
        expect(circles[core]![3]).toBe(grid.radius.toFixed(3))
      }
    }
  }
})

it('leaves a clear column between the dotted o and c at 94% lettering', async () => {
  const field = await makeField(await readLogo(), 'word')
  const { dots, radius } = fitDots(field, 'word', 94)
  // The official SVG places the o between x=38 and x=51 and the c before x=63.
  const o = dots.filter(({ x }) => x > 38 && x < 51)
  const c = dots.filter(({ x }) => x >= 51 && x < 63)
  expect(o.length).toBeGreaterThan(0)
  expect(c.length).toBeGreaterThan(0)
  const rows = new Set(o.map(dot => dot.y))
  const widths = [...rows].map(y => o.filter(dot => dot.y === y).length)
  for (let i = 0; i < widths.length / 2; i++) {
    expect(widths[i]).toBe(widths.at(-1 - i))
  }
  const clearWidth =
    Math.min(...c.map(dot => dot.x)) -
    Math.max(...o.map(dot => dot.x)) -
    2 * radius
  expect(clearWidth).toBeGreaterThanOrEqual(2 * radius)
})

const exactDotKey = ({ depth, x, y }: Dot) => `${x},${y},${depth}`
const dotKey = (x: number, y: number, depth: number) =>
  [x.toFixed(5), y.toFixed(5), depth].join(',')

it('pairs shield dots at equal depth before cutting out the original bolt', async () => {
  const { bolt, shield } = await logoFields(await readLogo())
  const center = shield.x + shield.width / (2 * density)
  for (const layout of ['official', 'larger'] as const) {
    for (const size of [dotSizeRange.min, 77, 94, dotSizeRange.max]) {
      const grid = fitDots(shield, 'shield', size, layout)
      const dots = new Set(
        grid.dots.map(dot => dotKey(dot.x, dot.y, dot.depth)),
      )
      expect(
        grid.dots.every(dot =>
          dots.has(dotKey(2 * center - dot.x, dot.y, dot.depth)),
        ),
      ).toBe(true)
      const visible = fitDots(shield, 'shield', size, layout, bolt)
      const outsideBolt = grid.dots.filter(dot => {
        const col = Math.floor((dot.x - bolt.x) * density)
        const row = Math.floor((dot.y - bolt.y) * density)
        return (
          col < 0 ||
          row < 0 ||
          col >= bolt.width ||
          row >= bolt.height ||
          !bolt.data[row * bolt.width + col]
        )
      })
      const allowed = new Set(outsideBolt.map(exactDotKey))
      expect(visible.dots.every(dot => allowed.has(exactDotKey(dot)))).toBe(
        true,
      )
      expect(visible.dots.length).toBeLessThan(outsideBolt.length)
      expect(visible.dots.length).toBeLessThan(grid.dots.length)
    }
  }
})

it('traces a single crest, distinct shoulders, and a rounded lower rim', async () => {
  const field = await makeField(await readLogo(), 'shield')
  const center = field.x + field.width / (2 * density)
  for (const layout of ['official', 'larger'] as const) {
    for (const size of [dotSizeRange.min, 77, 94, dotSizeRange.max]) {
      const { dots, radius } = fitDots(field, 'shield', size, layout)
      const top = Math.min(...dots.map(dot => dot.y))
      const bottom = Math.max(...dots.map(dot => dot.y))
      expect(dots.filter(dot => dot.y === top).map(dot => dot.x)).toEqual([
        center,
      ])
      const base = dots.filter(dot => dot.y === bottom)
      expect(base).toHaveLength(2)
      expect((base[0]!.x + base[1]!.x) / 2).toBeCloseTo(center)

      const shoulder = dots.reduce((outer, dot) =>
        dot.x > outer.x ? dot : outer,
      )
      expect(shoulder.y).toBeLessThan(top + (bottom - top) / 4)
      expect(
        dots.some(
          dot =>
            dot.y > shoulder.y + 2 * radius &&
            dot.y < (top + bottom) / 2 &&
            Math.abs(dot.x - shoulder.x) < radius,
        ),
      ).toBe(true)
      // On the bowl, the edge lies outside a straight line from the widest point to the base.
      const lower = dots.filter(
        dot => Math.abs(dot.y - (top + 0.8 * (bottom - top))) < 1.5 * radius,
      )
      expect(Math.max(...lower.map(dot => dot.x)) - center).toBeGreaterThan(
        0.5 * (shoulder.x - center),
      )
      expect(
        dots.some(
          dot =>
            Math.hypot(dot.x - center, dot.y - (top + bottom) / 2) < 3 * radius,
        ),
      ).toBe(true)
    }
  }
})

it('fits full-size dots along both shield ridges and the rounded base', async () => {
  const field = await makeField(await readLogo(), 'shield')
  const { dots, radius } = fitDots(field, 'shield', 94, 'official')
  const bottom = Math.max(...dots.map(dot => dot.y))
  // The rim is drawn first, ending with the mirrored pair at the base.
  const rim = dots.slice(0, dots.findIndex(dot => dot.y === bottom) + 2)
  const shoulder = rim.reduce((outer, dot) => (dot.x > outer.x ? dot : outer))

  expect(rim.filter(dot => dot.y <= shoulder.y).length).toBeGreaterThanOrEqual(
    15,
  )
  expect(rim.filter(dot => dot.y > 22).length).toBeGreaterThanOrEqual(18)
  expect(rim.length).toBeGreaterThanOrEqual(51)
  for (let i = 1; i < rim.length; i += 1) {
    const dot = rim[i]!
    for (let j = 0; j < i; j += 1) {
      const other = rim[j]!
      expect(
        Math.hypot(dot.x - other.x, dot.y - other.y),
      ).toBeGreaterThanOrEqual(2 * radius)
    }
  }
})

it('fills open pockets without resizing the shield rim or covering the bolt', async () => {
  const { bolt, shield } = await logoFields(await readLogo())
  const grid = fitDots(shield, 'shield', 102, 'official', bolt)
  const base = renderDots('shield', grid, 0)
  const filled = renderDots('shield', grid, 0, 36)
  expect(filled.startsWith(base)).toBe(true)
  expect(filled.length).toBeGreaterThan(base.length)
  expect(renderDots('shield', grid, 0, 100).length).toBeGreaterThan(
    filled.length,
  )

  const occupied = grid.dots.map(({ x, y }) => ({ x, y, radius: grid.radius }))
  for (const gap of grid.gaps) {
    expect(touchesBolt(gap, gap.radius, bolt)).toBe(false)
    for (const dot of occupied) {
      expect(Math.hypot(dot.x - gap.x, dot.y - gap.y)).toBeGreaterThan(
        dot.radius + gap.radius,
      )
    }
    occupied.push(gap)
  }
})

it('restores old taper sliders to the controls that produced their artwork', () => {
  const design = parseDesign(
    JSON.stringify({
      layout: 'larger',
      word: { size: 94, taper: 50 },
      bolt: { size: 77, taper: 75 },
      shield: { size: 102, taper: 36 },
    }),
  )
  expect(design.word).toEqual({ size: 94, taper: 50, gapFill: 0 })
  expect(design.bolt).toEqual({ size: 77, taper: 75, gapFill: 0 })
  expect(design.shield).toEqual({
    size: 102,
    taper: 0,
    gapFill: 36,
    edgeTaper: 0,
  })
  const defaultMotion = { agitation: 0.5, gravity: 0.5 }
  expect(design.particles).toEqual({
    shield: defaultMotion,
    word: defaultMotion,
  })
  expect(parseDesign(JSON.stringify(design))).toEqual(design)
  expect(() =>
    parseDesign(
      JSON.stringify({
        ...design,
        shield: { ...design.shield, gapFill: 101 },
      }),
    ),
  ).toThrow('Invalid shield gapFill')
})

const radii = (svg: string) =>
  [...svg.matchAll(/ r="([\d.]+)"/gu)].map(match => Number(match[1]))

const centers = (svg: string) => svg.match(/<circle cx="[^"]+" cy="[^"]+"/gu)

it('adjusts edge sizes and adds gap dots independently for every shape', async () => {
  const fields = await logoFields(await readLogo())
  for (const part of parts) {
    const grid = fitDots(fields[part], part, 94, 'official', fields.bolt)
    const plain = renderDots(part, grid, 0)
    const tapered = renderDots(part, grid, 100)
    expect(tapered).not.toBe(plain)
    expect(centers(tapered)).toEqual(centers(plain))
    const filled = renderDots(part, grid, 0, 75)
    expect(filled.startsWith(plain)).toBe(true)
    const extra = filled.slice(plain.length)
    expect(extra).toContain('<circle')
    expect(centers(renderDots(part, grid, 100, 75))).toEqual(centers(filled))
  }
})

it('keeps the upper left curve of the S free of single-dot bumps', async () => {
  const word = await makeField(await readLogo(), 'word')
  for (const size of [90, 98]) {
    const grid = fitDots(word, 'word', size)
    const left = grid.dots.filter(dot => dot.y > 12 && dot.y < 18 && dot.x < 30)
    const edge = Math.min(...left.map(dot => dot.x))
    expect(left.filter(dot => dot.x === edge).length).toBeGreaterThan(2)
    expect(
      grid.gaps.some(dot => dot.y > 13 && dot.y < 16 && dot.x < edge),
    ).toBe(false)
  }
})

it('tapers purple dots around the bolt while preserving the outer rim', async () => {
  const { bolt, shield } = await logoFields(await readLogo())
  const grid = fitDots(shield, 'shield', 102, 'official', bolt)
  const full = radii(renderDots('shield', grid, 0, 100))
  const tapered = radii(renderDots('shield', grid, 100, 100))
  const bottom = Math.max(...grid.dots.map(dot => dot.y))
  const rimEnd = grid.dots.findIndex(dot => dot.y === bottom) + 2
  expect(tapered.slice(0, rimEnd)).toEqual(full.slice(0, rimEnd))
  expect(
    tapered
      .slice(rimEnd, grid.dots.length)
      .some((r, i) => r < full[rimEnd + i]!),
  ).toBe(true)
  expect(
    tapered
      .slice(grid.dots.length)
      .some((r, i) => r < full[grid.dots.length + i]!),
  ).toBe(true)
})

it('applies the new shield edge taper to dotted, still rim, and moving rim dots', async () => {
  const fields = await logoFields(await readLogo())
  const design = dottedTestDesign()
  const grid = fitDots(
    fields.shield,
    'shield',
    design.shield.size,
    design.layout,
    fields.bolt,
  )
  const full = radii(renderDots('shield', grid, 0))
  const tapered = radii(
    renderDots('shield', grid, 0, 0, undefined, undefined, 100),
  )
  expect(tapered.some((r, i) => r < full[i]!)).toBe(true)
  const still = shieldRimDots(fields.shield, grid.radius)
  const stillTapered = shieldRimDots(fields.shield, grid.radius, 100)
  expect(stillTapered.some((dot, i) => dot.radius < still[i]!.radius)).toBe(
    true,
  )
  const before = particleTracks(fields, design, false).tracks
  design.shield.edgeTaper = 100
  expect(parseDesign(JSON.stringify(design)).shield.edgeTaper).toBe(100)
  const after = particleTracks(fields, design, false).tracks
  expect(after.every((dot, i) => dot.radius < before[i]!.radius)).toBe(true)
})

it('fills narrow pockets along both sides of the bolt at maximum gap fill', async () => {
  const { bolt, shield } = await logoFields(await readLogo())
  const middle = bolt.x + bolt.width / (2 * density)
  for (const size of [94, 102, 108]) {
    const grid = fitDots(shield, 'shield', size, 'official', bolt)
    const svg = renderDots('shield', grid, 100, 100)
    const border = grid.gaps.filter(
      dot => (dot.cutoutDepth ?? Infinity) <= grid.radius,
    )
    for (const side of [-1, 1]) {
      const pockets = border.filter(dot => (dot.x - middle) * side > 0)
      expect(pockets.length).toBeGreaterThanOrEqual(5)
      for (const dot of pockets) {
        expect(svg).toContain(
          `cx="${dot.x.toFixed(3)}" cy="${dot.y.toFixed(3)}"`,
        )
        expect(touchesBolt(dot, dot.radius, bolt)).toBe(false)
      }
    }
    // Even with both controls at maximum, border fillers stay visible.
    expect(Math.min(...radii(svg))).toBeGreaterThanOrEqual(
      0.35 * grid.radius - 0.001,
    )
  }
})

it('packs the space opened by inner taper using the visible circle radii', async () => {
  const { bolt, shield } = await logoFields(await readLogo())
  for (const size of [94, 102, 108]) {
    const grid = fitDots(shield, 'shield', size, 'official', bolt)
    const untaperedCenters = new Set(
      centers(renderDots('shield', grid, 0, 100)),
    )
    const svg = renderDots('shield', grid, 100, 100)
    const occupied: Array<{ x: number; y: number; radius: number }> = []
    let added = 0
    for (const match of svg.matchAll(
      /(<circle cx="([\d.]+)" cy="([\d.]+)") r="([\d.]+)"/gu,
    )) {
      const dot = {
        x: Number(match[2]),
        y: Number(match[3]),
        radius: Number(match[4]),
      }
      if (!untaperedCenters.has(match[1]!)) {
        added += 1
        expect(touchesBolt(dot, dot.radius, bolt)).toBe(false)
        expect(touchesBolt(dot, 4 * grid.radius, bolt)).toBe(true)
        for (const other of occupied) {
          expect(Math.hypot(dot.x - other.x, dot.y - other.y)).toBeGreaterThan(
            dot.radius + other.radius,
          )
        }
      }
      occupied.push(dot)
    }
    expect(added).toBeGreaterThanOrEqual(20)
  }
})

it('saves painted areas, erases strokes and limits gap dots to the remaining selection', async () => {
  const { bolt, shield } = await logoFields(await readLogo())
  const grid = fitDots(shield, 'shield', 102, 'larger', bolt)
  const first = grid.gaps[0]!
  const mask = readBrush().fill(0)
  brushSegment(mask, first, { x: first.x + 8, y: first.y }, 1, 25)
  expect(fillAt(mask, first.x + 4, first.y)).toBe(25)
  brushSegment(
    mask,
    { x: first.x + 4, y: first.y },
    { x: first.x + 4, y: first.y },
    1,
    0,
  )
  expect(fillAt(mask, first.x + 4, first.y)).toBe(0)
  const design = parseDesign(await readFile(designPath, 'utf8'))
  design.shield.brush = writeBrush(mask)
  const restored = parseDesign(JSON.stringify(design)).shield.brush
  expect(readBrush(restored)).toEqual(mask)
  const base = renderDots('shield', grid, 100, 0)
  const all = renderDots('shield', grid, 100, 100)
  const painted = renderDots('shield', grid, 100, 100, restored)
  expect(painted.startsWith(base)).toBe(true)
  expect(painted.length).toBeGreaterThan(base.length)
  expect(painted.length).toBeLessThan(all.length)
  for (const match of painted
    .slice(base.length)
    .matchAll(/cx="([\d.]+)" cy="([\d.]+)"/gu)) {
    expect(fillAt(mask, Number(match[1]), Number(match[2]))).toBe(25)
  }
  expect(() =>
    parseDesign(
      JSON.stringify({
        ...design,
        shield: { ...design.shield, brush: 'broken' },
      }),
    ),
  ).toThrow('Invalid gap brush')
})

it('paints the radius at each stroke without changing other gap dots', () => {
  const a = { x: 2, y: 4, radius: 1 }
  const b = { x: 8, y: 4, radius: 0.8 }
  const c = { x: 14, y: 4, radius: 0.6 }
  const grid = { dots: [], radius: 1, gaps: [a, b, c] }
  const mask = readBrush()
  const sizes = () =>
    radii(renderDots('shield', grid, 0, 100, writeBrush(mask)))
  brushSegment(mask, a, a, 1, 25)
  expect(sizes()).toEqual([0.25, 0.8, 0.6])
  brushSegment(mask, b, b, 1, 75)
  expect(sizes()).toEqual([0.25, 0.75, 0.6])
  brushSegment(mask, a, a, 1, 50)
  expect(sizes()).toEqual([0.5, 0.75, 0.6])
  brushSegment(mask, b, b, 1, 0)
  expect(sizes()).toEqual([0.5, 0.6])
  expect(radii(renderDots('shield', grid, 0, 0, writeBrush(mask)))).toEqual([
    0.5,
  ])
})

it('preserves the appearance of older brush masks when a new stroke is added', () => {
  const grid = {
    dots: [],
    radius: 1,
    gaps: [
      { x: 0.125, y: 0.125, radius: 0.9 },
      { x: 8, y: 4, radius: 0.5 },
    ],
  }
  const bits = Buffer.alloc(readBrush().length / 8)
  bits[0] = 1
  const old = bits.toString('base64')
  expect(radii(renderDots('shield', grid, 0, 50, old))).toEqual([0.9])
  const mask = readBrush(old)
  const next = grid.gaps[1]!
  brushSegment(mask, next, next, 1, 50)
  expect(radii(renderDots('shield', grid, 0, 50, writeBrush(mask)))).toEqual([
    0.9, 0.5,
  ])
})

it('uses one painted diameter across unequal gaps and skips undersized gaps', () => {
  const gaps = [1, 0.8, 0.4].map((radius, i) => ({
    x: 2 + 3 * i,
    y: 4,
    radius,
  }))
  const grid = { dots: [], radius: 1, gaps }
  const mask = readBrush().fill(0)
  const paint = (size: number) =>
    brushSegment(
      mask,
      gaps[0]!,
      gaps[2]!,
      1,
      size,
      brushGapPlan(grid, 0, size).blocked,
    )
  const sizes = () => radii(renderDots('shield', grid, 0, 0, writeBrush(mask)))
  paint(25)
  expect(sizes()).toEqual([0.25, 0.25, 0.25])
  paint(75)
  expect(sizes()).toEqual([0.75, 0.75, 0.25])
})

it('keeps saved relative-size strokes at their original diameters', () => {
  const grid = { dots: [], radius: 1, gaps: [{ x: 2, y: 4, radius: 0.8 }] }
  const old = 'v2:' + btoa(String.fromCharCode(50, 213, 192))
  expect(radii(renderDots('shield', grid, 0, 0, old))).toEqual([0.4])
  expect(
    radii(renderDots('shield', grid, 0, 0, writeBrush(readBrush(old)))),
  ).toEqual([0.4])
})

it('lets either ink fill the same free space at the edge of the bolt', async () => {
  const source = await readLogo()
  const fields = await logoFields(source)
  // This layout leaves room for either color at the test coordinate.
  const design = {
    layout: 'official',
    shield: { size: 94, taper: 0, gapFill: 60 },
    bolt: { size: 77, taper: 60, gapFill: 0 },
    word: { size: 94, taper: 60, gapFill: 0 },
  } as const
  const ink: Array<{ x: number; y: number; radius: number }> = []
  for (const part of ['shield', 'bolt'] as const) {
    const { gapFill, size, taper } = design[part]
    renderDots(
      part,
      fitDots(fields[part], part, size, design.layout, fields.bolt),
      taper,
      gapFill,
      undefined,
      ink,
    )
  }
  const point = { x: 12.08, y: 19.92, radius: 0.35 }
  const white = renderPlacedDots('bolt', [point], fields.shield, [...ink])
  expect(white).toContain('fill="#fff"')
  const purple = renderPlacedDots('shield', [point], fields.shield, ink)
  expect(purple).toContain('fill="rgb(')
  expect(renderPlacedDots('bolt', [point], fields.shield, ink)).toBe('')
  expect(
    renderPlacedDots('bolt', [{ ...point, x: 0, y: 0 }], fields.shield, ink),
  ).toBe('')
  const paint = async (part: 'bolt' | 'shield') => {
    const saved = parseDesign(
      JSON.stringify({
        ...design,
        [part]: { ...design[part], placed: [point] },
      }),
    )
    expect(saved[part].placed).toEqual([point])
    return (await renderHeaderImages(source, saved))[2]
  }
  expect((await paint('bolt')).equals(await paint('shield'))).toBe(false)
})

it('saves particle controls as fractions and rejects invalid values', async () => {
  const design = parseDesign(await readFile(designPath, 'utf8'))
  const legacy = { agitation: 0.32, gravity: 0.87 }
  expect(
    parseDesign(JSON.stringify({ ...design, particles: legacy })).particles,
  ).toEqual({
    shield: legacy,
    word: legacy,
  })
  design.particles = {
    shield: legacy,
    word: { agitation: 0.73, gravity: 0.26 },
  }
  expect(parseDesign(JSON.stringify(design))).toEqual(design)
  for (const key of ['agitation', 'gravity']) {
    for (const value of [-0.01, 1.01, '0.5', null]) {
      const particles = {
        ...design.particles,
        word: { ...design.particles.word, [key]: value },
      }
      expect(() =>
        parseDesign(JSON.stringify({ ...design, particles })),
      ).toThrow(`Invalid particle ${key}`)
    }
  }
})

it('adjusts outward travel and scatter independently without restarting dots', async () => {
  const fields = await logoFields(await readLogo())
  const { shield } = fields
  const cx = shield.x + shield.width / (2 * density)
  const cy = shield.y + shield.height / (2 * density)
  const design = parseDesign(await readFile(designPath, 'utf8'))
  const scatter = (dots: ReturnType<typeof particleTracks>['tracks']) =>
    dots.reduce(
      (sum, { dx, dy, x, y }) =>
        sum +
        Math.abs(dx * (y - cy) - dy * (x - cx)) /
          (Math.hypot(dx, dy) * Math.hypot(x - cx, y - cy)),
      0,
    )
  for (const dotted of [false, true]) {
    const paths = (agitation: number, gravity: number) => {
      const { core, tracks } = particleTracks(
        fields,
        {
          ...design,
          particles: { ...design.particles, shield: { agitation, gravity } },
        },
        dotted,
      )
      return tracks.concat(core)
    }
    const calm = paths(0, 0)
    const normalAgitation = paths(0.5, 0)
    const loose = paths(1, 0)
    const normalGravity = paths(1, 0.5)
    const tight = paths(1, 1)
    expect(scatter(loose)).toBeGreaterThan(scatter(calm))
    expect(scatter(loose)).toBeGreaterThan(3 * scatter(normalAgitation))
    expect(scatter(tight)).toBeCloseTo(scatter(loose))
    expect(tight).toHaveLength(loose.length)
    expect(
      tight.every(({ delay, dx, dy, fade, x, y }, i) => {
        const free = loose[i]!
        return (
          delay === calm[i]!.delay &&
          delay === free.delay &&
          fade === free.fade &&
          dx * (x - cx) + dy * (y - cy) > 0 &&
          Math.hypot(dx, dy) <
            0.25 * Math.hypot(normalGravity[i]!.dx, normalGravity[i]!.dy)
        )
      }),
    ).toBe(true)
  }
})

it('distributes the shield rim across different depths at full gravity', async () => {
  const fields = await logoFields(await readLogo())
  const activity = parseDesign(await readFile(designPath, 'utf8'))
  const cx = fields.shield.x + fields.shield.width / (2 * density)
  const cy = fields.shield.y + fields.shield.height / (2 * density)
  const start = (gravity: number) =>
    particleTracks(
      fields,
      {
        ...activity,
        particles: { ...activity.particles, shield: { agitation: 0, gravity } },
      },
      false,
    ).tracks.map(({ x, y }) => Math.hypot(x - cx, y - cy))
  const midpoint = start(0.5)
  const offsets = start(1).map((distance, i) => midpoint[i]! - distance)
  const pitch = shieldRimPitch(
    dotRadius('shield', activity.shield.size, activity.layout),
  )
  expect(Math.min(...offsets)).toBeLessThan(pitch * 0.1)
  expect(Math.max(...offsets)).toBeGreaterThan(pitch * 0.9)
})

it('grows dots by 10% on a straight outward path and resets them while faded', async () => {
  const fields = await logoFields(await readLogo())
  const { shield } = fields
  const cx = shield.x + shield.width / (2 * density)
  const cy = shield.y + shield.height / (2 * density)
  const design = parseDesign(await readFile(designPath, 'utf8'))
  design.shield.size = 65
  for (const dotted of [false, true]) {
    const { core, tracks } = particleTracks(fields, design, dotted)
    expect(tracks.length).toBeGreaterThan(0)
    expect(core.length).toBeGreaterThan(0)
    for (const track of tracks.concat(core)) {
      const start = sampleParticle(track, track.delay)
      const middle = sampleParticle(track, track.delay + 0.5)
      const end = sampleParticle(track, track.delay + 0.99999)
      const reset = sampleParticle(track, track.delay + 1)
      expect(start.opacity).toBe(0)
      expect(middle.opacity).toBe(1)
      expect(end.opacity).toBeLessThan(0.00001)
      expect(reset.opacity).toBeCloseTo(0)
      expect(middle.radius / start.radius).toBeCloseTo(1.05, 5)
      expect(end.radius / start.radius).toBeCloseTo(1.1, 5)
      // Each path has a positive outward component, even when tilted.
      const dx = end.x - start.x
      const dy = end.y - start.y
      expect(dx * (start.x - cx) + dy * (start.y - cy)).toBeGreaterThan(0)
      expect(middle.x).toBeCloseTo((start.x + end.x) / 2, 4)
      expect(middle.y).toBeCloseTo((start.y + end.y) / 2, 4)
    }
  }
})

it('scatters paired dots onto different paths without flicker', async () => {
  const fields = await logoFields(await readLogo())
  const { shield } = fields
  const cx = shield.x + shield.width / (2 * density)
  const cy = shield.y + shield.height / (2 * density)
  const design = dottedTestDesign()
  design.shield.size = 65
  const { tracks } = particleTracks(fields, design, false)
  expect(particleTracks(fields, design, false).tracks).toEqual(tracks)
  const angles = tracks.map(track =>
    Math.atan2(
      (track.x - cx) * track.dy - (track.y - cy) * track.dx,
      (track.x - cx) * track.dx + (track.y - cy) * track.dy,
    ),
  )
  expect(Math.min(...angles)).toBeLessThan(-0.1)
  expect(Math.max(...angles)).toBeGreaterThan(0.1)

  // A dot directly behind its partner would have zero sideways separation.
  const radius = dotRadius('shield', design.shield.size, design.layout)
  const half = tracks.length / 2
  let closest = Infinity
  for (let frame = 0; frame < 80; frame++) {
    for (let i = 0; i < half; i++) {
      const a = sampleParticle(tracks[i]!, frame / 80)
      const b = sampleParticle(tracks[i + half]!, frame / 80)
      const dx = a.x - cx
      const dy = a.y - cy
      const offset = Math.abs(dx * (b.y - cy) - dy * (b.x - cx))
      closest = Math.min(closest, offset / Math.hypot(dx, dy))
    }
  }
  expect(closest).toBeGreaterThan(radius / 2)
})

function gridCell(
  dot: { x: number; y: number },
  origin: { x: number; y: number },
  pitch: number,
) {
  const col = Math.round((dot.x - origin.x) / pitch)
  const row = Math.round((dot.y - origin.y) / pitch)
  return `${col},${row}`
}

it('varies dot sizes and cuts notches into the rim without opening the center', async () => {
  const fields = await logoFields(await readLogo())
  const design = dottedTestDesign()
  for (const layout of ['official', 'larger'] as const) {
    design.layout = layout
    for (const size of [dotSizeRange.min, 65, 90, dotSizeRange.max]) {
      design.shield.size = size
      const { core, coreInset, tracks } = particleTracks(fields, design, false)
      const radius = dotRadius('shield', size, layout)
      const pitch = shieldRimPitch(radius)
      const sizes = tracks.map(track => track.radius)
      expect(Math.min(...sizes)).toBeLessThan(0.75 * radius)
      expect(Math.max(...sizes)).toBeGreaterThan(radius)
      // Partners cross the same grid cell halfway through their paths.
      const anchors = core.slice(0, core.length / 2).map(track => ({
        ...sampleParticle(track, track.delay + 0.5),
        depth: track.depth,
      }))
      anchors.sort((a, b) => a.depth - b.depth)
      expect(anchors[0]!.radius).toBeLessThan(pitch / 2)
      // The moving band overlaps the solid SVG center.
      expect(anchors.at(-1)!.depth).toBeGreaterThan(coreInset)
      const inner = shieldGrid(fields.shield, radius, depth =>
        depth >= 2 * pitch && depth <= coreInset ? radius : 0,
      )
      const origin = inner[0]!
      const cells = new Set(anchors.map(dot => gridCell(dot, origin, pitch)))
      const gaps = inner.filter(dot => !cells.has(gridCell(dot, origin, pitch)))
      expect(cells.size).toBe(anchors.length)
      expect(anchors[0]!.depth).toBeLessThan(2 * pitch)
      expect(gaps.length).toBeGreaterThan(0)
      expect(gaps.every(dot => dot.depth < 3 * pitch)).toBe(true)

      // The exposed dots should break up both rows and columns.
      const exposed = anchors.filter(dot => dot.depth < 3 * pitch)
      for (const axis of ['x', 'y'] as const) {
        const shifted = exposed.filter(dot => {
          const position = (dot[axis] - origin[axis]) / pitch
          return Math.abs(position - Math.round(position)) > 0.14
        })
        expect(shifted.length).toBeGreaterThan(exposed.length / 2)
      }
    }
  }
})

it('keeps small rim dots from forming dense tufts and deep dips', async () => {
  const fields = await logoFields(await readLogo())
  const { shield } = fields
  const cx = shield.x + shield.width / (2 * density)
  const cy = shield.y + shield.height / (2 * density)
  const design = dottedTestDesign()
  for (const layout of ['official', 'larger'] as const) {
    design.layout = layout
    for (const size of [dotSizeRange.min, 30, 40]) {
      design.shield.size = size
      const { tracks } = particleTracks(fields, design, false)
      const pitch = shieldRimPitch(dotRadius('shield', size, layout))
      // Compare the combined area of five neighbors anywhere around the rim.
      // Each pair shares a radius, so count its position only once.
      const rim = tracks.slice(0, tracks.length / 2).map(dot => ({
        angle: Math.atan2(dot.y - cy, dot.x - cx),
        area: dot.radius ** 2,
      }))
      rim.sort((a, b) => a.angle - b.angle)
      const areas = rim.map((_, i) => {
        let area = 0
        for (let j = 0; j < 5; j++) {
          area += rim[(i + j) % rim.length]!.area
        }
        return area
      })
      expect(Math.max(...areas)).toBeLessThan(2 * Math.min(...areas))

      // Every path should bring its dot within one row of the SVG outline.
      const gaps = tracks.map(({ dx, dy, radius, x, y }) => {
        const col = Math.floor((x + dx - shield.x) * density)
        const row = Math.floor((y + dy - shield.y) * density)
        return shield.data[row * shield.width + col]! / (8 * density) - radius
      })
      expect(Math.max(...gaps)).toBeLessThan(pitch)
    }
  }
})

it('keeps the inner and outer dots moving through each handoff', async () => {
  const fields = await logoFields(await readLogo())
  const cx = fields.shield.x + fields.shield.width / (2 * density)
  const cy = fields.shield.y + fields.shield.height / (2 * density)
  const design = parseDesign(await readFile(designPath, 'utf8'))
  for (const layout of ['official', 'larger'] as const) {
    design.layout = layout
    for (const size of [dotSizeRange.min, 65, 90, dotSizeRange.max]) {
      design.shield.size = size
      const { core, tracks: rim } = particleTracks(fields, design, false)
      for (const tracks of [core, rim]) {
        // Every circle moves away from the center, even in the largest layout.
        expect(
          tracks.every(({ dx, dy, x, y }) => dx * (x - cx) + dy * (y - cy) > 0),
        ).toBe(true)
        const half = tracks.length / 2
        const brightness = tracks.reduce(
          (sum, track) => sum + sampleParticle(track, 0).opacity,
          0,
        )
        for (let frame = 0; frame <= 80; frame++) {
          const dots = tracks.map(track => sampleParticle(track, frame / 80))
          expect(dots.reduce((sum, dot) => sum + dot.opacity, 0)).toBeCloseTo(
            brightness,
            8,
          )
          // Each pair always has an active dot, including during the handoff.
          expect(
            dots.slice(0, half).every((dot, i) => {
              const other = dots[i + half]!
              return (
                Math.max(dot.opacity, other.opacity) === 1 &&
                Math.abs(dot.radius - other.radius) > 0
              )
            }),
          ).toBe(true)
        }
      }
    }
  }
})

it('keeps dotted lettering and changes only the edge of a solid shield for the dotted rim', async () => {
  const source = await readLogo()
  const design = parseDesign(await readFile(designPath, 'utf8'))
  const render = async (style: 'dotted' | 'rim' | 'solid') => {
    const restored = parseDesign(
      JSON.stringify({ ...design, shieldStyle: style }),
    )
    expect(restored.shieldStyle ?? 'dotted').toBe(style)
    return decodePngRgba((await renderHeaderImages(source, restored))[2])
  }
  const [dotted, solid, rim] = await Promise.all([
    render('dotted'),
    render('solid'),
    render('rim'),
  ])
  let cutouts = 0
  let filled = 0
  for (let y = 0; y < rim.height; y++) {
    const row = y * rim.width * 4
    // Sample the gap between the official shield and the letters.
    const word = row + artwork.loopWidth * 4
    const end = row + rim.width * 4
    expect(rim.data.subarray(word, end)).toEqual(
      dotted.data.subarray(word, end),
    )
    expect(solid.data.subarray(word, end)).toEqual(
      dotted.data.subarray(word, end),
    )
    for (let x = 0; x < artwork.loopWidth; x++) {
      const i = row + x * 4 + 3
      if (solid.data[i]! - rim.data[i]! > 40) {
        cutouts++
      }
      if (rim.data[i]! - dotted.data[i]! > 40) {
        filled++
      }
    }
  }
  expect(cutouts).toBeGreaterThan(0)
  expect(filled).toBeGreaterThan(0)
  // Both styles retain the opaque white bolt and the purple core around it.
  for (const x of [17, 32, 46]) {
    const offset = (35 * rim.width + x) * 4
    const pixel = rim.data.subarray(offset, offset + 4)
    expect(pixel).toEqual(solid.data.subarray(offset, offset + 4))
    expect(pixel[3]).toBe(255)
    if (x === 32) {
      expect(Array.from(pixel)).toEqual([255, 255, 255, 255])
    }
  }
})

it('saves and renders solid and rim letters without changing the shield', async () => {
  const source = await readLogo()
  const design = parseDesign(await readFile(designPath, 'utf8'))
  const rim = parseDesign(JSON.stringify({ ...design, wordStyle: 'rim' }))
  const solid = parseDesign(JSON.stringify({ ...design, wordStyle: 'solid' }))
  expect(rim.wordStyle).toBe('rim')
  expect(solid.wordStyle).toBe('solid')
  const [baseImages, rimImages, solidImages] = await Promise.all([
    renderHeaderImages(source, design),
    renderHeaderImages(source, rim),
    renderHeaderImages(source, solid),
  ])
  const base = decodePngRgba(baseImages[2])
  const styled = decodePngRgba(rimImages[2])
  const filled = decodePngRgba(solidImages[2])
  for (let y = 0; y < base.height; y++) {
    const row = y * base.width * 4
    expect(styled.data.subarray(row, row + artwork.loopWidth * 4)).toEqual(
      base.data.subarray(row, row + artwork.loopWidth * 4),
    )
    expect(filled.data.subarray(row, row + artwork.loopWidth * 4)).toEqual(
      base.data.subarray(row, row + artwork.loopWidth * 4),
    )
  }
  expect(styled.data).not.toEqual(base.data)
  expect(filled.data).not.toEqual(styled.data)
})

it('rasterizes outline alignment on the selected side of the contour', async () => {
  const outline =
    '<path id="ref-word" d="M10 10h20v20h-20z M15 15v10h10v-10z"/>'
  const measure = async (alignment: 'center' | 'outward' | 'inward') => {
    const mask =
      alignment === 'center' ? '' : renderLogoOutlineMask('word', alignment)
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><defs>${outline}${mask}</defs>${renderLogoOutline('word', 2, '#ff00aa', alignment)}</svg>`
    const pixels = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer()
    return [8, 9, 10, 11, 14, 15].map(x => pixels[(20 * 40 + x) * 4 + 3])
  }
  expect(await measure('center')).toEqual([0, 255, 255, 0, 255, 255])
  expect(await measure('outward')).toEqual([255, 255, 0, 0, 0, 255])
  expect(await measure('inward')).toEqual([0, 0, 255, 255, 255, 0])
})

it.each(['shield', 'word'] as const)(
  'renders the saved %s outline in the dotted header',
  async part => {
    const source = await readLogo()
    const design = dottedTestDesign()
    const enabled = `${part}Outline` as const
    const width = `${part}OutlineWidth` as const
    const color = `${part}OutlineColor` as const
    const outlined = parseDesign(JSON.stringify({ ...design, [enabled]: true }))
    const thicker = parseDesign(JSON.stringify({ ...outlined, [width]: 1 }))
    const tinted = parseDesign(
      JSON.stringify({ ...thicker, [color]: '#ffb800' }),
    )
    const [
      [full, , dotted],
      [outlinedFull, , outlinedDots],
      [, , thickerDots],
      [, , tintedDots],
    ] = await Promise.all([
      renderHeaderImages(source, design),
      renderHeaderImages(source, outlined),
      renderHeaderImages(source, thicker),
      renderHeaderImages(source, tinted),
    ])
    expect(outlined[enabled]).toBe(true)
    expect(thicker[width]).toBe(1)
    expect(outlinedFull).toEqual(full)
    expect(outlinedDots).not.toEqual(dotted)
    expect(thickerDots).not.toEqual(outlinedDots)
    expect(tintedDots).not.toEqual(thickerDots)
  },
)

it('moves letter dots away from their letter edge and fades them before restarting', async () => {
  const field = await makeField(await readLogo(), 'word')
  const dots = wordRimDots(field, 90, 60)
  const dotted: Array<{ x: number; y: number; radius: number }> = []
  renderDots('word', fitDots(field, 'word', 90), 60, 0, undefined, dotted)
  const grid = new Map(dotted.map(dot => [`${dot.x},${dot.y}`, dot.radius]))
  expect(dots.every(dot => grid.get(`${dot.x},${dot.y}`) === dot.radius)).toBe(
    true,
  )
  const tracks = wordParticleTracks(dots, { agitation: 1, gravity: 1 })
  expect(dots.length).toBeGreaterThan(0)
  const radii = dots.map(dot => dot.radius)
  expect(Math.max(...radii)).toBeGreaterThan(1.4 * Math.min(...radii))
  expect(tracks).toHaveLength(dots.length * 2)
  expect(
    dots.every(({ nx, ny }) => Math.abs(Math.hypot(nx, ny) - 1) < 1e-8),
  ).toBe(true)
  const sample = { x: 0, y: 0, radius: 0, opacity: 0 }
  for (const track of tracks) {
    expect(sampleParticle(track, track.delay, sample)).toBe(sample)
    expect(sample.opacity).toBe(0)
    const start = { ...sample }
    sampleParticle(track, track.delay + 0.5, sample)
    expect(Math.hypot(sample.x - start.x, sample.y - start.y)).toBeGreaterThan(
      0,
    )
    expect(sample.radius).toBeGreaterThan(start.radius)
    expect(sample.opacity).toBe(1)
  }
})

it('fills the letter strokes and draws the rim dots on top', async () => {
  const field = await makeField(await readLogo(), 'word')
  for (const size of [65, 90, 130]) {
    const dots = wordRimDots(field, size, 60)
    expect(dots.length).toBeGreaterThan(0)
    expect(renderWordRim(field, size, dots)).toContain(renderWordRimCore())
    expect(renderWordRim(field, size, dots)).toContain(
      'id="word-rim-dots"><circle',
    )
  }
})

it('leaves enclosed letter openings out of the exterior rim', () => {
  const field = {
    width: 5,
    height: 5,
    x: 0,
    y: 0,
    data: Uint16Array.from([
      0, 0, 0, 0, 0, 0, 8, 8, 8, 0, 0, 8, 0, 8, 0, 0, 8, 8, 8, 0, 0, 0, 0, 0, 0,
    ]),
  }
  const exterior = wordExterior(field)
  expect(exterior[12]).toBe(0)
  expect(exterior[0]).toBe(1)
  expect(exterior[24]).toBe(1)
})

it('spaces the letter rim without filling the strokes with a dot grid', async () => {
  const field = await makeField(await readLogo(), 'word')
  const size = 90
  const dots = fitWordRimParticles(field, size, 0)
  const spacing = rimMinSpacing(dotRadius('word', size, 'official'))
  expect(dots.length).toBeGreaterThan(0)
  expect(dots.length).toBeLessThan(wordRimDots(field, size, 0).length)
  for (let i = 0; i < dots.length; i++) {
    const a = dots[i]!
    for (let j = i + 1; j < dots.length; j++) {
      const b = dots[j]!
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(spacing)
    }
  }
})

it('moves rim particles through their resting position at any gravity', () => {
  const dot = { x: 10, y: 8, nx: 1, ny: 0, radius: 0.5 }
  for (const gravity of [0, 0.5, 1]) {
    const tracks = wordParticleTracks([dot], { agitation: 0, gravity })
    for (const track of tracks) {
      const sample = sampleParticle(track, track.delay + 0.5)
      expect(sample.x).toBeCloseTo(dot.x)
      expect(Math.abs(sample.y - dot.y)).toBeLessThan(dot.radius)
    }
  }
})

it('moves a resting circle just inside the edge before reducing its size', () => {
  const field = {
    data: Uint16Array.of(0, 40, 56, 80, 56, 40, 0),
    width: 7,
    height: 1,
    x: 0,
    y: 0,
  }
  const dot = { x: 2.5 / density, y: 0.5 / density, radius: 0.5 }
  const fit = fitRestingParticle(field, dot)
  expect(fit).toEqual({ ...dot, x: 3.5 / density })
  expect(fitRestingParticle(field, fit)).toBe(fit)
  expect(fitRestingParticle(field, dot, wordRimBleed)).toBe(dot)
})

it('uses the same particle growth, handoff, and gravity on both rims', async () => {
  const fields = await logoFields(await readLogo())
  const design = parseDesign(await readFile(designPath, 'utf8'))
  const { size, taper } = design.word
  const dots = fitWordRimParticles(fields.word, size, taper)
  const buildWord = prepareWordRimParticleTracks(fields.word, dots, size)
  const buildShield = prepareShieldParticleTracks(fields, design, false)
  const settings = { agitation: 0.75, gravity: 0 }
  const word = buildWord(settings)
  const shield = buildShield(settings)
  const wordTight = buildWord({ ...settings, gravity: 1 })
  const shieldTight = buildShield({ ...settings, gravity: 1 })
  for (const name of ['tracks', 'core'] as const) {
    const pairs = [
      [word[name], wordTight[name]],
      [shield[name], shieldTight[name]],
    ] as const
    for (const [loose, tight] of pairs) {
      const [first] = loose
      expect(first).toBeDefined()
      const track = first!
      const partner = loose[loose.length / 2]!
      expect(partner.delay - track.delay).toBeCloseTo(0.5)
      const start = sampleParticle(track, track.delay + 0.2)
      const end = sampleParticle(track, track.delay + 0.85)
      expect(end.radius / start.radius).toBeCloseTo(1.085 / 1.02)
      expect(end.opacity).toBeCloseTo(start.opacity)
      expect(sampleParticle(track, track.delay + 1).opacity).toBeCloseTo(0)
      expect(
        Math.hypot(tight[0]!.dx, tight[0]!.dy) / Math.hypot(track.dx, track.dy),
      ).toBeCloseTo(0.22 / 1.25)
    }
  }
})

it('shrinks a moving circle as it reaches the letter boundary', () => {
  const boundary = {
    data: Uint16Array.of(96, 48, 0),
    x: 0,
    y: 0,
    width: 3,
    height: 1,
  }
  const track = {
    x: 0.5 / density,
    y: 0.5 / density,
    dx: 4 / density,
    dy: 0,
    radius: 0.5,
    delay: 0,
    fade: 0.1,
  }
  expect(sampleParticle(track, 0.1, undefined, boundary).radius).toBeCloseTo(
    sampleParticle(track, 0.1).radius,
  )
  expect(sampleParticle(track, 0.25, undefined, boundary).radius).toBeCloseTo(
    0.5 - 2 / density,
  )
  expect(sampleParticle(track, 0.5, undefined, boundary).radius).toBe(0)
})

it('keeps each inset letter connected when the rim dots move away', async () => {
  const paths = logoOutlines(await readLogo()).word.join('')
  const width = 100 * density
  const height = 36 * density
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 100 36">
    <defs><g id="ref-word">${paths}</g><mask id="core" fill="white">${renderWordRimCore()}</mask></defs>
    <rect width="100" height="36" fill="white" mask="url(#core)"/>
  </svg>`
  const pixels = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer()
  const remaining = new Set<number>()
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i]! >= 128) {
      remaining.add((i - 3) / 4)
    }
  }
  let letters = 0
  for (const start of remaining) {
    letters += 1
    remaining.delete(start)
    const connected = [start]
    for (const pixel of connected) {
      for (const neighbor of [
        pixel - 1,
        pixel + 1,
        pixel - width,
        pixel + width,
      ]) {
        if (remaining.delete(neighbor)) {
          connected.push(neighbor)
        }
      }
    }
  }
  expect(letters).toBe(6)
  // The inset also keeps the e's crossbar visible.
  const row = Math.floor(20.5 * density) * width
  for (let x = 76 * density; x <= 84 * density; x++) {
    expect(pixels[4 * (row + x) + 3]).toBeGreaterThanOrEqual(128)
  }
})

it('hands off each fully dotted particle before its partner fades out', async () => {
  const fields = await logoFields(await readLogo())
  const field = fields.word
  const ink: Array<{ x: number; y: number; radius: number }> = []
  renderDots('word', fitDots(field, 'word', 90), 60, 0, undefined, ink)
  const design = parseDesign(await readFile(designPath, 'utf8'))
  design.word.size = 90
  design.word.taper = 60
  const word = prepareDottedWordParticleTracks(
    field,
    design.word,
    ink,
  )(design.particles.word)
  const wordRim = wordParticleTracks(
    wordRimDots(field, 90, 60),
    design.particles.word,
  )
  const shield = particleTracks(fields, design, true)
  expect(shield.tracks).toEqual(particleTracks(fields, design, false).tracks)
  expect(word.slice(0, wordRim.length)).toEqual(wordRim)
  expect(word).toHaveLength(ink.length * 2)
  expect(shield.core.length).toBeGreaterThan(0)
  const wordCore = word.slice(wordRim.length)
  expect(wordCore.length).toBeGreaterThan(0)
  for (const tracks of [wordRim, wordCore, shield.tracks, shield.core]) {
    const half = tracks.length / 2
    expect(half).toBeGreaterThan(0)
    for (let i = 0; i < half; i++) {
      const first = tracks[i]!
      const next = tracks[i + half]!
      expect(next.delay - first.delay).toBeCloseTo(0.5)
      expect(Math.hypot(first.dx, first.dy)).toBeGreaterThan(0)
      expect(sampleParticle(first, first.delay).opacity).toBeCloseTo(0)
      expect(sampleParticle(next, first.delay).opacity).toBe(1)
      expect(sampleParticle(next, first.delay).radius).toBeGreaterThan(
        next.radius,
      )
      expect(sampleParticle(next, next.delay).opacity).toBeCloseTo(0)
      expect(sampleParticle(first, next.delay).opacity).toBe(1)
    }
  }
})

it('hands the gleam across the gap and wraps each particle track on its own clock', async () => {
  const design = dottedTestDesign()
  design.gleam = { shield: 0.25, word: 0.65 }
  design.particles.shield = {
    ...design.particles.shield,
    animate: true,
    speed: 0.8,
  }
  design.particles.word = { ...design.particles.word, animate: true, speed: 1 }
  const fields = await logoFields(await readLogo())
  const { base, loopFrames, periods, sweep } = animationTiming(design, fields)
  expect(sweep.handoff).toBeCloseTo(base.handoff / 0.25)
  expect(sweep.duration - sweep.handoff).toBeCloseTo(
    (base.duration - base.handoff) / 0.65,
  )
  expect(mapGleamPhase(sweep.handoff, sweep, base)).toBeCloseTo(base.handoff)
  expect(periods).toEqual({ shield: 5000, word: 4000 })
  expect(replayIssue(animationTiming(design, fields), design.gleam)).toContain(
    '80%',
  )
  expect(canCropSheet(periods)).toBe(false)
  expect(loopFrames).toBe(600)
  const layout = {
    periods,
    width: 400,
    height: 81,
    loopFrame: 1,
    loopWidth: 400,
    tileStarts: [400, 4000, 4400, 4800, 5200, 5600],
    sheetWidth: 4000,
    loopStartMs: 1000,
    frameEnds: [1000, 2000, 3000, 4000, 5000, 6000],
  }
  expect(particleCrops(layout, 999)).toBeUndefined()
  expect(particleCrops(layout, 5000)).toMatchObject({
    shield: { left: 1600 },
    word: { left: 70 },
  })
  expect(particleCrops(layout, 6000)).toMatchObject({
    shield: { left: 0 },
    word: { left: 470 },
  })
  expect(particleCrops(layout, 21000)).toEqual(particleCrops(layout, 1000))
})

it('keeps the terminal background visible in the resting PNG and every sprite', () => {
  expect('variants' in artwork).toBe(false)
  for (const encoded of [artwork.dots, readFileSync(sheetUrl, 'base64')]) {
    const { data, width } = decodePngRgba(Buffer.from(encoded, 'base64'))
    let opaqueCorners = 0
    for (let y = 0; y < data.length / (width * 4); y += artwork.height) {
      if (data[y * width * 4 + 3] !== 0) {
        opaqueCorners++
      }
    }
    expect(opaqueCorners).toBe(0)
  }
})

const peak = (data: Uint8Array, stride: number, row: number) => {
  let best = 0
  for (let x = 1; x < stride; x++) {
    if (
      data[(row * stride + x) * 4 + 3]! > data[(row * stride + best) * 4 + 3]!
    ) {
      best = x
    }
  }
  return best
}

it('keeps the word gleam slanted in baked frames and live strips', () => {
  const width = 400
  const height = 61
  const skew = { centerY: 30, shear: 0.75 }
  const image = { width, height, data: Buffer.alloc(width * height * 4, 255) }
  const frames = gleamFrames(image, { left: 70, skew })
  const baked = frames[Math.round((gleamDuration * 120) / 2000)]!.data
  const strip = lightStrip((headerColumns - 1) / 2, 'word', width, height, {
    left: 0,
    right: width - 1,
    wordSkew: skew,
  })!
  const pixels = new Uint8Array(strip.width * height * 4)
  const mask = new Uint8Array(strip.stride * height).fill(255)
  expect(
    paintStrip(
      mask,
      strip,
      height,
      {
        peak: [255, 255, 255],
        edge: [200, 170, 255],
        shield: [255, 255, 255],
      },
      pixels,
    ),
  ).toBe(true)
  for (const { data, stride } of [
    { data: baked, stride: width },
    { data: pixels, stride: strip.width },
  ]) {
    expect(peak(data, stride, 0) - peak(data, stride, height - 1)).toBe(45)
  }
})
