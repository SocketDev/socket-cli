import { expect, it, vi } from 'vitest'

import * as session from '../../../../../src/utils/terminal/session.mts'

it('keeps terminal flags for one session and omits unrelated values', () => {
  const env = { NO_COLOR: '', TERM: 'linux', GITHUB_TOKEN: 'unused' }
  const first = session.getTerminalEnv(env)
  env.TERM = 'dumb'
  expect(first).toEqual({ NO_COLOR: '', TERM: 'linux' })
  expect(session.getTerminalEnv(env)['TERM']).toBe('dumb')
})

it.each([
  [{ noInteractive: true }, true],
  [{ interactive: false }, true],
  [{ interactive: true, noInteractive: true }, true],
  [{}, false],
] as const)('sets the native input mode for %j', (flags, expected) => {
  vi.stubEnv('SOCKET_SEA_BUILD', 'true')
  vi.stubEnv('CI', undefined)
  try {
    session.configureInteraction(flags)
    expect(session.nonInteractive).toBe(expected)
  } finally {
    vi.unstubAllEnvs()
    session.configureInteraction({})
  }
})
