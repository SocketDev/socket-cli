import { expect, it } from 'vitest'

import {
  compactPng,
  createHeaderPlayback,
  frameSchedule,
  gleamDuration,
  gleamPosition,
  headerCrops,
  headerTiming,
  particleCrops,
  sheetPatch,
  timedSpriteFrame,
} from '../../../../../../src/utils/terminal/header/art.mts'

it('keeps a one-track timeline usable when reducing the display rate', () => {
  const schedule = frameSchedule({ frameEnds: [10, 20, 30], loopFrame: 0 }, 60)
  expect(schedule.frameEnds.at(-1)).toBe(30)
  expect(schedule.loopFrame).toBe(0)
  expect(schedule.source(0)).toBe(0)
  expect(timedSpriteFrame(schedule.frameEnds, -1)).toBe(-1)
  expect(timedSpriteFrame(schedule.frameEnds, 30)).toBe(-1)
})

it('skips duplicate samples but repaints after a stall, resize or rate change', () => {
  const advance = createHeaderPlayback()
  const schedule = { frameEnds: [10, 20, 30, 40], loopFrame: 2 }
  expect(advance(schedule, 0)).toEqual({
    base: 2,
    overlay: 0,
    delay: 10,
    changed: true,
    redraw: true,
  })
  expect(advance(schedule, 4)).toMatchObject({ changed: false, delay: 6 })
  expect(advance(schedule, 10)).toMatchObject({ changed: true, redraw: false })
  // Miss the sweep end and land on the same particle tile.
  expect(advance(schedule, 51)).toEqual({
    base: 3,
    overlay: -1,
    delay: 9,
    changed: true,
    redraw: true,
  })
  expect(advance(schedule, 52).changed).toBe(false)
  expect(advance(schedule, 52, 52, true).redraw).toBe(true)
  const next = { ...schedule, frameEnds: [10, 20, 30, 50] }
  expect(advance(next, 52)).toMatchObject({
    base: 3,
    changed: true,
    redraw: true,
  })
})

it('lets the designer repeat the sweep while a command plays it once', () => {
  const layout = {
    frameEnds: [10, 20, 30, 40],
    loopFrame: 2,
    periods: { shield: 20, word: 20 },
  }
  const { cycleMs, duration } = headerTiming(layout)
  expect(duration).toBe(20)
  const command = createHeaderPlayback()
  const designer = createHeaderPlayback()
  expect(command(layout, cycleMs).overlay).toBe(-1)
  expect(designer(layout, cycleMs, 0).overlay).toBe(0)
  expect(command(layout, cycleMs).changed).toBe(false)
  expect(headerTiming({ ...layout, loopFrame: 0 }).duration).toBe(0)
})

it('loops the word and shield tracks independently', () => {
  const layout = {
    frameEnds: [10, 20, 30, 40],
    height: 4,
    loopFrame: 0,
    loopStartMs: 0,
    loopWidth: 40,
    periods: { shield: 20, word: 40 },
    sheetWidth: 80,
    tileStarts: [0, 40, 80, 120],
    width: 40,
  }
  const split = { ...layout, firstGleam: 1 }
  expect(headerCrops(split, 3, 1, 35)).toMatchObject({
    shieldFrame: 1,
    wordFrame: 3,
    gleam: { left: 40, top: 0 },
  })
  const synced = { ...split, periods: { shield: 40, word: 40 } }
  expect(headerCrops(synced, 3, 0, 35)).toEqual({
    shieldFrame: 3,
    wordFrame: 3,
    gleam: undefined,
    word: undefined,
    shield: { left: 40, top: 4, width: 40, height: 4, offset: 0 },
  })
  const crops = particleCrops(layout, 35)
  expect(crops?.shield).toMatchObject({ index: 1, left: 40, top: 0 })
  expect(crops?.word).toMatchObject({ index: 3, top: 4 })
  expect((crops?.shield.width ?? 0) + (crops?.word.width ?? 0)).toBe(40)
  expect(
    particleCrops({ ...layout, periods: { shield: 40, word: 40 } }, 35),
  ).toBeUndefined()
})

it('uses a rate-specific patch to keep the retained portion of a compact sprite', () => {
  const patch = { end: 5, prefix: 'NEW', rates: [60], suffix: 'end' }
  expect(sheetPatch([patch], 120)).toBeUndefined()
  expect(sheetPatch([patch], 60)).toBe(patch)
  expect(compactPng('OLD12trailing', patch)).toBe('NEW12end')
  expect(gleamPosition(-1)).toBe(-Infinity)
  expect(gleamPosition(gleamDuration)).toBe(-Infinity)
})
