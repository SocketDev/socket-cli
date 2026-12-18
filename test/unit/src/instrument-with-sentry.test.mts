import { afterEach, expect, it, vi } from 'vitest'

const sdk = vi.hoisted(() => ({
  init: vi.fn<(options: { onFatalError(error: Error): void }) => void>(),
  setTag: vi.fn(),
}))

vi.mock('node:module', async original => {
  const module = await original<typeof import('node:module')>()
  return {
    ...module,
    createRequire(url: string | URL) {
      const require = module.createRequire(url)
      return String(url).endsWith('/instrument-with-sentry.mts')
        ? (specifier: string) =>
            specifier === '@sentry/node' ? sdk : require(specifier)
        : require
    },
  }
})

afterEach(() => {
  vi.clearAllMocks()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.resetModules()
})

it.each([true, false])(
  'configures Sentry in the dedicated build (debug=%s)',
  async debug => {
    vi.stubEnv('INLINED_SOCKET_CLI_SENTRY_BUILD', 'true')
    vi.stubEnv('INLINED_SOCKET_CLI_PUBLISHED_BUILD', debug ? 'true' : '')
    vi.stubEnv('INLINED_SOCKET_CLI_VERSION_HASH', 'fixture-build')
    vi.stubEnv('SOCKET_CLI_DEBUG', debug ? '1' : '')
    const { logger } = await import('../../../src/utils/logger.mts')
    const { default: constants } = await import('../../../src/constants.mts')
    const fail = vi.spyOn(logger, 'fail').mockReturnValue(logger)
    const info = vi.spyOn(logger, 'info').mockReturnValue(logger)
    await import('../../../src/instrument-with-sentry.mts')
    expect(sdk.init).toHaveBeenCalledOnce()
    expect(sdk.setTag).toHaveBeenCalledWith(
      'environment',
      debug ? 'pub' : constants.ENV.NODE_ENV,
    )
    expect(sdk.setTag).toHaveBeenCalledWith('version', 'fixture-build')
    expect(sdk.setTag).toHaveBeenCalledWith('debugging', debug)
    const error = new Error('fixture fatal error')
    sdk.init.mock.lastCall?.[0].onFatalError(error)
    if (debug) {
      expect(fail).toHaveBeenCalledWith('[DEBUG] [Sentry onFatalError]:', error)
      expect(info).toHaveBeenCalledWith('[DEBUG] Set up Sentry.')
    } else {
      expect(fail).not.toHaveBeenCalled()
      expect(info).not.toHaveBeenCalled()
    }
  },
)

it('leaves Sentry disabled in the standard debug build', async () => {
  vi.stubEnv('INLINED_SOCKET_CLI_SENTRY_BUILD', '')
  vi.stubEnv('SOCKET_CLI_DEBUG', '1')
  const { logger } = await import('../../../src/utils/logger.mts')
  const info = vi.spyOn(logger, 'info').mockReturnValue(logger)
  await import('../../../src/instrument-with-sentry.mts')
  expect(info).toHaveBeenCalledWith('[DEBUG] Sentry disabled explicitly.')
  expect(sdk.init).not.toHaveBeenCalled()
})
