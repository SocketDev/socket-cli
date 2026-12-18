import { isBuiltin } from 'node:module'

import { expect, it, vi } from 'vitest'

it.skipIf(!isBuiltin('node:ffi'))(
  'saves from the link and :save, supports spaces and q, and cancels with Esc',
  async () => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { BoxRenderable, SelectRenderable } = await import('@opentui/core')
    const { mountCsvExport } = await import(
      '../../../../src/sea/csv-export.mts'
    )
    const test = await createTestRenderer({ width: 76, height: 14 })
    const { mockInput, renderer } = test
    try {
      const panel = new BoxRenderable(renderer.root.ctx, { height: '100%' })
      renderer.root.add(panel)
      const list = new SelectRenderable(renderer.root.ctx, {
        options: [{ name: 'Image', description: '' }],
        height: 2,
      })
      panel.add(list)
      const finish = vi.fn()
      const save = vi.fn(async (file: string) => file)
      mountCsvExport(renderer, panel, list, save, finish)
      list.focus()
      await test.flush()
      expect(test.captureCharFrame()).toContain('csv ↗')
      const lines = test.captureCharFrame().split('\n')
      const row = lines.findIndex(line => line.includes('csv ↗'))
      const col = lines[row]!.indexOf('csv ↗')
      await test.mockMouse.click(col, row)
      await test.flush()
      expect(test.captureCharFrame()).toContain('csv ↗')
      await test.mockMouse.click(col, row, 0, {
        modifiers:
          process.platform === 'darwin' ? { alt: true } : { ctrl: true },
      })
      await test.flush()
      expect(test.captureCharFrame()).toContain(
        process.platform === 'darwin' ? '↵ Save' : 'Enter Save',
      )
      await mockInput.typeText('out.csv', 0)
      mockInput.pressEnter()
      await test.flush()
      expect(save).toHaveBeenCalledWith('out.csv')
      await mockInput.typeText(':save ~/q one.csv', 0)
      mockInput.pressEnter()
      await test.flush()
      expect(save).toHaveBeenCalledWith('~/q one.csv')
      await mockInput.typeText(':save', 0)
      expect(list.focused).toBe(false)
      mockInput.pressEscape()
      await expect.poll(() => list.focused).toBe(true)
      expect(finish).not.toHaveBeenCalled()
      expect(save).toHaveBeenCalledTimes(2)
      mockInput.pressKey('q')
      await expect.poll(() => finish.mock.calls.length).toBe(1)
    } finally {
      await test.dispose()
    }
  },
)
