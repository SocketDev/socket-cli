import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

it.each([false, true])(
  'sets the CLI preload for the Sentry build flag %s',
  async enabled => {
    vi.stubEnv('INLINED_SOCKET_CLI_SENTRY_BUILD', String(enabled))
    const { default: constants } = await import('../../../../src/constants.mts')
    const flags = constants.nodeCliFlags
    expect(flags).not.toContain('--require')
    if (enabled) {
      const file = path.join(constants.distPath, 'instrument-with-sentry.js')
      expect(flags.slice(-2)).toEqual(['--import', pathToFileURL(file).href])
    } else {
      expect(flags).not.toContain('--import')
    }
  },
)
