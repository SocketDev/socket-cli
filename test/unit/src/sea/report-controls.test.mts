import { isBuiltin } from 'node:module'

import { expect, it, vi } from 'vitest'

import { helpPalette } from '../../../../src/utils/terminal/help/palette.mts'

const palette = () => helpPalette.dark

it.skipIf(!isBuiltin('node:ffi'))(
  'updates report selection when the scrollbar moves and tolerates a narrow or closed viewport',
  async () => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { BoxRenderable, ScrollBarRenderable, SelectRenderable } =
      await import('@opentui/core')
    const { mountReportList } = await import('../../../../src/sea/screen.mts')
    await using test = await createTestRenderer({
      height: 12,
      width: 48,
      useMouse: true,
    })
    const { root } = test.renderer
    const panel = new BoxRenderable(root.ctx, { height: 9, width: 30 })
    const list = new SelectRenderable(root.ctx, {
      options: Array.from({ length: 32 }, (_, i) => ({
        name: '  row ' + i,
        description: '',
      })),
    })
    root.add(panel)
    mountReportList(panel, list, palette)
    list.focus()
    await test.flush()
    const wrapper = panel.getChildren()[0]!
    const bar = wrapper
      .getChildren()
      .find(child => child instanceof ScrollBarRenderable)!
    bar.scrollPosition = 5
    expect(list.getSelectedIndex()).toBeGreaterThanOrEqual(5)
    await test.mockMouse.moveTo(list.x + 2, list.y + 1)
    await test.mockMouse.moveTo(panel.x + panel.width + 1, panel.y)
    panel.width = 4
    await test.flush()
    expect(list.width).toBeLessThan(5)
    bar.destroy()
    list.emit('selectionChanged', 0)
    panel.destroyRecursively()
  },
)

it.skipIf(!isBuiltin('node:ffi'))(
  'skips a link overlay that would run off the terminal',
  async ({ onTestFinished }) => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { writeLinkFrame } = await import(
      '../../../../src/sea/help/frame.mts'
    )
    await using test = await createTestRenderer({ height: 10, width: 30 })
    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    onTestFinished(() => write.mockRestore())
    writeLinkFrame(test.renderer, 29, 1, 'Save')
    expect(write).not.toHaveBeenCalled()
    writeLinkFrame(test.renderer, 2, 1, 'Save')
    expect(write).toHaveBeenCalledWith(expect.stringContaining('Save'))
  },
)
