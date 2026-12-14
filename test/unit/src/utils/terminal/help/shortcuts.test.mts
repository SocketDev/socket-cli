import { expect, it, vi } from 'vitest'

import {
  helpShortcuts,
  shortcutFeedback,
} from '../../../../../../src/utils/terminal/help/shortcuts.mts'

it('shows Mac key equivalents only on Mac', () => {
  expect(helpShortcuts(true)).toEqual({
    enter: '↵',
    pageup: '↑',
    pagedown: '↓',
  })
  expect(helpShortcuts(false)).toEqual({
    enter: 'Enter',
    pageup: 'PgUp',
    pagedown: 'PgDn',
  })
})

it('highlights one shared arrow for both directions', () => {
  const changes: string[] = []
  const feedback = shortcutFeedback(key => changes.push(key))
  try {
    feedback.press('right')
    feedback.press('left')
    expect(changes).toEqual(['right'])
  } finally {
    feedback.dispose()
  }
})

it('extends a held key and only paints changes to the active shortcut', () => {
  vi.useFakeTimers()
  try {
    const changes: string[] = []
    const feedback = shortcutFeedback(key => changes.push(key))
    feedback.press('down')
    vi.advanceTimersByTime(400)
    feedback.press('down')
    vi.advanceTimersByTime(499)
    expect(changes).toEqual(['down'])
    feedback.press('up')
    vi.advanceTimersByTime(499)
    expect(changes).toEqual(['down', 'up'])
    vi.advanceTimersByTime(1)
    expect(changes).toEqual(['down', 'up', ''])
    feedback.press('pageup')
    feedback.dispose()
    vi.advanceTimersByTime(500)
    expect(changes.at(-1)).toBe('pageup')
  } finally {
    vi.useRealTimers()
  }
})
