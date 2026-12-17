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

it.skipIf(!isBuiltin('node:ffi')).each([false, true])(
  'keeps command updates local and resets open and focused rows with graphics %s',
  async graphic => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { BoxRenderable, ScrollBoxRenderable } = await import('@opentui/core')
    const { commandList } = await import(
      '../../../../../src/sea/help/commands.mts'
    )
    const { helpPalette } = await import(
      '../../../../../src/utils/terminal/help/palette.mts'
    )
    const test = await createTestRenderer({ width: 100, height: 38 })
    const { renderer } = test
    try {
      const scroll = new ScrollBoxRenderable(renderer.root.ctx, {
        height: '100%',
      })
      renderer.root.add(scroll)
      const heading = new BoxRenderable(renderer.root.ctx, { height: 1 })
      scroll.add(heading)
      const palette = vi.fn(() => helpPalette.dark)
      const list = commandList(
        renderer,
        scroll,
        { scan: 'Scan', deps: 'Deps', ci: 'CI' },
        heading,
        palette,
        graphic,
      )
      scroll.add(list.body)
      await test.renderOnce()
      const initial = test.captureSpans()
      list.setHover(0)
      palette.mockClear()
      list.setHover(1)
      list.setHover(1)
      expect(palette).toHaveBeenCalledTimes(2)
      list.activate(1)
      await test.renderOnce()
      expect(test.captureCharFrame()).toContain('▼ socket deps')
      list.handle('up')
      list.handle('enter')
      await test.renderOnce()
      expect(test.captureCharFrame()).toContain('▼ socket scan')
      list.reset()
      await test.renderOnce()
      expect(test.captureSpans()).toEqual(initial)
    } finally {
      await test.dispose()
    }
  },
)
