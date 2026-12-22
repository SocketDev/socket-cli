import { afterEach, expect, it, vi } from 'vitest'

import type { ErrorEvent } from '@sentry/node'

const sdk = vi.hoisted(() => ({
  init: vi.fn<
    (options: {
      beforeSend(event: ErrorEvent): ErrorEvent
      onFatalError(error: Error): void
    }) => void
  >(),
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

it('redacts tokens in outgoing errors and breadcrumbs without changing the local error', async () => {
  vi.stubEnv('INLINED_SOCKET_CLI_SENTRY_BUILD', 'true')
  await import('../../../src/instrument-with-sentry.mts')
  const token = 'sktsec_test-1_api'
  const legacyToken = '12345678-1234-4123-8123-123456789abc'
  const hexToken = 'abcdef1234567890abcdef1234567890'
  const error = new Error(`Invalid --reach-min-severity value "${token}".`)
  const message = 'Invalid --reach-min-severity value "[REDACTED]".'
  const event = sdk.init.mock.lastCall?.[0].beforeSend({
    type: undefined,
    message: error.message,
    exception: {
      values: [{ value: error.message }, { value: `Cause: ${legacyToken}` }],
    },
    breadcrumbs: [
      {
        category: 'console',
        message: error.message,
        data: {
          arguments: [error.message, { message: `Rejected ${hexToken}` }, 1],
        },
      },
      { message: 'Starting scan' },
    ],
  })

  expect(event?.message).toBe(message)
  expect(event?.exception?.values).toEqual([
    { value: message },
    { value: 'Cause: [REDACTED]' },
  ])
  expect(event?.breadcrumbs).toEqual([
    {
      category: 'console',
      message,
      data: { arguments: [message, { message: 'Rejected [REDACTED]' }, 1] },
    },
    { message: 'Starting scan' },
  ])
  expect(error.message).toContain(token)
})

it('scrubs Sentry details without changing the input or trace IDs', async () => {
  vi.stubEnv('INLINED_SOCKET_CLI_SENTRY_BUILD', 'true')
  await import('../../../src/instrument-with-sentry.mts')
  const original: ErrorEvent = {
    type: undefined,
    event_id: 'a'.repeat(32),
    contexts: { trace: { trace_id: 'b'.repeat(32), span_id: 'c'.repeat(16) } },
    message: 'ghp_example ghp_example',
    exception: { values: [{ value: 'Bearer example' }] },
    extra: { jira: { api_token: 'opaque' } },
    request: {
      method: 'GET',
      url: 'http://127.0.0.1/callback',
      query_string: { code: 'example-code' },
      headers: { Authorization: 'Bearer example' },
      cookies: { session: 'example-session' },
      data: { example: 'request body' },
    },
    breadcrumbs: [
      {
        message: 'glpat-example',
        data: { arguments: [{ Cookie: 'opaque' }, 'xoxb-123-example'] },
      },
    ],
  }
  const event = sdk.init.mock.lastCall?.[0].beforeSend(original)
  expect(event?.event_id).toBe(original.event_id)
  expect(event?.contexts?.trace).toEqual(original.contexts?.trace)
  expect(event?.request).toEqual({ method: 'GET' })
  expect(original.request?.query_string).toEqual({ code: 'example-code' })
  expect(event?.message).toBe('[REDACTED] [REDACTED]')
  expect(event?.exception?.values?.[0]?.value).toBe('[REDACTED]')
  expect(event?.extra).toEqual({ jira: { api_token: '[REDACTED]' } })
  expect(event?.breadcrumbs).toEqual([
    {
      message: '[REDACTED]',
      data: { arguments: [{ Cookie: '[REDACTED]' }, '[REDACTED]'] },
    },
  ])
  expect(original.message).toBe('ghp_example ghp_example')
  expect(original.breadcrumbs?.[0]?.message).toBe('glpat-example')
  expect(original.exception?.values?.[0]?.value).toBe('Bearer example')
})

it('handles Sentry events with optional fields missing', async () => {
  vi.stubEnv('INLINED_SOCKET_CLI_SENTRY_BUILD', 'true')
  await import('../../../src/instrument-with-sentry.mts')
  const beforeSend = sdk.init.mock.lastCall![0].beforeSend
  const bare: ErrorEvent = { type: undefined }
  expect(beforeSend(bare)).toEqual(bare)
  expect(
    beforeSend({
      ...bare,
      request: { query_string: { code: 'example-code' } },
      exception: { values: [{ type: 'Error' }] },
      breadcrumbs: [{ category: 'console' }],
    }),
  ).toEqual({
    ...bare,
    request: {},
    exception: { values: [{ type: 'Error' }] },
    breadcrumbs: [{ category: 'console' }],
  })
})

it.each([true, false])(
  'leaves Sentry disabled in the standard build (debug=%s)',
  async debug => {
    vi.stubEnv('INLINED_SOCKET_CLI_SENTRY_BUILD', '')
    vi.stubEnv('SOCKET_CLI_DEBUG', debug ? '1' : '')
    const { logger } = await import('../../../src/utils/logger.mts')
    const info = vi.spyOn(logger, 'info').mockReturnValue(logger)
    await import('../../../src/instrument-with-sentry.mts')
    expect(info).toHaveBeenCalledTimes(debug ? 1 : 0)
    if (debug) {
      expect(info).toHaveBeenCalledWith('[DEBUG] Sentry disabled explicitly.')
    }
    expect(sdk.init).not.toHaveBeenCalled()
  },
)
