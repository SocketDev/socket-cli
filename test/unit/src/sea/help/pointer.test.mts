import { EventEmitter } from 'node:events'

import { expect, it, vi } from 'vitest'

import { watchPointer } from '../../../../../src/sea/help/pointer.mts'

import type { CliRenderer } from '@opentui/core'

it('keeps cell input if OpenTUI cannot queue pixel mode', () => {
  const renderer = { processSingleMouseEvent: vi.fn() }
  expect(watchPointer(renderer as unknown as CliRenderer)).toBeUndefined()
})

it('restores pixel input on focus only after iTerm reports a valid cell size', () => {
  const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  const dispatch = vi.fn((_point: { x: number; y: number }) => true)
  const queue = vi.fn(() => true)
  const pixels = Buffer.from('\x1b[?1016h')
  const renderer = Object.assign(new EventEmitter(), {
    nativeSession: { write: queue },
    requestRender: vi.fn(),
    prependInputHandler: vi.fn(),
    removeInputHandler: vi.fn(),
    processSingleMouseEvent: dispatch,
  })
  try {
    const edge = watchPointer(renderer as unknown as CliRenderer)
    const receive = renderer.prependInputHandler.mock.calls[0]![0]
    renderer.emit('focus')
    expect(queue).not.toHaveBeenCalled()
    expect(receive('q')).toBe(false)
    receive('\x1b]1337;ReportCellSize=0;0;2\x07')
    expect(renderer.processSingleMouseEvent).toBe(dispatch)
    receive('\x1b]1337;ReportCellSize=20;10;2\x07')
    expect(queue).toHaveBeenCalledWith(pixels)
    queue.mockClear()
    write.mockClear()
    renderer.emit('blur')
    renderer.emit('theme_mode', 'light')
    renderer.emit('focus')
    expect(queue).toHaveBeenCalledExactlyOnceWith(pixels)
    expect(renderer.requestRender).not.toHaveBeenCalled()
    queue.mockReturnValueOnce(false)
    renderer.emit('focus')
    expect(renderer.requestRender).toHaveBeenCalledOnce()
    expect(write).not.toHaveBeenCalled()
    renderer.emit('frame')
    expect(queue).toHaveBeenCalledTimes(3)
    expect(queue).toHaveBeenLastCalledWith(pixels)
    const point = { x: 32, y: 51 }
    renderer.processSingleMouseEvent({ ...point })
    expect(dispatch).toHaveBeenLastCalledWith({ x: 3, y: 2 })
    expect(edge?.()).toBe(1)
    renderer.emit('resize')
    expect(write).toHaveBeenLastCalledWith('\x1b]1337;ReportCellSize\x07')
    receive('\x1b]1337;ReportCellSize=24;12;2\x1b\\')
    renderer.processSingleMouseEvent({ ...point })
    expect(dispatch).toHaveBeenLastCalledWith({ x: 2, y: 2 })
    expect(edge?.()).toBe(-1)
    renderer.emit('destroy')
    expect(renderer.processSingleMouseEvent).toBe(dispatch)
    expect(renderer.listenerCount('focus')).toBe(0)
    expect(renderer.removeInputHandler).toHaveBeenCalledWith(receive)
  } finally {
    write.mockRestore()
  }
})
