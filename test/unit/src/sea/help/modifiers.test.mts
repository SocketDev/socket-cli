import { expect, it } from 'vitest'

import { reportShortcut } from '../../../../../src/sea/help/modifiers.mts'
import { matchesReportShortcut } from '../../../../../src/utils/terminal/report-actions.mts'

it.each([true, false])(
  'checks browser and terminal modifiers with mac=%s',
  mac => {
    const key = { name: 's', super: mac, ctrl: !mac, meta: false, shift: false }
    expect(matchesReportShortcut(key, 's', mac)).toBe(true)
    expect(matchesReportShortcut(key, 's', !mac)).toBe(false)
    expect(matchesReportShortcut({ ...key, hyper: true }, 's', mac)).toBe(false)
    expect(
      matchesReportShortcut({ ...key, super: true, ctrl: true }, 's', mac),
    ).toBe(false)
  },
)

it.each(['a', 's'] as const)('requires the platform shortcut for %s', name => {
  const mac = process.platform === 'darwin'
  const key = {
    name,
    super: mac,
    ctrl: !mac,
    shift: false,
    meta: false,
    hyper: false,
  }
  expect(reportShortcut(key, name)).toBe(true)
  expect(reportShortcut({ ...key, super: false, ctrl: false }, name)).toBe(
    false,
  )
  expect(reportShortcut({ ...key, super: !mac, ctrl: mac }, name)).toBe(false)
  expect(reportShortcut({ ...key, meta: true }, name)).toBe(false)
  expect(reportShortcut({ ...key, shift: true }, name)).toBe(false)
  expect(reportShortcut({ ...key, name: 'q' }, name)).toBe(false)
})
