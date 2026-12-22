import { expect, it, vi } from 'vitest'

import { commandDetails } from '../../../../../../src/utils/terminal/help/commands.mts'
import {
  helpLegend,
  helpShortcuts,
  loginLegend,
  reportLegend,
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

it('keeps navigation first and exits last on every screen', () => {
  const actions = (groups: ReturnType<typeof reportLegend>) =>
    groups.map(group => group.action)
  expect(actions(helpLegend(true, true))).toEqual([
    'Move',
    'Page',
    'Expand',
    'Details',
    'Quit',
  ])
  expect(actions(helpLegend(false, false))).toEqual(['Move', 'Page', 'Quit'])
  expect(actions(reportLegend('analytics', true))).toEqual([
    'Move',
    'Zoom',
    'Quit',
  ])
  expect(actions(reportLegend('images', true))).toEqual([
    'Move',
    'Zoom',
    'Quit',
  ])
  expect(actions(reportLegend('table', true))).toEqual([
    'Move',
    'Details',
    'Quit',
  ])
  expect(actions(reportLegend('details', true))).toEqual([
    'Move',
    'Back',
    'Quit',
  ])
})

it('omits controls that have no action', () => {
  expect(reportLegend('empty', true).map(group => group.action)).toEqual([
    'Quit',
  ])
})

it.each([
  [true, '↵'],
  [false, 'Enter'],
])('shares the login navigation and quit labels (Mac: %s)', (mac, enter) => {
  const [move] = reportLegend('table', mac)
  const [quit] = reportLegend('empty', mac)
  expect(loginLegend(mac, 'choose')).toEqual([
    move,
    { action: 'Open browser', keys: { enter } },
    quit,
  ])
  expect(loginLegend(mac, 'pending')).toEqual([
    { action: 'Cancel', keys: quit!.keys },
  ])
  expect(loginLegend(mac, 'done')).toEqual([quit])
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

it('reports the command name when generated help is missing', () => {
  expect(() => commandDetails('missing-command')).toThrow(
    'Missing help for socket missing-command',
  )
})
