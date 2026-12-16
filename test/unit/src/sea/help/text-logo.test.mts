import { isBuiltin } from 'node:module'
import { stripVTControlCharacters } from 'node:util'

import { expect, it, vi } from 'vitest'

import { animatedTextLogo } from '../../../../../src/sea/help/text-logo.mts'
import {
  headerRow,
  headerRows,
} from '../../../../../src/utils/terminal/header/art.mts'

const wordColors = (frame: string) =>
  frame
    .split('\n')
    .map(row =>
      row
        .slice(row.indexOf('\x1b[49m', row.indexOf('\x1b[48;2;')) + 5)
        .replace(/^.*? /u, ''),
    )

it('keeps the same glyphs while the gleam and shield particles change color', () => {
  const still = headerRows.map((_, row) => headerRow(row, true)).join('\n')
  expect(animatedTextLogo(0)).toBe(still)
  for (const elapsed of [850, 1660, 2750, 3200]) {
    const frame = animatedTextLogo(elapsed)
    expect(frame).not.toBe(still)
    expect(stripVTControlCharacters(frame)).toBe(headerRows.join('\n'))
  }
  // Both times are after the gleam. Only the shield colors can change.
  const afterGleam = [2750, 3200].map(animatedTextLogo)
  expect(afterGleam[0]).not.toBe(afterGleam[1])
  // The following sample also proves the text is held fixed after the sweep.
  expect(wordColors(afterGleam[0]!)).toEqual(wordColors(afterGleam[1]!))
})

it.skipIf(!isBuiltin('node:ffi'))(
  'repaints the fallback logo inside OpenTUI and stops its timer on exit',
  async () => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { BoxRenderable } = await import('@opentui/core')
    const { addHelpTextLogo } = await import(
      '../../../../../src/sea/help/header.mts'
    )
    const test = await createTestRenderer({ width: 60, height: 32 })
    const { renderer } = test
    vi.useFakeTimers({
      toFake: ['setInterval', 'clearInterval', 'performance'],
    })
    try {
      const panel = new BoxRenderable(renderer.root.ctx, { height: '100%' })
      renderer.root.add(panel)
      addHelpTextLogo(
        renderer,
        panel,
        'Socket CLI v2 with a long version label\nsocket --help · cwd: ~/projects/socket-cli/long-cwd-tail',
        'socket --help',
        false,
      )
      await test.renderOnce()
      const characters = test.captureCharFrame()
      const still = test.captureSpans()
      expect(characters).toContain('socket --help · cwd: ~')
      expect(characters).toMatch(/long-cwd-\s+tail/u)
      await vi.advanceTimersByTimeAsync(850)
      await test.renderOnce()
      expect(test.captureCharFrame()).toBe(characters)
      expect(test.captureSpans()).not.toEqual(still)
      expect(vi.getTimerCount()).toBe(1)
      await test.dispose()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
      if (!renderer.isDestroyed) {
        await test.dispose()
      }
    }
  },
)
