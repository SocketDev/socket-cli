import { isBuiltin } from 'node:module'

import { expect, it, vi } from 'vitest'

import { imageTable } from '../../../../src/commands/optimize/images/report.mts'
import { helpPalette } from '../../../../src/utils/terminal/help/palette.mts'

const palette = () => helpPalette.dark
const table = imageTable(
  [
    {
      file: 'test.png',
      before: 10,
      after: 8,
      status: 'preview',
      message: 'Verified pixels',
    },
  ],
  false,
  '.',
  'interactive',
)

it.skipIf(!isBuiltin('node:ffi'))(
  'handles an image resize before a thumbnail is available',
  async () => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { mountImagePreview } = await import(
      '../../../../src/sea/image-preview.mts'
    )
    await using test = await createTestRenderer({ height: 13, width: 40 })
    const source = vi.fn().mockResolvedValue(undefined)
    const preview = mountImagePreview(
      test.renderer,
      test.renderer.root,
      source,
      palette,
      vi.fn(),
    )
    preview.zoom(-1)
    preview.select('test.png')
    await test.waitForFrame(frame => frame.includes('Preview unavailable'))
    test.resize(32, 12)
    await test.waitForFrame(frame => frame.includes('Preview unavailable'))
    expect(source).toHaveBeenCalledOnce()
  },
)

it.skipIf(!isBuiltin('node:ffi'))(
  'ignores sort clicks outside a column or while the list is unfocused',
  async () => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { BoxRenderable, SelectRenderable, TextRenderable } = await import(
      '@opentui/core'
    )
    const { mountImageReason } = await import(
      '../../../../src/sea/image-preview.mts'
    )
    await using test = await createTestRenderer({
      height: 16,
      width: 80,
      useMouse: true,
    })
    const { root } = test.renderer
    const pane = new BoxRenderable(root.ctx, { height: 10, width: 80 })
    root.add(pane)
    const headings = new TextRenderable(root.ctx, { height: 1, width: 80 })
    const list = new SelectRenderable(root.ctx, {
      options: [{ name: 'test.png', description: '' }],
      height: 3,
    })
    pane.add(headings)
    pane.add(list)
    const sort = vi.fn()
    const reason = mountImageReason(
      test.renderer,
      pane,
      headings,
      list,
      () => table,
      () => false,
      sort,
    )
    reason.refresh()
    await test.renderOnce()
    await test.mockMouse.click(headings.x + 3, headings.y)
    expect(sort).not.toHaveBeenCalled()
    list.focus()
    await test.mockMouse.click(headings.x + 1, headings.y)
    expect(sort).not.toHaveBeenCalled()
    await test.mockMouse.click(headings.x + 3, headings.y)
    expect(sort).toHaveBeenCalledOnce()
  },
)

it.skipIf(!isBuiltin('node:ffi'))(
  'stops updating image action labels when the report closes during a save',
  async () => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { SelectRenderable } = await import('@opentui/core')
    const { mountImageActions } = await import(
      '../../../../src/sea/image-preview.mts'
    )
    await using test = await createTestRenderer({
      height: 16,
      width: 80,
      useMouse: true,
    })
    const { root } = test.renderer
    const list = new SelectRenderable(root.ctx, {
      options: [{ name: 'test.png', description: '' }],
    })
    root.add(list)
    let release!: () => void
    const saving = new Promise<void>(resolve => {
      release = resolve
    })
    const setAction = vi.fn()
    const actions = mountImageActions(
      test.renderer,
      root,
      list,
      () => table,
      async () => await saving,
      setAction,
    )
    actions.select(0)
    const result = actions.activate()
    test.renderer.destroy()
    setAction.mockClear()
    release()
    await result
    expect(setAction).not.toHaveBeenCalled()
  },
)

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
