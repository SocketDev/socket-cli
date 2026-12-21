import { expect, it, vi } from 'vitest'

import { reportLegend } from '../../../../src/utils/terminal/help/shortcuts.mts'

it('shows the save shortcut on hover and opens with a click or the shortcut', async () => {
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
    width: 76,
    height: 14,
    kittyKeyboard: true,
  })
  const { mockInput, renderer } = test
  const frame = await import('../../../../src/sea/help/frame.mts')
  const overlay = vi.spyOn(frame, 'writeLinkFrame').mockImplementation(() => {})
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
    const mac = process.platform === 'darwin'
    mountReportFooter(
      renderer,
      panel,
      { save, finish },
      {
        focus: () => list.focus(),
        groups: () => reportLegend('images', mac),
      },
    )
    list.focus()
    await test.flush()
    expect(test.captureCharFrame()).toContain('csv 💾')
    const lines = test.captureCharFrame().split('\n')
    const row = lines.findIndex(line => line.includes('csv 💾'))
    const col = lines[row]!.indexOf('csv 💾')
    const modifier = mac ? { super: true } : { ctrl: true }
    const hint = mac ? 'Click to save CSV (⌘+s)' : 'Click to save CSV (Ctrl+s)'
    expect(test.captureCharFrame()).not.toContain(hint)
    await test.mockMouse.moveTo(col, row)
    await test.flush()
    expect(test.captureCharFrame()).toContain(hint)
    expect(overlay).toHaveBeenCalledWith(renderer, col, row, 'csv 💾')
    overlay.mockClear()
    const underline = () =>
      test
        .captureSpans()
        .lines[row]!.spans.find(span => span.text.includes('csv'))!.attributes &
      TextAttributes.UNDERLINE
    expect(underline()).toBe(TextAttributes.UNDERLINE)
    expect(test.captureCharFrame().split('\n')[row]).toBe(lines[row])
    await test.mockMouse.moveTo(1, 0)
    await test.flush()
    expect(test.captureCharFrame()).not.toContain(hint)
    expect(underline()).toBe(TextAttributes.UNDERLINE)
    expect(overlay).not.toHaveBeenCalled()
    await test.mockMouse.click(col, row)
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
    await expect.poll(() => finish.mock.calls.length).toBe(1)
  } finally {
    picker.mockRestore()
    overlay.mockRestore()
    await test.dispose()
  }
})
