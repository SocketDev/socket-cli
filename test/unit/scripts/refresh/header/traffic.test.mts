import { statSync } from 'node:fs'

import { expect, it } from 'vitest'

import { measureTraffic } from '../../../../../scripts/refresh/header/traffic.mts'
import { sheetForRate } from '../../../../../src/utils/terminal/header/render.mts'
import sprites from '../../../../../src/utils/terminal/header/sprites.generated.json' with {
  type: 'json',
}

// Round up from the ten-second samples in docs/perf. Keep the first
// upload separate so a cheaper loop cannot hide a larger startup cost.
const limits = new Map([
  [15, { sheet: 1_750_000, direct: 140_000, local: 110_000, blocks: 39_000 }],
  [30, { sheet: 1_750_000, direct: 280_000, local: 220_000, blocks: 69_000 }],
  [60, { sheet: 1_550_000, direct: 550_000, local: 435_000, blocks: 122_000 }],
  [
    120,
    { sheet: 3_000_000, direct: 1_110_000, local: 870_000, blocks: 220_000 },
  ],
])

function budget(item: string, bytes: number, limit: number) {
  expect(bytes, `${item} is empty`).toBeGreaterThan(0)
  expect(
    bytes,
    `${item} grew. See docs/perf for how to check it.`,
  ).toBeLessThanOrEqual(limit)
}

it('keeps the logo, bars and ten seconds of motion within budget', () => {
  const report = measureTraffic()
  expect(report.seconds).toBe(10)
  expect(report.columns).toBe(92)
  budget('Resting logo', report.still, 14_500)
  budget('Moving the logo', report.move, 60)
  budget('Opening highlights', report.cacheBytes, 615_000)
  const { height, width } = sprites.opening[120]
  budget('Decoded 120 FPS opening highlights', width * height * 4, 2_350_000)
  const header = new URL(
    '../../../../../src/utils/terminal/header/',
    import.meta.url,
  )
  budget(
    'Frame data',
    statSync(new URL('sprites.generated.json', header)).size,
    330_000,
  )
  budget(
    'Unicode block data',
    statSync(new URL('unicode-block.generated.json', header)).size,
    12_000,
  )
  for (const [theme, bar] of Object.entries(report.bars)) {
    budget(`${theme} selection`, bar.selection, 800)
    budget(`${theme} hover`, bar.over, 625)
    budget(`${theme} wrapped row`, bar.wrapped, 960)
    budget(`${theme} move`, bar.move, 65)
    budget(`${theme} return to a short row`, bar.reuse, 95)
  }
  for (const { blocks, direct, fps, graphics, local, sheet } of report.rates) {
    const limit = limits.get(fps)!
    const label = `${fps} FPS`
    expect(graphics.writes).toBe(fps * report.seconds)
    expect(local.writes).toBe(graphics.writes)
    budget(`${label} sheet`, sheet, limit.sheet)
    // Base64 adds a third. Leave room for chunk headers too.
    budget(`${label} sheet upload`, direct, limit.sheet * 1.35)
    budget(`${label} first five seconds peak`, graphics.openingPeak, 240)
    budget(`${label} largest frame`, graphics.peak, 6300)
    budget(
      `${label} direct preload and motion`,
      graphics.opening + graphics.total,
      limit.direct,
    )
    budget(`${label} direct motion`, graphics.total, graphics.writes * 530)
    budget(
      `${label} first five seconds`,
      graphics.firstFive,
      graphics.writes * 60,
    )
    budget(
      `${label} shared motion including pixels`,
      local.opening + local.openingShared + local.total + local.sharedBytes,
      limit.local,
    )
    budget(`${label} shared stream`, local.total, local.writes * 125)
    budget(`${label} Unicode block motion`, blocks.total, limit.blocks)
  }
})

it('accounts for uploads, placements and controls without sending terminal output', () => {
  const report = measureTraffic()
  expect(measureTraffic()).toEqual(report)
  expect(report.move).toBeLessThan(report.still)
  expect(report.rates.map(rate => rate.fps)).toEqual([120, 60, 30, 15])
  for (const {
    blocks,
    chunks,
    direct,
    fps,
    graphics,
    local,
    shared,
    sheet,
  } of report.rates) {
    const png = sheetForRate(fps)
    expect(sheet).toBe(png.length)
    expect(chunks).toBe(Math.ceil(png.toString('base64').length / 4096))
    expect(shared).toBeLessThan(100)
    expect(direct).toBeGreaterThan(png.toString('base64').length)
    expect(graphics.placements + graphics.controls + graphics.pixels).toBe(
      graphics.total,
    )
    expect(graphics.opening).toBeGreaterThan(local.openingShared)
    expect(graphics.openingShared).toBe(0)
    expect(local.openingShared).toBeGreaterThan(0)
    expect(local.opening).toBeLessThan(100)
    expect(local.openingPeak).toBe(graphics.openingPeak)
    expect(local.uploads).toBe(graphics.uploads)
    expect(local.messages).toBe(local.uploads)
    expect(graphics.messages).toBeGreaterThanOrEqual(graphics.uploads)
    expect(local.placementCount).toBe(graphics.placementCount)
    expect(graphics.placementCount).toBeGreaterThanOrEqual(graphics.writes)
    expect(local.placements).toBe(graphics.placements)
    expect(local.total).toBeLessThan(graphics.total)
    expect(local.sharedBytes).toBeGreaterThan(0)
    expect(local.sharedBytes + local.total).toBeLessThan(graphics.total)
    expect(graphics.uploads).toBeGreaterThan(0)
    expect(graphics.uploads).toBeLessThan(graphics.writes)
    expect(blocks.checks).toBeGreaterThan(blocks.writes)
    expect(blocks.total).toBeGreaterThan(0)
  }
  for (const bar of Object.values(report.bars)) {
    expect(bar.move).toBeLessThan(bar.selection)
    expect(bar.reuse).toBeLessThan(bar.wrapped)
  }
})
