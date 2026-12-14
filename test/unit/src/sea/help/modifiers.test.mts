import { expect, it, vi } from 'vitest'

import { watchModifier } from '../../../../../src/sea/help/modifiers.mts'

it('tracks Command without mouse movement only until native key events arrive', () => {
  vi.useFakeTimers()
  try {
    let held = false
    const update = vi.fn()
    const readHeld = () => held
    const watch = watchModifier(update, () => readHeld)
    watch.start()
    watch.start()
    expect(vi.getTimerCount()).toBe(1)
    held = true
    vi.advanceTimersByTime(64)
    expect(update).toHaveBeenCalledExactlyOnceWith(true)
    held = false
    vi.advanceTimersByTime(32)
    expect(update).toHaveBeenLastCalledWith(false)
    watch.stop()
    expect(vi.getTimerCount()).toBe(0)
    watch.start()
    watch.reported()
    watch.start()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it('leaves mouse reports in control if system flags are unavailable', () => {
  const update = vi.fn()
  const watch = watchModifier(update, () => {
    throw new Error('Unavailable')
  })
  watch.start()
  expect(update).not.toHaveBeenCalled()
})
