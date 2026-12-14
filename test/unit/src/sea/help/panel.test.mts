import { isBuiltin } from 'node:module'

import { expect, it, vi } from 'vitest'

it.skipIf(!isBuiltin('node:ffi')).each(['report', 'change'])(
  'stops appearance polling after a terminal theme %s',
  async source => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { BoxRenderable } = await import('@opentui/core')
    const { mountHelp } = await import('../../../../../src/sea/help/panel.mts')
    const test = await createTestRenderer({ width: 90, height: 32 })
    const { renderer } = test
    const read = vi.fn().mockResolvedValue('dark')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const panel = new BoxRenderable(renderer.root.ctx, { height: '100%' })
      renderer.root.add(panel)
      mountHelp(
        renderer,
        panel,
        [{ title: 'Scan', lines: ['scan'] }],
        () => {},
        'dark',
        undefined,
        false,
        read,
      )
      renderer.emit('theme_mode', 'dark')
      await vi.advanceTimersByTimeAsync(1000)
      expect(read).toHaveBeenCalledTimes(1)
      if (source === 'report') {
        test.mockInput.pressKey('\x1b[?997;2n')
      } else {
        renderer.emit('theme_mode', 'light')
      }
      await vi.advanceTimersByTimeAsync(3000)
      expect(read).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
      await test.dispose()
    }
  },
)
