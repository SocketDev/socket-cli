import { stripVTControlCharacters } from 'node:util'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({
  captureException: vi.fn(),
  dispatch: vi.fn(),
  finalizeTelemetry: vi.fn(),
  refreshNativeCompletion: vi.fn(),
  refreshNativeUpdate: vi.fn(),
  runSelfUpdateCheck: vi.fn(),
  setupTelemetryExitHandlers: vi.fn(),
  trackCliComplete: vi.fn(),
  trackCliError: vi.fn(),
  trackCliStart: vi.fn(),
}))

vi.mock('../../../src/commands.mts', () => ({
  commandsForBuild: () => ({
    wrapperFixture: { socketArgs: () => [] },
  }),
  rootAliases: {},
}))
vi.mock(
  import('../../../src/utils/meow-with-subcommands.mts'),
  async original => ({
    ...(await original()),
    meowWithSubcommands: calls.dispatch,
  }),
)
vi.mock(import('../../../src/utils/errors.mts'), async original => ({
  ...(await original()),
  captureException: calls.captureException,
}))
vi.mock('../../../src/utils/self-update.mts', () => ({
  runSelfUpdateCheck: calls.runSelfUpdateCheck,
}))
vi.mock('../../../src/utils/telemetry/integration.mts', () => ({
  finalizeTelemetry: calls.finalizeTelemetry,
  setupTelemetryExitHandlers: calls.setupTelemetryExitHandlers,
  trackCliComplete: calls.trackCliComplete,
  trackCliError: calls.trackCliError,
  trackCliStart: calls.trackCliStart,
}))
vi.mock('../../../src/commands/install/refresh-native-completion.mts', () => ({
  refreshNativeCompletion: calls.refreshNativeCompletion,
}))
vi.mock(import('../../../src/sea/update-notice.mts'), async original => ({
  ...(await original()),
  refreshNativeUpdate: calls.refreshNativeUpdate,
}))

let argv: string[]
let exitCode: typeof process.exitCode

beforeEach(() => {
  argv = process.argv
  exitCode = process.exitCode
  process.exitCode = 0
  vi.resetModules()
  vi.resetAllMocks()
  vi.stubEnv('SOCKET_SEA_BUILD', '')
})

