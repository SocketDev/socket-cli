import { expect, it, onTestFinished, vi } from 'vitest'

import { imageTable } from '../../../../src/commands/optimize/images/report.mts'

it('keeps the selected preview when moving during Save all', async () => {
  const { testRender } = await import('@opentui/solid')
  const { mountImageReport } = await import('../../../../src/sea/opentui.mts')
  const rows = ['first.png', 'second.png'].map(file => ({
    file,
    before: 100,
    after: 80,
    status: 'preview' as const,
    message: '',
  }))
  let finishSave!: () => void
  const saved = new Promise<void>(resolve => {
    finishSave = resolve
  })
  const source = vi.fn(async (_file: string) => undefined)
  const picker = vi
    .spyOn(
      await import('../../../../src/sea/save-picker.mts'),
      'pickDestination',
    )
    .mockResolvedValue('/tmp/selected')
  onTestFinished(() => {
    picker.mockRestore()
  })
  const update = vi.fn(async () => {
    await saved
    return imageTable(
      rows.map(row => ({ ...row, status: 'saved' })),
      false,
      '.',
      'interactive',
    )
  })
  const test = await testRender(
    () =>
      mountImageReport(
        imageTable(rows, false, '.', 'interactive'),
        async file => file,
        vi.fn(),
        'socket optimize --images',
        {},
        source,
        undefined,
        update,
      ),
    { width: 132, height: 24, kittyKeyboard: true },
  )
  onTestFinished(() => test.dispose())
  await test.flush()
  test.mockInput.pressKey('s')
  await expect.poll(() => update.mock.calls.length).toBe(1)
  expect(update).toHaveBeenCalledWith(0, 'all', '/tmp/selected')
  test.mockInput.pressKey('ARROW_DOWN')
  await test.flush()
  expect(source).toHaveBeenLastCalledWith('second.png')
  source.mockClear()
  finishSave()
  await expect
    .poll(async () => {
      await test.flush()
      return test.captureCharFrame()
    })
    .toContain('40 B saved')
  const selected = test
    .captureCharFrame()
    .split('\n')
    .find(line => line.includes('•'))
  expect(selected).toContain('second.png')
  expect(selected).toContain('✓')
  expect(source).not.toHaveBeenCalled()
})
