import { isBuiltin } from 'node:module'
import { Writable } from 'node:stream'

import { expect, it, vi } from 'vitest'

it.skipIf(!isBuiltin('node:ffi'))(
  'waits once for a slow terminal, catches up after the gleam and detaches on exit',
  async () => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { BoxRenderable } = await import('@opentui/core')
    const { addHelpLogo } = await import(
      '../../../../../src/sea/help/header.mts'
    )
    const { getHelpLogo } = await import(
      '../../../../../src/utils/terminal/header/render.mts'
    )
    const test = await createTestRenderer({ width: 90, height: 32 })
    const { renderer } = test
    const panel = new BoxRenderable(renderer.root.ctx, { height: '100%' })
    renderer.root.add(panel)
    const graphics = getHelpLogo()
    const place = vi.spyOn(graphics, 'place')
    let blocked = false
    const stderr = new Writable({
      write(_chunk, _encoding, done) {
        done()
      },
    })
    Object.defineProperty(stderr, 'writableNeedDrain', { get: () => blocked })
    vi.stubGlobal(
      'process',
      Object.create(process, { stderr: { value: stderr } }),
    )
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    try {
      addHelpLogo(renderer, panel, 'CLI', 'socket', graphics, {
        animate: true,
        env: {},
        localClipboard: false,
      })
      await vi.advanceTimersByTimeAsync(45)
      expect(place).toHaveBeenCalled()
      blocked = true
      place.mockClear()
      await vi.advanceTimersByTimeAsync(100)
      await test.renderOnce()
      await test.renderOnce()
      expect(stderr.listenerCount('drain')).toBe(1)
      await vi.advanceTimersByTimeAsync(graphics.sweepMs)
      expect(place).not.toHaveBeenCalled()
      blocked = false
      stderr.emit('drain')
      expect(place).toHaveBeenCalledOnce()
      expect(place.mock.calls[0]![1]).toBe(-1)
      expect(place.mock.calls[0]![4]).toBe(true)
      place.mockClear()
      await vi.advanceTimersByTimeAsync(graphics.cycleMs)
      expect(place.mock.calls.length).toBeGreaterThan(0)
      expect(place.mock.calls.every(([, overlay]) => overlay === -1)).toBe(true)
      blocked = true
      await vi.advanceTimersByTimeAsync(50)
      expect(stderr.listenerCount('drain')).toBe(1)
      await test.dispose()
      expect(stderr.listenerCount('drain')).toBe(0)
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
      if (!renderer.isDestroyed) {
        await test.dispose()
      }
    }
  },
)

it.skipIf(!isBuiltin('node:ffi'))(
  'keeps drawing the still logo when the animation sheet is unavailable',
  async () => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { BoxRenderable } = await import('@opentui/core')
    const { addHelpLogo } = await import(
      '../../../../../src/sea/help/header.mts'
    )
    const { getHelpLogo } = await import(
      '../../../../../src/utils/terminal/header/render.mts'
    )
    const test = await createTestRenderer({ width: 90, height: 32 })
    const { renderer } = test
    const panel = new BoxRenderable(renderer.root.ctx, { height: '100%' })
    renderer.root.add(panel)
    const graphics = getHelpLogo()
    const preview = vi.spyOn(graphics, 'preview').mockReturnValue('')
    const place = vi.spyOn(graphics, 'place')
    vi.spyOn(graphics, 'sheet', 'get').mockImplementation(() => {
      throw new Error('missing animation sheet')
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    try {
      addHelpLogo(renderer, panel, 'CLI', 'socket', graphics, {
        animate: true,
        env: {},
        localClipboard: false,
      })
      await vi.advanceTimersByTimeAsync(45)
      await test.renderOnce()
      expect(preview).toHaveBeenCalled()
      expect(place).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
      await test.dispose()
    }
  },
)
