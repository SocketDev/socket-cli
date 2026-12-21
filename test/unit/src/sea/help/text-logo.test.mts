import { isBuiltin } from 'node:module'
import { stripVTControlCharacters } from 'node:util'

import { expect, it, vi } from 'vitest'

import { blockMask } from '../../../../../src/utils/terminal/header/block-grid.mts'
import {
  animatedBlockLogo,
  headerRow,
  headerRows,
} from '../../../../../src/utils/terminal/header/block-logo.mts'

it('moves diagonal dots without changing the bolt or letters', () => {
  const still = headerRows.map((_, row) => headerRow(row, true)).join('\n')
  expect(animatedBlockLogo(0)).toBe(still)
  const positions = new Set<string>()
  for (const elapsed of [850, 1660, 2750, 3200]) {
    const frame = animatedBlockLogo(elapsed)
    expect(frame).not.toBe(still)
    expect(animatedBlockLogo(elapsed + 5000)).toBe(frame)
    const lines = stripVTControlCharacters(frame).split('\n')
    for (const [row, line] of lines.entries()) {
      const original = Array.from(headerRows[row]!)
      expect(Array.from(line)).toHaveLength(original.length)
      for (const [column, glyph] of Array.from(line).entries()) {
        if (glyph !== original[column]) {
          expect(column).toBeLessThan(6)
          expect(original[column]).toBe('█')
          const dot = 63 ^ blockMask(glyph, 3)
          // One sextant, or two touching diagonally during a step.
          expect([1, 2, 4, 8, 16, 32, 9, 6, 36, 24]).toContain(dot)
          positions.add([row, column, dot].join(','))
        }
      }
    }
  }
  expect(positions.size).toBeGreaterThan(2)
  // Sample the whole pause between sweeps. A dot may rest on one tile.
  const afterGleam = Array.from({ length: 9 }, (_, i) =>
    stripVTControlCharacters(animatedBlockLogo(2750 + i * 250)),
  )
  expect(new Set(afterGleam).size).toBeGreaterThan(2)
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
      const moving = test.captureCharFrame()
      expect(moving).not.toBe(characters)
      const afterShield = (frame: string) =>
        frame.split('\n').map(line => Array.from(line).slice(6).join(''))
      expect(afterShield(moving)).toEqual(afterShield(characters))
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
  'matches inline colors on open and repeats only the particles in OpenTUI',
  async () => {
    const { createStyledBlockLogo, styledHeader } = await import(
      '../../../../../src/sea/help/header.mts'
    )
    const next = createStyledBlockLogo()
    let last = animatedBlockLogo(0)
    for (const elapsed of [0, 500, 500, 850, 1390, 1660, 2200, 2450, 0]) {
      const current = animatedBlockLogo(elapsed)
      expect(next(elapsed)?.chunks).toEqual(
        current === last ? undefined : styledHeader(current).chunks,
      )
      last = current
    }
    const first = next(1390)!
    const second = next(6390)!
    expect(second.chunks).not.toEqual(first.chunks)
    expect(next(11390)).toBeUndefined()
    expect(next(11890)).toBeDefined()
  },
)
