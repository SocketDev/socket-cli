import { expect, vi } from 'vitest'

import { copyFeedbackMs } from '../../../src/utils/terminal/header/art.mts'

import type { TestRendererSetup } from '@opentui/core/testing'

// Drive the actual mouse handler. Check both sides of the timeout without
// holding the test open for the full length of the copy message.
export async function checkCopyFeedback(
  test: TestRendererSetup,
  x: number,
  y: number,
  modifiers: { alt: boolean } | { ctrl: boolean },
  message: string,
  command: string,
) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await test.mockMouse.pressDown(x, y, 0, { modifiers })
    await test.mockMouse.release(x, y, 0, { modifiers })
    await vi.advanceTimersByTimeAsync(0)
    await test.renderOnce()
    expect(test.captureCharFrame()).toContain(message)
    await vi.advanceTimersByTimeAsync(copyFeedbackMs - 1)
    await test.renderOnce()
    expect(test.captureCharFrame()).toContain(message)
    await vi.advanceTimersByTimeAsync(1)
    await test.renderOnce()
    const restored = test.captureCharFrame()
    expect(restored).toContain(command)
    expect(restored).not.toContain(message)
  } finally {
    vi.useRealTimers()
  }
}
