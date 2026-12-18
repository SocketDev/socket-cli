import { EventEmitter } from 'node:events'
import { isBuiltin } from 'node:module'

import { expect, it, vi } from 'vitest'

async function resizeFixture(width: number, animated = false) {
  const { createTestRenderer } = await import('@opentui/core/testing')
  const { BoxRenderable } = await import('@opentui/core')
  const { watchHelpResize } = await import(
    '../../../../../src/sea/help/resize.mts'
  )
  const { getHelpLogo, releaseInlineImages } = await import(
    '../../../../../src/utils/terminal/header/render.mts'
  )
  const test = await createTestRenderer({ width, height: 32 })
  const panel = new BoxRenderable(test.renderer.root.ctx, { border: true })
  test.renderer.root.add(panel)
  const output = Object.assign(new EventEmitter(), {
    columns: width,
    rows: 32,
    write: vi.fn(),
  })
  const graphics = getHelpLogo()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  watchHelpResize(
    test.renderer,
    panel,
    animated ? graphics : undefined,
    animated,
    output as unknown as typeof process.stdout,
  )
  return { test, panel, output, graphics, releaseInlineImages }
}

it.skipIf(!isBuiltin('node:ffi'))(
  'blanks help until the last resize, even at the original width',
  async () => {
    const { output, panel, test } = await resizeFixture(90)
    try {
      for (const width of [80, 90, 72, 90]) {
        output.columns = width
        output.emit('resize')
        test.resize(width, 32)
        vi.advanceTimersByTime(200)
        // eslint-disable-next-line no-await-in-loop -- Render each width in order.
        await test.renderOnce()
        expect(panel.visible).toBe(false)
      }
      expect(
        output.write.mock.calls.flat().filter(s => s.includes('\x1b[2J')),
      ).toHaveLength(1)
      vi.advanceTimersByTime(56)
      await test.renderOnce()
      expect(panel.visible).toBe(true)
      output.emit('resize')
      test.renderer.destroy()
      expect(output.listenerCount('resize')).toBe(0)
    } finally {
      vi.useRealTimers()
      await test.dispose()
    }
  },
)

it.skipIf(!isBuiltin('node:ffi'))(
  'keeps the layout at 64 columns until the terminal is wider',
  async () => {
    const { output, panel, test } = await resizeFixture(24)
    try {
      await test.renderOnce()
      expect(panel.width).toBe(64)
      expect(panel.visible).toBe(true)
      output.columns = 80
      output.emit('resize')
      vi.advanceTimersByTime(256)
      expect(panel.visible).toBe(false)
      test.resize(80, 32)
      await test.renderOnce()
      expect(panel.visible).toBe(true)
      expect(panel.width).toBe(80)
    } finally {
      vi.useRealTimers()
      await test.dispose()
    }
  },
)

it.skipIf(!isBuiltin('node:ffi'))(
  'retries only a missing help sheet, once per resize',
  async () => {
    const { graphics, output, test } = await resizeFixture(100, true)
    const upload = vi.spyOn(graphics, 'upload').mockReturnValue('sheet')
    const id = /a=p,i=(\d+),/u.exec(
      graphics.place(graphics.loopFrame, -1, 0, 0, true, 0),
    )![1]
    const missing = '\x1b_Gi=' + id + ',p=1;ENOENT:Image not found\x1b\\'
    try {
      const send = (sequence: string) => test.mockInput.pressKey(sequence)
      send(missing)
      for (const count of [1, 2]) {
        output.emit('resize')
        vi.advanceTimersByTime(256)
        send(missing.replace('p=1', 'p=2'))
        send(missing.replace('ENOENT', 'EINVAL'))
        send(missing.replace('i=' + id, 'i=0'))
        expect(upload).toHaveBeenCalledTimes(count - 1)
        send(missing)
        send(missing)
        expect(upload).toHaveBeenCalledTimes(count)
      }
    } finally {
      vi.useRealTimers()
      await test.dispose()
    }
  },
)

it.skipIf(!isBuiltin('node:ffi'))(
  'reuses highlights after resize and renders live if the terminal evicts them',
  async () => {
    const { graphics, output, releaseInlineImages, test } = await resizeFixture(
      100,
      true,
    )
    try {
      graphics.setRate(60)
      const id = /,i=(\d+),/u.exec(graphics.prepareLights())![1]
      const paint = () =>
        graphics.place(graphics.loopFrame + 30, 29, 0, 0, false, 5500)
      output.emit('resize')
      vi.advanceTimersByTime(256)
      expect(paint()).toContain('z=2,C=1,q=1;')
      test.mockInput.pressKey(`\x1b_Gi=${id},p=1;ENOENT:Image not found\x1b\\`)
      expect(paint()).toContain('a=T,f=32,')
    } finally {
      vi.useRealTimers()
      releaseInlineImages()
      await test.dispose()
    }
  },
)
