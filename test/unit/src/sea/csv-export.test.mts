import { isBuiltin } from 'node:module'

import { expect, it, vi } from 'vitest'

import {
  leftClick,
  testFrames,
} from '../../../../scripts/test/termless/renderer.mts'
import { reportLegend } from '../../../../src/utils/terminal/help/shortcuts.mts'

function analyticsGroups() {
  return reportLegend('analytics')
}

it.skipIf(!isBuiltin('node:ffi'))(
  'shows the save shortcut on hover and opens with a click or the shortcut',
  async () => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { BoxRenderable, SelectRenderable, TextAttributes } = await import(
      '@opentui/core'
    )
    const { mountReportFooter } = await import(
      '../../../../src/sea/csv-export.mts'
    )
    const picker = vi
      .spyOn(
        await import('../../../../src/sea/save-picker.mts'),
        'pickDestination',
      )
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce('/tmp/sales q.csv')
      .mockResolvedValue(undefined)
    const test = await createTestRenderer({
      ...testFrames,
      width: 76,
      height: 14,
      kittyKeyboard: true,
    })
    const { mockInput, renderer } = test
    const frame = await import('../../../../src/sea/help/frame.mts')
    const overlay = vi
      .spyOn(frame, 'writeLinkFrame')
      .mockImplementation(() => {})
    try {
      const panel = new BoxRenderable(renderer.root.ctx, { height: '100%' })
      renderer.root.add(panel)
      const list = new SelectRenderable(renderer.root.ctx, {
        options: [{ name: 'Alert', description: '' }],
        height: 2,
      })
      panel.add(list)
      const finish = vi.fn()
      const save = vi.fn(async (file: string) => file)
      const mac = process.platform === 'darwin'
      mountReportFooter(
        renderer,
        panel,
        { save, finish },
        {
          focus: () => list.focus(),
          groups: analyticsGroups,
        },
      )
      list.focus()
      await test.flush()
      expect(test.captureCharFrame()).toContain('csv 💾')
      const lines = test.captureCharFrame().split('\n')
      const row = lines.findIndex(line => line.includes('csv 💾'))
      const col = lines[row]!.indexOf('csv 💾')
      const modifier = mac ? { super: true } : { ctrl: true }
      const hint = mac
        ? 'Click to save CSV (⌘+s)'
        : 'Click to save CSV (Ctrl+s)'
      expect(test.captureCharFrame()).not.toContain(hint)
      await test.mockMouse.moveTo(col, row)
      await test.flush()
      expect(test.captureCharFrame()).toContain(hint)
      expect(overlay).toHaveBeenCalledWith(renderer, col, row, 'csv')
      overlay.mockClear()
      const underline = () =>
        test
          .captureSpans()
          .lines[row]!.spans.find(span => span.text.includes('csv'))!
          .attributes & TextAttributes.UNDERLINE
      const icon = test
        .captureSpans()
        .lines[row]!.spans.find(span => span.text.includes('💾'))!
      expect(icon.attributes & TextAttributes.UNDERLINE).toBe(0)
      expect(underline()).toBe(TextAttributes.UNDERLINE)
      expect(test.captureCharFrame().split('\n')[row]).toBe(lines[row])
      await test.mockMouse.moveTo(1, 0)
      await test.flush()
      expect(test.captureCharFrame()).not.toContain(hint)
      expect(underline()).toBe(TextAttributes.UNDERLINE)
      expect(overlay).not.toHaveBeenCalled()
      await test.mockMouse.click(col, row, ...leftClick)
      await test.flush()
      expect(picker).toHaveBeenCalledWith(renderer, 'report.csv')
      expect(list.focused).toBe(true)
      expect(save).not.toHaveBeenCalled()
      mockInput.pressKey('s')
      expect(picker).toHaveBeenCalledTimes(1)
      mockInput.pressKey('s', modifier)
      await test.flush()
      expect(save).toHaveBeenCalledWith('/tmp/sales q.csv')
      expect(test.captureCharFrame()).toContain('Saved /tmp/sales q.csv')
      expect(list.focused).toBe(true)
      mockInput.pressKey('s', modifier)
      await test.flush()
      expect(picker).toHaveBeenCalledTimes(3)
      expect(finish).not.toHaveBeenCalled()
      expect(save).toHaveBeenCalledTimes(1)
      mockInput.pressKey('q')
      expect(finish).toHaveBeenCalledOnce()
    } finally {
      picker.mockRestore()
      overlay.mockRestore()
      await test.dispose()
    }
  },
)

it.skipIf(!isBuiltin('node:ffi'))(
  'keeps a report open while saving and displays a failed save',
  async ({ onTestFinished }) => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { BoxRenderable, TextRenderable } = await import('@opentui/core')
    const { mountReportFooter } = await import(
      '../../../../src/sea/csv-export.mts'
    )
    const test = await createTestRenderer({
      ...testFrames,
      width: 76,
      height: 14,
      kittyKeyboard: true,
    })
    onTestFinished(() => test.dispose())
    const { mockInput, renderer } = test
    const panel = new BoxRenderable(renderer.root.ctx, { height: '100%' })
    renderer.root.add(panel)
    const link = new TextRenderable(panel.ctx, { content: 'Save images' })
    const action = { link, enabled: true }
    const finish = vi.fn()
    const back = vi.fn(() => true)
    let resolve!: (file: string) => void
    const promise = new Promise<string>(done => {
      resolve = done
    })
    const save = vi
      .fn()
      .mockReturnValueOnce(promise)
      .mockRejectedValueOnce(new Error('Disk full'))
    const picker = vi
      .spyOn(
        await import('../../../../src/sea/save-picker.mts'),
        'pickDestination',
      )
      .mockResolvedValue('/tmp/report.csv')
    const frame = await import('../../../../src/sea/help/frame.mts')
    const overlay = vi
      .spyOn(frame, 'writeLinkFrame')
      .mockImplementation(() => {})
    onTestFinished(() => {
      picker.mockRestore()
      overlay.mockRestore()
    })
    const footer = mountReportFooter(
      renderer,
      panel,
      { finish, save },
      { action, back, groups: analyticsGroups },
    )
    footer.refresh()
    await test.flush()
    await test.mockMouse.moveTo(link.x, link.y)
    await test.flush()
    expect(overlay).toHaveBeenCalledWith(
      renderer,
      link.x,
      link.y,
      'Save images',
    )
    action.enabled = false
    renderer.emit('frame')
    await test.flush()

    const modifier =
      process.platform === 'darwin' ? { super: true } : { ctrl: true }
    mockInput.pressKey('s', modifier)
    await test.waitFor(() => save.mock.calls.length === 1)
    mockInput.pressKey('s', modifier)
    mockInput.pressKey('q')
    expect(picker).toHaveBeenCalledOnce()
    expect(finish).not.toHaveBeenCalled()
    resolve('/tmp/report.csv')
    await test.waitForFrame(frame => frame.includes('Saved /tmp/report.csv'))
    mockInput.pressKey('s', modifier)
    await test.waitForFrame(frame => frame.includes('Disk full'))
    mockInput.pressEscape()
    expect(back).toHaveBeenCalledOnce()
    expect(finish).not.toHaveBeenCalled()
    mockInput.pressKey('q')
    expect(finish).toHaveBeenCalledOnce()
    expect(
      mountReportFooter(renderer, panel, undefined, { groups: analyticsGroups })
        .row,
    ).toBeDefined()
  },
)
