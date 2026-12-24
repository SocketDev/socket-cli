import { afterEach, describe, expect, it, vi } from 'vitest'

import constants from '../../../scripts/constants.js'

describe('Rolldown constants', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('reads the configured Socket CLI version for bundle replacement', () => {
    vi.stubEnv('INLINED_SOCKET_CLI_VERSION', '2.1.0-rc.0')

    expect(constants.ENV.INLINED_SOCKET_CLI_VERSION).toBe('2.1.0-rc.0')
  })

  it.each([
    ['true', true],
    ['1', true],
    ['false', false],
    ['0', false],
    [undefined, false],
  ])('parses SOCKET_SEA_BUILD=%s as %s', (value, expected) => {
    vi.stubEnv('SOCKET_SEA_BUILD', value)

    expect(constants.ENV.SOCKET_SEA_BUILD).toBe(expected)
  })
})
