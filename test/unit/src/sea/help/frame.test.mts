import { EventEmitter } from 'node:events'

import { expect, it, vi } from 'vitest'

import {
  batchHelpFrame,
  writeHelpFrame,
} from '../../../../../src/sea/help/frame.mts'

import type { CliRenderer } from '@opentui/core'

it('writes the cursor, logo, bars and end marker together and flushes dropped frames', () => {
  let begin: () => void
  const renderer = Object.assign(new EventEmitter(), {
    addPostProcessFn(fn: () => void) {
      begin = fn
    },
  }) as unknown as CliRenderer
  const write = vi.fn()
  for (const data of ['cursor', 'logo', 'bars']) {
    renderer.on('frame', () => writeHelpFrame(renderer, data))
  }
  batchHelpFrame(renderer, { write } as unknown as typeof process.stderr)
  begin!()
  renderer.emit('frame')
  expect(write.mock.calls.flat()).toEqual([
    '\x1b[?2026h',
    'cursorlogobars\x1b[?2026l',
  ])
  for (const event of ['frame:dropped', 'destroy']) {
    write.mockClear()
    begin!()
    renderer.emit(event)
    expect(write.mock.calls.flat()).toEqual(['\x1b[?2026h', '\x1b[?2026l'])
  }
})
