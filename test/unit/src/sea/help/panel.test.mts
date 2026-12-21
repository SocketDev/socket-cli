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
      list.activate(1)
      list.reset()
      await test.renderOnce()
      expect(test.captureSpans()).toEqual(initial)
    } finally {
      await test.dispose()
    }
  },
)

it.skipIf(!isBuiltin('node:ffi'))(
  'keeps the selected command visible when its options exceed the terminal height',
  async () => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { BoxRenderable, ScrollBoxRenderable } = await import('@opentui/core')
    const { commandList } = await import(
      '../../../../../src/sea/help/commands.mts'
    )
    const { helpPalette } = await import(
      '../../../../../src/utils/terminal/help/palette.mts'
    )
    const test = await createTestRenderer({ width: 70, height: 8 })
    const { renderer } = test
    try {
      const scroll = new ScrollBoxRenderable(renderer.root.ctx, {
        height: '100%',
      })
      renderer.root.add(scroll)
      const heading = new BoxRenderable(renderer.root.ctx, { height: 1 })
      scroll.add(heading)
      const list = commandList(
        renderer,
        scroll,
        { scan: 'Run a scan', ci: 'Check dependencies in CI' },
        heading,
        () => helpPalette.dark,
        false,
      )
      scroll.add(list.body)
      await test.renderOnce()
      expect(list.handle('right')).toBe(true)
      expect(list.handle('down')).toBe(true)
      expect(list.handle('right')).toBe(true)
      await test.renderOnce()
      await test.renderOnce()

      expect(test.captureCharFrame()).toContain('▼ socket ci')
      expect(list.handle('a')).toBe(false)
      expect(list.handle('left')).toBe(true)
      await test.renderOnce()
      expect(test.captureCharFrame()).toContain('▶ socket ci')
    } finally {
      await test.dispose()
    }
  },
)

it.skipIf(!isBuiltin('node:ffi'))(
  'opens sections through the terminal keyboard and pointer, then closes on Escape',
  async () => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { BoxRenderable } = await import('@opentui/core')
    const { mountHelp } = await import('../../../../../src/sea/help/panel.mts')
    const test = await createTestRenderer({
      width: 90,
      height: 32,
      useMouse: true,
    })
    const { renderer } = test
    const finish = vi.fn()
    try {
      const panel = new BoxRenderable(renderer.root.ctx, { height: '100%' })
      renderer.root.add(panel)
      mountHelp(
        renderer,
        panel,
        [
          { title: 'Scans', lines: ['Scan commands'] },
          { title: 'Reports', lines: ['Report output details'] },
          { title: 'Configuration', lines: ['Configuration details'] },
        ],
        finish,
        'dark',
      )

      await test.renderOnce()
      expect(test.captureCharFrame()).toContain('Scan commands')
      test.mockInput.pressKey('\x1b[B')
      await test.renderOnce()
      expect(test.captureCharFrame()).toContain('Report output details')
      expect(test.captureCharFrame()).not.toContain('Scan commands')
      test.mockInput.pressKey('\x1b[6~')
      await test.renderOnce()

      const rows = test.captureCharFrame().split('\n')
      const y = rows.findIndex(line => line.includes('▶ Configuration'))
      expect(y).toBeGreaterThanOrEqual(0)
      const x = rows[y]!.indexOf('Configuration')
      await test.mockMouse.moveTo(x, y)
      await test.mockMouse.click(x, y, 2)
      await test.renderOnce()
      expect(test.captureCharFrame()).toContain('Report output details')
      test.mockInput.pressArrow('up')
      await test.renderOnce()
      expect(test.captureCharFrame()).toContain('Scan commands')
      const updated = test.captureCharFrame().split('\n')
      const newRow = updated.findIndex(line => line.includes('▶ Configuration'))
      expect(newRow).toBeGreaterThanOrEqual(0)
      await test.mockMouse.click(
        updated[newRow]!.indexOf('Configuration'),
        newRow,
      )
      await test.renderOnce()
      expect(test.captureCharFrame()).toContain('Configuration details')
      expect(test.captureCharFrame()).not.toContain('Report output details')

      test.mockInput.pressEscape()
      await vi.waitFor(() => expect(finish).toHaveBeenCalledOnce())
    } finally {
      await test.dispose()
    }
  },
)