afterEach(() => {
  process.argv = argv
  process.exitCode = exitCode
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

async function runCli(...args: string[]) {
  process.argv = ['node', 'socket', ...args]
  const exceptionListeners = process.listeners('uncaughtException')
  const rejectionListeners = process.listeners('unhandledRejection')
  const lifecycleListeners = (
    ['SIGHUP', 'SIGINT', 'SIGTERM', 'exit'] as const
  ).map(event => ({ event, original: new Set(process.listeners(event)) }))
  let exceptionHandler: NodeJS.UncaughtExceptionListener | undefined
  let rejectionHandler: NodeJS.UnhandledRejectionListener | undefined
  try {
    await import('../../../src/cli.mts')
  } finally {
    for (const { event, original } of lifecycleListeners) {
      for (const listener of process.listeners(event)) {
        if (!original.has(listener)) {
          process.removeListener(event, listener)
        }
      }
    }
    for (const listener of process.listeners('uncaughtException')) {
      if (!exceptionListeners.includes(listener)) {
        exceptionHandler ??= listener
        process.removeListener('uncaughtException', listener)
      }
    }
    for (const listener of process.listeners('unhandledRejection')) {
      if (!rejectionListeners.includes(listener)) {
        rejectionHandler ??= listener
        process.removeListener('unhandledRejection', listener)
      }
    }
  }
  return { exceptionHandler, rejectionHandler }
}

it('dispatches command arguments after the update check and records successful completion', async () => {
  await runCli('config', 'get', 'defaultOrg')
  await vi.waitFor(() => expect(calls.trackCliComplete).toHaveBeenCalledOnce())
  expect(calls.trackCliStart).toHaveBeenCalledWith(process.argv)
  expect(calls.runSelfUpdateCheck).toHaveBeenCalledBefore(calls.dispatch)
  expect(calls.dispatch).toHaveBeenCalledWith(
    expect.objectContaining({ argv: ['config', 'get', 'defaultOrg'] }),
    { aliases: {} },
  )
  expect(calls.trackCliError).not.toHaveBeenCalled()
})

it.each([
  ['input', 'Invalid input'],
  ['authentication', 'Authentication error'],
  ['unexpected', 'Unexpected error'],
  ['non-error', 'Unexpected error with no details'],
] as const)('reports %s failures as JSON', async (kind, message) => {
  const { AuthError, InputError } = await import(
    '../../../src/utils/errors.mts'
  )
  const errors = {
    input: new InputError('invalid value', 'supply a supported value'),
    authentication: new AuthError('sign in first'),
    unexpected: new Error('unavailable'),
    'non-error': 'unknown failure',
  }
  const { logger } = await import('../../../src/utils/logger.mts')
  const log = vi.spyOn(logger, 'log').mockReturnValue(logger)
  calls.dispatch.mockRejectedValueOnce(errors[kind])
  await runCli('config', '--json')
  await vi.waitFor(() =>
    expect(calls.captureException).toHaveBeenCalledWith(errors[kind]),
  )
  expect(JSON.parse(String(log.mock.lastCall?.[0]))).toMatchObject({
    ok: false,
    message,
  })
  expect(calls.trackCliError).toHaveBeenCalledWith(
    process.argv,
    expect.any(Number),
    errors[kind],
    1,
  )
  expect(calls.trackCliComplete).not.toHaveBeenCalled()
})

it('prints text when a wrapper owns the JSON argument', async () => {
  const { InputError } = await import('../../../src/utils/errors.mts')
  const { logger } = await import('../../../src/utils/logger.mts')
  const fail = vi.spyOn(logger, 'fail').mockReturnValue(logger)
  const log = vi.spyOn(logger, 'log').mockReturnValue(logger)
  vi.spyOn(logger, 'error').mockReturnValue(logger)
  calls.dispatch.mockRejectedValueOnce(
    new InputError('wrapper failed', 'details'),
  )
  await runCli('wrapperFixture', '--', '--json')
  await vi.waitFor(() => expect(fail).toHaveBeenCalledOnce())
  expect(stripVTControlCharacters(String(fail.mock.lastCall?.[0]))).toContain(
    'wrapper failed',
  )
  expect(log).not.toHaveBeenCalled()
})

it('runs a native refresh without dispatching a user command', async () => {
  vi.stubEnv('SOCKET_SEA_BUILD', 'true')
  const { nativeUpdateCheckArg } = await import(
    '../../../src/sea/update-notice.mts'
  )
  await runCli(nativeUpdateCheckArg)
  expect(calls.refreshNativeUpdate).toHaveBeenCalledOnce()
  expect(calls.dispatch).not.toHaveBeenCalled()
  expect(calls.trackCliStart).not.toHaveBeenCalled()
})

it.each([
  ['refresh', true],
  ['unknown', false],
] as const)('routes the %s native completion mode', async (mode, valid) => {
  vi.stubEnv('SOCKET_SEA_BUILD', 'true')
  const { nativeCompletionRefreshArg } = await import(
    '../../../src/paths/completion.mts'
  )
  await runCli(nativeCompletionRefreshArg, mode)
  if (valid) {
    expect(calls.refreshNativeCompletion).toHaveBeenCalledExactlyOnceWith(mode)
  } else {
    expect(calls.refreshNativeCompletion).not.toHaveBeenCalled()
  }
  expect(calls.dispatch).not.toHaveBeenCalled()
})

it.each(['exception', 'rejection'])(
  'reports a fatal %s before finalizing telemetry and exiting',
  async kind => {
    const { exceptionHandler, rejectionHandler } = await runCli(
      'config',
      'list',
    )
    await vi.waitFor(() =>
      expect(calls.trackCliComplete).toHaveBeenCalledOnce(),
    )
    const fatal = new Error('fatal fixture')
    const stopped = new Error('exit intercepted')
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw stopped
    })
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {})
    if (kind === 'exception') {
      if (!exceptionHandler) {
        throw new Error('Missing CLI exception handler')
      }
      await expect(exceptionHandler(fatal, 'uncaughtException')).rejects.toBe(
        stopped,
      )
      expect(stderr).toHaveBeenCalledWith('Uncaught exception:', fatal)
    } else {
      if (!rejectionHandler) {
        throw new Error('Missing CLI rejection handler')
      }
      const promise = Promise.resolve()
      await expect(rejectionHandler('fatal fixture', promise)).rejects.toBe(
        stopped,
      )
      expect(stderr).toHaveBeenCalledWith(
        'Unhandled rejection at:',
        promise,
        'reason:',
        'fatal fixture',
      )
    }
    expect(calls.trackCliError).toHaveBeenCalledWith(
      process.argv,
      expect.any(Number),
      expect.objectContaining({ message: fatal.message }),
      1,
    )
    expect(calls.trackCliError).toHaveBeenCalledBefore(calls.finalizeTelemetry)
    expect(calls.finalizeTelemetry).toHaveBeenCalledBefore(exit)
    expect(exit).toHaveBeenCalledWith(1)
  },
)

it('uses the interrupted CI status when a command completes after cancellation', async () => {
  calls.dispatch.mockImplementationOnce(async () => {
    const { default: constants } = await import('../../../src/constants.mts')
    const { setCiExitCodePolicy } = await import(
      '../../../src/utils/ci-exit-code.mts'
    )
    setCiExitCodePolicy({ disableBlocking: false })
    constants.abortController.abort()
  })

  await runCli('ci')
  await vi.waitFor(() => expect(calls.trackCliComplete).toHaveBeenCalledOnce())
  expect(calls.trackCliComplete).toHaveBeenCalledWith(
    process.argv,
    expect.any(Number),
    130,
  )
})

it('reports a startup failure and flushes telemetry before exiting', async () => {
  const failure = new Error('update check failed during startup')
  calls.runSelfUpdateCheck.mockRejectedValueOnce(failure)
  const stderr = vi.spyOn(console, 'error').mockImplementation(() => {})
  const exit = vi.spyOn(process, 'exit').mockReturnValue(undefined as never)

  await runCli('config', 'list')
  await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1))
  expect(stderr).toHaveBeenCalledWith('Fatal error:', failure)
  expect(calls.dispatch).not.toHaveBeenCalled()
  expect(calls.trackCliError).toHaveBeenCalledWith(
    process.argv,
    expect.any(Number),
    failure,
    1,
  )
  expect(calls.trackCliError).toHaveBeenCalledBefore(calls.finalizeTelemetry)
  expect(calls.finalizeTelemetry).toHaveBeenCalledBefore(exit)
})
