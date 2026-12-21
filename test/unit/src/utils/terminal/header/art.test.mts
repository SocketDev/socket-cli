import { expect, it } from 'vitest'

import {
  compactPng,
  frameSchedule,
  gleamDuration,
  gleamPosition,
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
