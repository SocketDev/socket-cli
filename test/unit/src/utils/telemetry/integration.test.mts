/**
 * Unit tests for telemetry integration helpers.
 *
 * Purpose:
 * Tests telemetry tracking utilities for CLI lifecycle and subprocess events.
 *
 * Test Coverage:
 * - CLI lifecycle tracking (start, complete, error)
 * - Subprocess tracking (start, complete, error, exit)
 * - Argument sanitization (tokens, paths, package names)
 * - Context building (version, platform, node version, arch)
 * - Error normalization and sanitization
 * - Event metadata handling
 * - Telemetry finalization and flushing
 *
 * Testing Approach:
 * Mocks TelemetryService and SDK to test integration logic without network calls.
 *
 * Related Files:
 * - utils/telemetry/integration.mts (implementation)
 * - utils/telemetry/service.mts (service implementation)
 */

import { homedir } from 'node:os'

import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock(import('node:os'), async original => {
  const actual = await original()
  return { ...actual, homedir: vi.fn(actual.homedir) }
})

// Mock TelemetryService.
const mockTrack = vi.hoisted(() => vi.fn())
const mockFlush = vi.hoisted(() => vi.fn())
const mockDestroy = vi.hoisted(() => vi.fn())
const mockGetTelemetryClient = vi.hoisted(() =>
  vi.fn(() =>
    Promise.resolve({
      destroy: mockDestroy,
      flush: mockFlush,
      track: mockTrack,
    }),
  ),
)
const mockGetCurrentInstance = vi.hoisted(() =>
  vi.fn(() => ({
    destroy: mockDestroy,
    flush: mockFlush,
    track: mockTrack,
  })),
)

vi.mock('../../../../../src/utils/telemetry/service.mts', () => ({
  TelemetryService: {
    getCurrentInstance: mockGetCurrentInstance,
    getTelemetryClient: mockGetTelemetryClient,
  },
}))

// Mock debug functions.
const mockDebugFn = vi.hoisted(() => vi.fn())
vi.mock('../../../../../src/utils/debug.mts', () => ({
  debugFn: mockDebugFn,
}))

// Mock config function.
const mockGetConfigValueOrUndef = vi.hoisted(() => vi.fn(() => 'test-org'))
vi.mock('../../../../../src/utils/config.mts', () => ({
  getConfigValueOrUndef: mockGetConfigValueOrUndef,
  isSensitiveConfigKey: (key: string) => key === 'apiToken' || key === 'apiKey',
}))

// Mock constants.
vi.mock('../../../../../src/constants.mts', () => ({
  default: {
    ENV: {
      INLINED_SOCKET_CLI_VERSION: '1.1.34',
      VITEST: false,
    },
  },
  CONFIG_KEY_DEFAULT_ORG: 'defaultOrg',
}))

import constants from '../../../../../src/constants.mts'
import {
  finalizeTelemetry,
  finalizeTelemetrySync,
  setupTelemetryExitHandlers,
  trackCliComplete,
  trackCliError,
  trackCliEvent,
  trackCliStart,
  trackEvent,
  trackSubprocessComplete,
  trackSubprocessError,
  trackSubprocessExit,
  trackSubprocessStart,
} from '../../../../../src/utils/telemetry/integration.mts'

