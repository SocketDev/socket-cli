import { isBuiltin } from 'node:module'

import { expect, it, vi } from 'vitest'

import { testFrames } from '../../../../../scripts/test/termless/renderer.mts'
import { rootHelpCatalog } from '../../../../../src/utils/terminal/help/catalog.mts'

const sections = Object.entries(rootHelpCatalog).map(([title, commands]) => ({
  title,
  commands,
  lines: [],
}))
const seed = Number(process.env['FUZZ_SEED'] ?? 2070)
const keys = [
  'up',
  'down',
  'left',
  'right',
  'enter',
  'space',
  'pageup',
  'pagedown',
  'theme',
  'resize',
] as const
// Cross the cutoffs for stacked commands, borders and padding in both directions.
const sizes = [40, 63, 64, 65, 82, 140].flatMap(width =>
  [10, 13, 14, 20, 27, 28, 48].map(height => ({
    key: 'resize' as const,
    width,
    height,
  })),
)

// Shuffle whole pairs so every ordered pair still runs. Walk every size once,
// including a burst of resizes, without relying on chance to cover an edge.
export function helpActions(start: number) {
  if (!Number.isInteger(start) || start < 1 || start >= 2147483647) {
    throw new Error('Use FUZZ_SEED from 1 to 2147483646.')
  }
  let state = start
  function shuffle<T>(values: T[]) {
    for (let i = values.length - 1; i > 0; i--) {
      state = (state * 16807) % 2147483647
      const j = state % (i + 1)
      const value = values[i]!
      values[i] = values[j]!
      values[j] = value
    }
    return values
  }
  const pairs = keys.flatMap(first => keys.map(second => [first, second]))
  const remaining = shuffle([...sizes])
  const actions = shuffle(pairs)
    .flat()
    .map(key => (key === 'resize' ? remaining.pop()! : { key }))
  return [...actions, ...remaining]
}

it('covers all pairs of Help actions and every terminal size', () => {
  const actions = helpActions(seed)
  expect(actions).toEqual(helpActions(seed))
  const pairs = new Set(
    actions.slice(1).map(({ key }, i) => actions[i]!.key + '/' + key),
  )
  expect(pairs.size).toBe(keys.length ** 2)
  const resizes = actions.filter(action => action.key === 'resize')
  expect(resizes).toHaveLength(sizes.length)
  expect(resizes).toEqual(expect.arrayContaining(sizes))
})

it.skipIf(!isBuiltin('node:ffi')).each([true, false])(
  'keeps the right Help section and command open while resizing (graphics=%s)',
  async graphic => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { BoxRenderable, ScrollBoxRenderable } = await import('@opentui/core')
    const { mountHelp } = await import('../../../../../src/sea/help/panel.mts')
    const { getHelpLogo } = await import(
      '../../../../../src/utils/terminal/header/render.mts'
    )
    const test = await createTestRenderer({
      ...testFrames,
      width: 100,
      height: 32,
    })
    const { mockInput, renderer } = test
    const errors: unknown[] = []
    const output = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true)
    const trace: string[] = []
    try {
      const panel = new BoxRenderable(renderer.root.ctx, { height: '100%' })
      renderer.root.add(panel)
      const graphics = graphic ? getHelpLogo() : undefined
      renderer.on('render:error', event => errors.push(event.error))
      renderer.on('handler:error', event => errors.push(event.error))
      renderer.on('frame:dropped', event => errors.push(event))
      const finish = vi.fn()
      let dark = true
      mountHelp(renderer, panel, sections, finish, 'dark', graphics)
      await test.renderOnce()
      const scroll = panel
        .getChildren()
        .find(child => child instanceof ScrollBoxRenderable)!
      // Every heading is followed by its body. Inspect the real layout tree
      // so an open row can be checked even when it scrolls out of view.
      const groups = scroll.content.getChildren()
      expect(groups).toHaveLength(sections.length * 2)
      // The cursor can move without changing the open group or command.
      let selected = 0
      let cursor = 0
      let command = -1
      let open = -1
      for (const action of helpActions(seed)) {
        const { key } = action
        trace.push(key === 'resize' ? action.width + 'x' + action.height : key)
        if (key === 'resize') {
          test.resize(action.width, action.height)
        } else if (key === 'theme') {
          dark = !dark
          renderer.emit('theme_mode', dark ? 'dark' : 'light')
        } else if (key === 'pageup' || key === 'pagedown') {
          mockInput.pressKey(key === 'pageup' ? '\x1b[5~' : '\x1b[6~')
        } else if (key === 'up' || key === 'down') {
          mockInput.pressArrow(key)
          const delta = key === 'down' ? 1 : -1
          if (command < 0) {
            cursor = Math.max(0, Math.min(cursor + delta, sections.length - 1))
          } else {
            const size = Object.keys(sections[selected]!.commands).length
            command = Math.min(command + delta, size - 1)
          }
        } else if (key === 'left') {
          mockInput.pressArrow(key)
          if (command >= 0 && command === open) {
            open = -1
          } else {
            command = -1
          }
        } else {
          if (key === 'right') {
            mockInput.pressArrow(key)
          } else {
            mockInput.pressKey(key === 'space' ? ' ' : 'RETURN')
          }
          if (command < 0) {
            if (selected !== cursor) {
              open = -1
            }
            selected = cursor
            command = key === 'right' ? 0 : -1
          } else {
            open = key !== 'right' && open === command ? -1 : command
          }
        }
        // Each input depends on the layout from the previous frame.
        // eslint-disable-next-line no-await-in-loop
        await test.renderOnce()
        expect(errors).toEqual([])
        expect(finish).not.toHaveBeenCalled()
        expect(graphics?.missingRows.size ?? 0).toBe(0)
        const bodies = groups.filter((child, i) => i % 2 && child.visible)
        expect(bodies.map(body => body.id)).toEqual([
          groups[selected * 2 + 1]!.id,
        ])
        const rows = bodies[0]!.getChildren()
        const expanded = rows.flatMap((child, i) =>
          i % 2 && child.visible ? [(i - 1) / 2] : [],
        )
        expect(expanded).toEqual(open < 0 ? [] : [open])
        if (key === 'up' || key === 'down' || key === 'right') {
          const focus = command < 0 ? groups[cursor * 2]! : rows[command * 2]!
          expect(focus.y + focus.height).toBeGreaterThan(scroll.y)
          expect(focus.y).toBeLessThan(scroll.y + scroll.height)
        }
      }
    } catch (cause) {
      throw new Error(
        'FUZZ_SEED=' + seed + ' step ' + trace.length + ' ' + trace.join(' '),
        { cause },
      )
    } finally {
      await test.dispose()
      output.mockRestore()
    }
  },
)
