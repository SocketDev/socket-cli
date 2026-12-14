import { EventEmitter } from 'node:events'

import { expect, it, vi } from 'vitest'

import { watchPointer } from '../../../../../src/sea/help/pointer.mts'

import type { CliRenderer } from '@opentui/core'

it('keeps cell input until iTerm reports a valid size and tracks font changes', () => {
  const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  const dispatch = vi.fn((_point: { x: number; y: number }) => true)
  const renderer = Object.assign(new EventEmitter(), {
    prependInputHandler: vi.fn(),
    removeInputHandler: vi.fn(),
    processSingleMouseEvent: dispatch,
  })
  try {
    const edge = watchPointer(renderer as unknown as CliRenderer)
    const receive = renderer.prependInputHandler.mock.calls[0]![0]
    expect(receive('q')).toBe(false)
    receive('\x1b]1337;ReportCellSize=0;0;2\x07')
    expect(renderer.processSingleMouseEvent).toBe(dispatch)
    receive('\x1b]1337;ReportCellSize=20;10;2\x07')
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
    expect(renderer.removeInputHandler).toHaveBeenCalledWith(receive)
  } finally {
    write.mockRestore()
  }
})
