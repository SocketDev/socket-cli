import { isBuiltin } from 'node:module'
import { stripVTControlCharacters } from 'node:util'

import { expect, it, vi } from 'vitest'

import {
  animatedBlockLogo,
  headerRow,
  headerRows,
} from '../../../../../src/utils/terminal/header/block-logo.mts'

it('keeps the same glyphs while the gleam and shield particles change color', () => {
  const still = headerRows.map((_, row) => headerRow(row, true)).join('\n')
  expect(animatedBlockLogo(0)).toBe(still)
  for (const elapsed of [850, 1660, 2750, 3200]) {
    const frame = animatedBlockLogo(elapsed)
    expect(frame).not.toBe(still)
    expect(animatedBlockLogo(elapsed + 5000)).toBe(frame)
    expect(stripVTControlCharacters(frame)).toBe(headerRows.join('\n'))
  }
  // Both times are after the gleam. Only the shield colors can change.
  const afterGleam = [2750, 3200].map(animatedBlockLogo)
  expect(afterGleam[0]).not.toBe(afterGleam[1])
})

it.skipIf(!isBuiltin('node:ffi'))(
  'repaints the fallback logo inside OpenTUI and stops its timer on exit',
  async () => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { BoxRenderable } = await import('@opentui/core')
    const { addHelpBlockLogo } = await import(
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
      addHelpBlockLogo(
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
      expect(characters.replace(/\s/gu, '')).toContain('long-cwd-tail')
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

it.skipIf(!isBuiltin('node:ffi'))(
  'keeps native chunks in sync with the inline colors through the loop',
  async () => {
    const { createStyledBlockLogo, styledHeader } = await import(
      '../../../../../src/sea/help/header.mts'
    )
    const next = createStyledBlockLogo()
    let last = animatedBlockLogo(0)
    for (const elapsed of [
      0, 500, 500, 850, 1390, 1660, 2200, 2450, 5100, 5300, 0,
    ]) {
      const current = animatedBlockLogo(elapsed)
      expect(next(elapsed)?.chunks).toEqual(
        current === last ? undefined : styledHeader(current).chunks,
      )
      last = current
    }
  },
)
