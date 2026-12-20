import { afterEach, expect, it, vi } from 'vitest'

import { createAlertBars } from '../../../../../src/utils/terminal/analytics-bars.mts'

afterEach(() => {
  vi.useRealTimers()
})

it('grows only new bars and skips frames that would repeat a width', () => {
  vi.useFakeTimers()
  const intro = createAlertBars()
  const bars = [16, 7, 5, 2].map(cells => ({ cells, draw: vi.fn() }))
  intro.show(bars.slice(0, 2), true)
  expect(bars[0]!.draw).toHaveBeenLastCalledWith('')
  vi.advanceTimersByTime(200)
  const middle = bars[0]!.draw.mock.lastCall![0].length
  expect(middle).toBeGreaterThan(0)
  expect(middle).toBeLessThan(16)
  vi.advanceTimersByTime(300)
  expect(bars[1]!.draw).toHaveBeenLastCalledWith('━'.repeat(7))
  const calls = bars[0]!.draw.mock.calls.length
  intro.show(bars, true)
  expect(bars[2]!.draw).toHaveBeenLastCalledWith('')
  vi.advanceTimersByTime(500)
  intro.show(bars.slice(0, 2), true)
  intro.show(bars, true)
  expect(bars[0]!.draw).toHaveBeenCalledTimes(calls)
  expect(bars[3]!.draw).toHaveBeenLastCalledWith('━━')
  expect(vi.getTimerCount()).toBe(0)
})

it('fades a half line into a full line for a single cell', () => {
  vi.useFakeTimers()
  const draw = vi.fn()
  createAlertBars().show([{ cells: 1, draw }], true)
  vi.advanceTimersByTime(500)
  expect(draw).toHaveBeenNthCalledWith(1, '')
  const tips = draw.mock.calls.slice(1, -1).map(([, tip]) => tip)
  expect(tips.length).toBeGreaterThan(6)
  let previous = 0
  for (const { glyph, opacity } of tips) {
    expect(opacity).toBeGreaterThan(previous)
    expect(opacity).toBeLessThan(1)
    expect(glyph).toBe(opacity <= 0.5 ? '╸' : '━')
    previous = opacity
  }
  expect(draw).toHaveBeenLastCalledWith('━')
})

it('leaves finished bars alone and cancels work on exit or resize', () => {
  vi.useFakeTimers()
  const intro = createAlertBars()
  const bar = { cells: 9, draw: vi.fn() }
  intro.show([bar], false)
  expect(bar.draw).not.toHaveBeenCalled()
  intro.dispose()
  intro.show([{ cells: 0, draw: bar.draw }], true)
  expect(vi.getTimerCount()).toBe(0)
  intro.dispose()
  intro.show([bar], true)
  intro.finish()
  expect(bar.draw).toHaveBeenLastCalledWith('━'.repeat(9))
  expect(vi.getTimerCount()).toBe(0)
  intro.dispose()
  intro.show([bar], true)
  intro.dispose()
  vi.advanceTimersByTime(500)
  expect(bar.draw).toHaveBeenLastCalledWith('')
})