it.skipIf(!isBuiltin('node:ffi'))(
  'repaints graphics after focus and resize, opens a command with the pointer, and clears on close',
  async () => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { BoxRenderable } = await import('@opentui/core')
    const { mountHelp } = await import('../../../../../src/sea/help/panel.mts')
    const { getHelpLogo } = await import(
      '../../../../../src/utils/terminal/header/render.mts'
    )
    const test = await createTestRenderer({
      width: 88,
      height: 24,
      useMouse: true,
    })
    const { renderer } = test
    const graphics = getHelpLogo()
    const selection = vi
      .spyOn(graphics, 'selection')
      .mockReturnValue('selection')
    const emphasis = vi.spyOn(graphics, 'commandOpen').mockReturnValue('')
    const clear = vi.spyOn(graphics, 'clear').mockReturnValue('')
    const output = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true)
    try {
      const panel = new BoxRenderable(renderer.root.ctx, { height: '100%' })
      renderer.root.add(panel)
      mountHelp(
        renderer,
        panel,
        [
          {
            title: 'Inspect',
            lines: [],
            commands: { scan: 'Run a scan', deps: 'Inspect dependencies' },
          },
          { title: 'Settings', lines: ['Configure the CLI'] },
        ],
        () => {},
        'dark',
        graphics,
      )
      await test.renderOnce()
      expect(selection).toHaveBeenCalledWith(
        expect.any(Number),
        expect.any(Number),
        expect.any(Number),
        expect.any(String),
        expect.any(String),
        true,
        expect.objectContaining({ rows: expect.any(Number) }),
      )
      expect(output).toHaveBeenCalledWith('selection')
      const before = test.captureCharFrame().split('\n')
      const settingsRow = before.findIndex(line => line.includes('▶ Settings'))
      expect(settingsRow).toBeGreaterThan(0)
      const headingColumn = before[settingsRow]!.indexOf('Settings') + 1
      await test.mockMouse.moveTo(headingColumn, settingsRow)
      await test.mockMouse.moveTo(headingColumn, settingsRow - 1)
      await test.mockMouse.moveTo(0, before.length - 1)
      await test.mockMouse.click(0, before.length - 3)
      renderer.emit('theme_mode', 'dark')
      await test.renderOnce()
      expect(test.captureCharFrame()).toContain('▼ Inspect')
      expect(test.captureCharFrame()).not.toContain('Configure the CLI')

      const rows = test.captureCharFrame().split('\n')
      const row = rows.findIndex(line => line.includes('socket deps'))
      expect(row).toBeGreaterThanOrEqual(0)
      const column = rows[row]!.indexOf('socket deps')
      await test.mockMouse.click(column, row)
      await test.renderOnce()
      expect(test.captureCharFrame()).toContain('▼ socket deps')
      expect(emphasis.mock.lastCall?.[2]).toBeGreaterThan(0)

      selection.mockClear()
      renderer.emit('focus')
      await test.renderOnce()
      expect(selection.mock.lastCall?.[5]).toBe(true)
      const originalWidth = selection.mock.lastCall?.[2] ?? 0
      test.resize(64, 20)
      await test.renderOnce()
      expect(selection.mock.lastCall?.[2]).toBeLessThan(originalWidth)
      selection.mockClear()
      panel.visible = false
      await test.renderOnce()
      expect(selection).not.toHaveBeenCalled()
      await test.dispose()
      expect(clear).toHaveBeenCalledOnce()
    } finally {
      output.mockRestore()
      if (!renderer.isDestroyed) {
        await test.dispose()
      }
    }
  },
)

it.skipIf(!isBuiltin('node:ffi'))(
  'hides the selected section border when the heading scrolls out of view',
  async () => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { BoxRenderable, ScrollBoxRenderable } = await import('@opentui/core')
    const { mountHelp } = await import('../../../../../src/sea/help/panel.mts')
    const { getHelpLogo } = await import(
      '../../../../../src/utils/terminal/header/render.mts'
    )
    const test = await createTestRenderer({ width: 80, height: 12 })
    const { renderer } = test
    const graphics = getHelpLogo()
    const selection = vi.spyOn(graphics, 'selection').mockReturnValue('')
    try {
      const panel = new BoxRenderable(renderer.root.ctx, { height: '100%' })
      renderer.root.add(panel)
      mountHelp(
        renderer,
        panel,
        [
          {
            title: 'Details',
            lines: Array.from({ length: 40 }, () => 'Detail'),
          },
        ],
        () => {},
        'dark',
        graphics,
      )
      await test.renderOnce()
      expect(selection.mock.lastCall?.[2]).toBeGreaterThan(0)
      const scroll = panel
        .getChildren()
        .find(child => child instanceof ScrollBoxRenderable)
      expect(scroll).toBeDefined()
      scroll!.scrollTop = 12
      await test.renderOnce()
      expect(selection.mock.lastCall?.slice(0, 3)).toEqual([0, 0, 0])
      expect(test.captureCharFrame()).not.toContain('▼ Details')
    } finally {
      await test.dispose()
      selection.mockRestore()
    }
  },
)