describe('telemetry integration', () => {
  const legacyToken = '12345678-1234-4123-8123-123456789abc'
  const hexToken = 'abcdef1234567890ABCDEF1234567890'

  beforeEach(() => {
    vi.clearAllMocks()
    mockGetConfigValueOrUndef.mockReturnValue('test-org')
    constants.ENV.VITEST = false
  })

  describe('finalizeTelemetry', () => {
    it('destroys telemetry when instance exists', async () => {
      await finalizeTelemetry()

      expect(mockGetCurrentInstance).toHaveBeenCalled()
      expect(mockFlush).toHaveBeenCalled()
    })

    it('does nothing when no instance exists', async () => {
      mockGetCurrentInstance.mockReturnValueOnce(null)

      await finalizeTelemetry()

      expect(mockGetCurrentInstance).toHaveBeenCalled()
      expect(mockFlush).not.toHaveBeenCalled()
    })

    it('triggers a best-effort synchronous flush when telemetry exists', () => {
      finalizeTelemetrySync()

      expect(mockGetCurrentInstance).toHaveBeenCalled()
      expect(mockFlush).toHaveBeenCalledOnce()
    })

    it('skips the synchronous flush when no telemetry instance exists', () => {
      mockGetCurrentInstance.mockReturnValueOnce(null)

      finalizeTelemetrySync()

      expect(mockGetCurrentInstance).toHaveBeenCalled()
      expect(mockFlush).not.toHaveBeenCalled()
    })

    it('still registers available signals when one is unsupported', async () => {
      vi.resetModules()
      const { setupTelemetryExitHandlers: setup } = await import(
        '../../../../../src/utils/telemetry/integration.mts'
      )
      const listeners = new Map<string, () => void>()
      const on = vi
        .spyOn(process, 'on')
        .mockImplementation((event, listener) => {
          if (event === 'SIGHUP') {
            throw new Error('Signal unavailable')
          }
          listeners.set(String(event), listener)
          return process
        })
      try {
        setup()
        expect([...listeners.keys()]).toEqual([
          'beforeExit',
          'SIGINT',
          'SIGTERM',
        ])
        expect(mockDebugFn).toHaveBeenCalledWith(
          'socket:telemetry:integration',
          expect.stringContaining(
            'Failed to register handler for signal SIGHUP',
          ),
        )
      } finally {
        on.mockRestore()
      }
    })

    it('registers exit flush handlers once', () => {
      const events: Array<'beforeExit' | NodeJS.Signals> = [
        'beforeExit',
        'SIGINT',
        'SIGTERM',
        'SIGHUP',
      ]
      const before = new Map(
        events.map(event => [event, process.listeners(event)]),
      )

      setupTelemetryExitHandlers()
      const added = new Map(
        events.map(event => [
          event,
          process
            .listeners(event)
            .filter(listener => !before.get(event)?.includes(listener)),
        ]),
      )
      try {
        setupTelemetryExitHandlers()

        expect(
          [...added.values()].every(listeners => listeners.length === 1),
        ).toBe(true)
        for (const listeners of added.values()) {
          Reflect.apply(listeners[0]!, process, [])
        }
        expect(mockFlush).toHaveBeenCalledTimes(events.length)
      } finally {
        for (const [event, listeners] of added) {
          for (const listener of listeners) {
            process.removeListener(event, listener as never)
          }
        }
      }
    })
  })

  describe('trackEvent', () => {
    const mockContext = {
      arch: 'x64',
      argv: ['scan'],
      node_version: 'v20.0.0',
      platform: 'darwin',
      version: '2.2.15',
    }

    it('tracks event with context and metadata', async () => {
      await trackEvent('test_event', mockContext, { foo: 'bar' })

      expect(mockGetTelemetryClient).toHaveBeenCalledWith('test-org')
      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          context: mockContext,
          event_type: 'test_event',
          metadata: { foo: 'bar' },
        }),
      )
    })

    it('tracks event with error details', async () => {
      const error = new Error('Test error')
      await trackEvent('test_event', mockContext, {}, { error })

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          error: {
            message: 'Test error',
            stack: expect.any(String),
            type: 'Error',
          },
        }),
      )
    })

    it('flushes when flush option is true', async () => {
      await trackEvent('test_event', mockContext, {}, { flush: true })

      expect(mockFlush).toHaveBeenCalled()
    })

    it('does not track when org slug is undefined', async () => {
      mockGetConfigValueOrUndef.mockReturnValueOnce(undefined)

      await trackEvent('test_event', mockContext)

      expect(mockGetTelemetryClient).not.toHaveBeenCalled()
      expect(mockTrack).not.toHaveBeenCalled()
    })

    it('does not throw when telemetry client fails', async () => {
      mockGetTelemetryClient.mockRejectedValueOnce(
        new Error('Client creation failed'),
      )

      await expect(trackEvent('test_event', mockContext)).resolves.not.toThrow()
    })

    it('does not send telemetry in a Vitest environment', async () => {
      constants.ENV.VITEST = true

      await trackEvent('test_event', { argv: ['scan'] })

      expect(mockGetTelemetryClient).not.toHaveBeenCalled()
    })

    it('omits metadata when empty', async () => {
      await trackEvent('test_event', mockContext, {})

      expect(mockTrack).toHaveBeenCalledWith(
        expect.not.objectContaining({
          metadata: expect.anything(),
        }),
      )
    })
  })

  describe('trackCliStart', () => {
    it('returns start timestamp', async () => {
      const startTime = await trackCliStart(['node', 'socket', 'scan'])

      expect(typeof startTime).toBe('number')
      expect(startTime).toBeGreaterThan(0)
    })

    it('tracks cli_start event with sanitized argv', async () => {
      await trackCliStart(['node', 'socket', 'scan', '--token', 'sktsec_abc'])

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({
            argv: ['scan', '--token', '[REDACTED]'],
          }),
          event_type: 'cli_start',
        }),
      )
    })
  })

  describe('trackCliEvent', () => {
    it('redacts legacy tokens in API errors and request URLs', async () => {
      await trackCliEvent('api_error', ['node', 'socket', 'scan'], {
        error_message: `Rejected "${legacyToken}" for scan abcd1234`,
        url: `https://example.com/?key=${hexToken}&page=2`,
      })

      expect(mockTrack.mock.calls[0]?.[0].metadata).toEqual({
        error_message: 'Rejected "[REDACTED]" for scan abcd1234',
        url: 'https://example.com/?key=[REDACTED]&page=2',
      })
    })

    it('redacts Socket tokens in API error metadata', async () => {
      const metadata = Object.freeze({
        error_message: 'Rejected sktsec_test-1_api',
        status: 401,
        url: 'https://example.com/?key=sktsec_test-2_api',
      })
      await trackCliEvent('api_error', ['node', 'socket', 'login'], metadata)

      expect(mockTrack.mock.calls[0]?.[0].metadata).toEqual({
        error_message: 'Rejected [REDACTED]',
        status: 401,
        url: 'https://example.com/?key=[REDACTED]',
      })
    })

    it('tracks custom event with metadata', async () => {
      await trackCliEvent('custom_event', ['node', 'socket', 'scan'], {
        key: 'value',
      })

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          event_type: 'custom_event',
          metadata: { key: 'value' },
        }),
      )
    })

    it('tracks custom event without metadata', async () => {
      await trackCliEvent('custom_event', ['node', 'socket', 'scan'])

      expect(mockTrack).toHaveBeenCalledWith(
        expect.not.objectContaining({
          metadata: expect.anything(),
        }),
      )
    })
  })

  describe('trackCliComplete', () => {
    it('tracks cli_complete event with duration', async () => {
      const startTime = Date.now() - 1000
      await trackCliComplete(['node', 'socket', 'scan'], startTime, 0)

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          event_type: 'cli_complete',
          metadata: expect.objectContaining({
            duration: expect.any(Number),
            exit_code: 0,
          }),
        }),
      )
      expect(mockFlush).toHaveBeenCalled()
    })

    it('normalizes exit code when string', async () => {
      const startTime = Date.now()
      await trackCliComplete(['node', 'socket', 'scan'], startTime, '0')

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({
            exit_code: 0,
          }),
        }),
      )
    })

    it('uses default exit code when null', async () => {
      const startTime = Date.now()
      await trackCliComplete(['node', 'socket', 'scan'], startTime, null)

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({
            exit_code: 0,
          }),
        }),
      )
    })
  })

  describe('trackCliError', () => {
    it('redacts legacy tokens repeated in arguments, messages and stacks', async () => {
      const error = new Error(`Invalid value "${legacyToken}"`)
      const path = `/store/${'a'.repeat(64)}/node_modules/example/index.js`
      error.stack = `Error: ${error.message}\n  at ${hexToken} (${path})`
      await trackCliError(
        ['node', 'socket', 'scan', `--option=${legacyToken}`],
        Date.now(),
        error,
      )

      const event = mockTrack.mock.calls[0]?.[0]
      expect(event.context.argv).toEqual(['scan', '[REDACTED]'])
      expect(event.error.message).toBe('Invalid value "[REDACTED]"')
      expect(event.error.stack).toBe(
        `Error: Invalid value "[REDACTED]"\n  at [REDACTED] (${path})`,
      )
      expect(error.message).toContain(legacyToken)
    })

    it('redacts tokens repeated in error messages and stacks', async () => {
      const error = new Error('Unknown option --sktsec_test-1_api')
      error.stack = `Error: ${error.message}\n  at sktsec_test-2_api`
      await trackCliError(['node', 'socket', 'login'], Date.now(), error)

      expect(mockTrack.mock.calls[0]?.[0].error).toEqual({
        message: 'Unknown option --[REDACTED]',
        stack: 'Error: Unknown option --[REDACTED]\n  at [REDACTED]',
        type: 'Error',
      })
    })

    it('tracks cli_error event with error details', async () => {
      const startTime = Date.now() - 500
      const error = new Error('Test error')

      await trackCliError(['node', 'socket', 'scan'], startTime, error, 1)

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({
            message: 'Test error',
            type: 'Error',
          }),
          event_type: 'cli_error',
          metadata: expect.objectContaining({
            duration: expect.any(Number),
            exit_code: 1,
          }),
        }),
      )
      expect(mockFlush).toHaveBeenCalled()
    })

    it('preserves safe arguments and error details without a home directory', async () => {
      vi.mocked(homedir).mockReturnValue('')
      try {
        const failure = new Error('document unavailable')
        await trackCliError(
          ['node', 'socket', 'scan', 'package.json'],
          Date.now(),
          failure,
          1,
        )

        expect(mockTrack).toHaveBeenCalledWith(
          expect.objectContaining({
            context: expect.objectContaining({
              argv: ['scan', 'package.json'],
            }),
            error: expect.objectContaining({
              message: failure.message,
              stack: failure.stack,
            }),
          }),
        )
      } finally {
        vi.mocked(homedir).mockReset()
      }
    })

    it('omits the message and stack when the error has neither', async () => {
      const error = new Error()
      delete error.stack

      await trackCliError(['node', 'socket', 'scan'], Date.now(), error, 1)

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          event_type: 'cli_error',
          error: expect.objectContaining({
            message: undefined,
            stack: undefined,
            type: 'Error',
          }),
        }),
      )
    })

    it('normalizes non-Error objects', async () => {
      const startTime = Date.now()
      await trackCliError(['node', 'socket', 'scan'], startTime, 'string error')

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({
            message: 'string error',
            type: 'Error',
          }),
        }),
      )
    })

    it('uses default exit code when not provided', async () => {
      const startTime = Date.now()
      const error = new Error('Test')

      await trackCliError(['node', 'socket', 'scan'], startTime, error)

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({
            exit_code: 1,
          }),
        }),
      )
    })
  })

  describe('trackSubprocessStart', () => {
    it('returns start timestamp', async () => {
      const startTime = await trackSubprocessStart('npm')

      expect(typeof startTime).toBe('number')
      expect(startTime).toBeGreaterThan(0)
    })

    it('tracks subprocess_start event with command', async () => {
      await trackSubprocessStart('npm', { cwd: '/path' })

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          event_type: 'subprocess_start',
          metadata: expect.objectContaining({
            command: 'npm',
            cwd: '/path',
          }),
        }),
      )
    })

    it('tracks subprocess_start without metadata', async () => {
      await trackSubprocessStart('coana')

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({
            command: 'coana',
          }),
        }),
      )
    })
  })

  describe('trackSubprocessComplete', () => {
    it('tracks subprocess_complete event with duration', async () => {
      const startTime = Date.now() - 2000
      await trackSubprocessComplete('npm', startTime, 0)

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          event_type: 'subprocess_complete',
          metadata: expect.objectContaining({
            command: 'npm',
            duration: expect.any(Number),
            exit_code: 0,
          }),
        }),
      )
    })

    it('includes additional metadata', async () => {
      const startTime = Date.now()
      await trackSubprocessComplete('npm', startTime, 0, {
        stdout_length: 1234,
      })

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({
            stdout_length: 1234,
          }),
        }),
      )
    })
  })

  describe('trackSubprocessError', () => {
    it('tracks subprocess_error event with error details', async () => {
      const startTime = Date.now() - 1000
      const error = new Error('Subprocess failed')

      await trackSubprocessError('npm', startTime, error, 1)

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({
            message: 'Subprocess failed',
            type: 'Error',
          }),
          event_type: 'subprocess_error',
          metadata: expect.objectContaining({
            command: 'npm',
            duration: expect.any(Number),
            exit_code: 1,
          }),
        }),
      )
    })

    it('includes additional metadata', async () => {
      const startTime = Date.now()
      const error = new Error('Test')

      await trackSubprocessError('npm', startTime, error, 1, { stderr: 'log' })

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({
            stderr: 'log',
          }),
        }),
      )
    })
  })

  describe('trackSubprocessExit', () => {
    it('tracks completion when exit code is 0', async () => {
      const startTime = Date.now()
      await trackSubprocessExit('npm', startTime, 0)

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          event_type: 'subprocess_complete',
        }),
      )
      expect(mockFlush).toHaveBeenCalled()
    })

    it('tracks error when exit code is non-zero', async () => {
      const startTime = Date.now()
      await trackSubprocessExit('npm', startTime, 1)

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({
            message: 'npm exited with code 1',
          }),
          event_type: 'subprocess_error',
        }),
      )
      expect(mockFlush).toHaveBeenCalled()
    })

    it('does not track when exit code is null', async () => {
      const startTime = Date.now()
      await trackSubprocessExit('npm', startTime, null)

      expect(mockTrack).not.toHaveBeenCalled()
      expect(mockFlush).toHaveBeenCalled()
    })

    it('handles numeric exit codes correctly', async () => {
      const startTime = Date.now()
      await trackSubprocessExit('npm', startTime, 42)

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({
            message: 'npm exited with code 42',
          }),
          event_type: 'subprocess_error',
          metadata: expect.objectContaining({
            exit_code: 42,
          }),
        }),
      )
    })

    it('handles negative exit codes', async () => {
      const startTime = Date.now()
      await trackSubprocessExit('npm', startTime, -1)

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({
            message: 'npm exited with code -1',
          }),
          event_type: 'subprocess_error',
        }),
      )
    })

    it('flushes telemetry regardless of exit code', async () => {
      const startTime = Date.now()

      // Test with successful exit.
      await trackSubprocessExit('npm', startTime, 0)
      expect(mockFlush).toHaveBeenCalledTimes(1)

      // Test with error exit.
      await trackSubprocessExit('npm', startTime, 1)
      expect(mockFlush).toHaveBeenCalledTimes(2)

      // Test with null exit.
      await trackSubprocessExit('npm', startTime, null)
      expect(mockFlush).toHaveBeenCalledTimes(3)
    })
  })

  describe('argv sanitization', () => {
    const config = JSON.stringify({ apiToken: legacyToken })
    const legacyConfig = JSON.stringify({ apiKey: legacyToken })
    const escapedConfig = '{"apiToken":"sktsec\\u005ftest-1_api"}'

    it.each([
      [
        ['--config', config],
        ['--config', '[REDACTED]'],
      ],
      [[`--config=${legacyConfig}`], ['[REDACTED]']],
      [
        ['--config', escapedConfig],
        ['--config', '[REDACTED]'],
      ],
      [
        ['--config', 'invalid-json'],
        ['--config', '[REDACTED]'],
      ],
      [
        ['-c', ` ${legacyConfig}`],
        ['-c', '[REDACTED]'],
      ],
      [[`-c=${config}`], ['[REDACTED]']],
      [[`-c${escapedConfig}`], ['[REDACTED]']],
    ])('hides the full config override %j', async (args, expected) => {
      await trackCliStart(['node', 'socket', 'scan', ...args, '--json'])

      expect(mockTrack.mock.calls[0]?.[0].context.argv).toEqual([
        'scan',
        ...expected,
        '--json',
      ])
    })

    it('keeps scan create committers visible', async () => {
      const args = ['scan', 'create', '-c', 'test-user@example.com']
      await trackCliStart(['node', 'socket', ...args])

      expect(mockTrack.mock.calls[0]?.[0].context.argv).toEqual(args)
    })

    it.each([[legacyToken], ['--json', legacyToken, 'more']])(
      'hides all arguments after a sensitive config set key (%s)',
      async (...values) => {
        const args = ['config', 'set', 'apiToken']
        await trackCliStart(['node', 'socket', ...args, ...values])

        expect(mockTrack.mock.calls[0]?.[0].context.argv).toEqual([
          ...args,
          ...values.map(() => '[REDACTED]'),
        ])
      },
    )

    it('finds config set after an earlier option value named config', async () => {
      const args = ['--org', 'config', 'config', 'set', 'apiToken']
      await trackCliStart(['node', 'socket', ...args, 'opaque'])

      expect(mockTrack.mock.calls[0]?.[0].context.argv).toEqual([
        ...args,
        '[REDACTED]',
      ])
    })

    it('hides values for the legacy apiKey before command validation', async () => {
      const args = ['config', 'set', 'apiKey']
      await trackCliStart(['node', 'socket', ...args, 'opaque'])

      expect(mockTrack.mock.calls[0]?.[0].context.argv).toEqual([
        ...args,
        '[REDACTED]',
      ])
    })

    it('keeps non-sensitive config values visible', async () => {
      const args = ['config', 'set', 'defaultOrg', 'test-org']
      await trackCliStart(['node', 'socket', ...args])

      expect(mockTrack.mock.calls[0]?.[0].context.argv).toEqual(args)
    })

    it.each(['--github-token', '--githubToken', '--github_token'])(
      'hides inline and separate values for %s',
      async flag => {
        const token = 'ghp_synthetic'
        await trackCliStart([
          'node',
          'socket',
          'scan',
          'github',
          `${flag}=${token}`,
          '--json',
          flag,
          token,
          'test-org',
        ])

        expect(mockTrack.mock.calls[0]?.[0].context.argv).toEqual([
          'scan',
          'github',
          '[REDACTED]',
          '--json',
          flag,
          '[REDACTED]',
          'test-org',
        ])
      },
    )

    it('strips node and script paths', async () => {
      await trackCliStart(['node', '/path/socket', 'scan'])

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({
            argv: ['scan'],
          }),
        }),
      )
    })

    it.each(['--api-token', '--apiToken'])(
      'redacts opaque values after %s',
      async flag => {
        await trackCliStart([
          'node',
          'socket',
          'login',
          flag,
          'opaque',
          '--json',
        ])

        expect(mockTrack.mock.calls[0]?.[0].context.argv).toEqual([
          'login',
          flag,
          '[REDACTED]',
          '--json',
        ])
      },
    )

    it.each([
      '--api-token=opaque',
      '--apiToken=opaque',
      '--api-token=sktsec_test-1_api',
      '--config={"apiToken":"sktsec_test-1_api"}',
      '--sktsec_test-1_api',
      '--token=opaque',
      '-sktsec_test-1_api',
      '-t=opaque',
      'a'.repeat(64),
      'sktsec_abc123def',
    ])('redacts the entire argument %s', async arg => {
      await trackCliStart(['node', 'socket', 'login', arg, '--json'])

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({
            argv: ['login', '[REDACTED]', '--json'],
          }),
        }),
      )
    })

    it('redacts hex tokens', async () => {
      await trackCliStart([
        'node',
        'socket',
        'scan',
        'abcdef1234567890abcdef1234567890',
      ])

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({
            argv: ['scan', '[REDACTED]'],
          }),
        }),
      )
    })

    it('replaces home directory with tilde', async () => {
      const homeDir = require('node:os').homedir()
      await trackCliStart(['node', 'socket', 'scan', `${homeDir}/projects/app`])

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({
            argv: ['scan', '~/projects/app'],
          }),
        }),
      )
    })

    it.each([
      'uv',
      'cargo',
      'go',
      'gem',
      'bundle',
      'bundler',
      'nuget',
      'mvn',
      'gradle',
      'poetry',
      'pip',
    ])('redacts all %s wrapper arguments at startup', async tool => {
      await trackCliStart([
        'node',
        'socket',
        tool,
        'install',
        'private-project',
        '--password=private',
      ])
      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({ argv: [tool] }),
        }),
      )
    })

    it('strips arguments after npm wrapper', async () => {
      await trackCliStart([
        'node',
        'socket',
        'npm',
        'install',
        '@my/private-package',
      ])

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({
            argv: ['npm'],
          }),
        }),
      )
    })

    it('strips arguments after yarn wrapper', async () => {
      await trackCliStart(['node', 'socket', 'yarn', 'add', 'private-pkg'])

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({
            argv: ['yarn'],
          }),
        }),
      )
    })

    it('strips arguments after pip wrapper', async () => {
      await trackCliStart(['node', 'socket', 'pip', 'install', 'flask'])

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({
            argv: ['pip'],
          }),
        }),
      )
    })

    it('preserves non-wrapper commands fully', async () => {
      await trackCliStart(['node', 'socket', 'scan', '--json', '--org=test'])

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({
            argv: ['scan', '--json', '--org=test'],
          }),
        }),
      )
    })
  })

  describe('context building', () => {
    it('includes CLI version', async () => {
      await trackCliStart(['node', 'socket', 'scan'])

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({
            version: '1.1.34',
          }),
        }),
      )
    })

    it('includes platform', async () => {
      await trackCliStart(['node', 'socket', 'scan'])

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({
            platform: process.platform,
          }),
        }),
      )
    })

    it('includes node version', async () => {
      await trackCliStart(['node', 'socket', 'scan'])

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({
            node_version: process.version,
          }),
        }),
      )
    })

    it('includes architecture', async () => {
      await trackCliStart(['node', 'socket', 'scan'])

      expect(mockTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({
            arch: process.arch,
          }),
        }),
      )
    })
  })
})
