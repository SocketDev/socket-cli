import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { constantsMock, loggerMock, runtimeMock, spinnerMock } = vi.hoisted(
  () => {
    const spinner = {
      isSpinning: false,
      start: vi.fn(),
      stop: vi.fn(),
    }
    const env = { SOCKET_CLI_DEBUG: true }
    return {
      constantsMock: { ENV: env, spinner },
      loggerMock: {
        dir: vi.fn(),
        fail: vi.fn(),
        info: vi.fn(),
      },
      runtimeMock: { ENV: { DEBUG: false, SOCKET_CLI_DEBUG: true } },
      spinnerMock: spinner,
    }
  },
)

vi.mock('../../../../src/constants/runtime.mts', () => ({
  default: runtimeMock,
}))
vi.mock('../../../../src/constants.mts', () => ({ default: constantsMock }))
vi.mock('../../../../src/utils/logger.mts', () => ({ logger: loggerMock }))

import {
  debugApiRequest,
  debugApiResponse,
  debugConfig,
  debugDir,
  debugFileOp,
  debugFn,
  debugGit,
  debugLog,
  debugScan,
  isDebug,
} from '../../../../src/utils/debug.mts'

const originalDebug = process.env['DEBUG']

beforeEach(() => {
  vi.clearAllMocks()
  process.env['DEBUG'] = ''
  constantsMock.ENV.SOCKET_CLI_DEBUG = true
  runtimeMock.ENV.DEBUG = false
  runtimeMock.ENV.SOCKET_CLI_DEBUG = true
  spinnerMock.isSpinning = false
})

afterEach(() => {
  if (originalDebug === undefined) {
    delete process.env['DEBUG']
  } else {
    process.env['DEBUG'] = originalDebug
  }
})

describe('namespace-based CLI debug output', () => {
  it('matches a request only when all its excluded namespaces are disabled', () => {
    process.env['DEBUG'] = 'socket:api'
    expect(isDebug('*')).toBe(true)
    expect(isDebug('socket:api,-socket:network')).toBe(true)
    expect(isDebug('-socket:api')).toBe(false)
  })

  it('matches wildcard namespaces while honoring exclusions', () => {
    process.env['DEBUG'] = 'socket:*,-socket:secret'

    expect(isDebug('socket:api')).toBe(true)
    expect(isDebug('socket:secret')).toBe(false)
    expect(isDebug('other')).toBe(false)
  })

  it('gates isDebug on Socket CLI mode while low-level namespaces honor DEBUG', () => {
    runtimeMock.ENV.SOCKET_CLI_DEBUG = false
    process.env['DEBUG'] = '*'

    expect(isDebug()).toBe(false)
    expect(isDebug('notice')).toBe(false)
    debugFn('notice', 'explicit namespace')
    debugLog('notice', 'explicit namespace')
    debugDir('notice', { explicit: true })

    expect(loggerMock.info).toHaveBeenCalledTimes(2)
    expect(loggerMock.dir).toHaveBeenCalledWith(
      { explicit: true },
      expect.any(Object),
    )
  })

  it('uses Socket CLI default debug namespaces when DEBUG is unset', () => {
    runtimeMock.ENV.DEBUG = false
    runtimeMock.ENV.SOCKET_CLI_DEBUG = true

    expect(isDebug('error')).toBe(true)
    expect(isDebug('notice')).toBe(true)
    expect(isDebug('silly')).toBe(false)
  })

  it('does not write directory output for a disabled namespace', () => {
    process.env['DEBUG'] = 'api:*'
    debugDir('git', { branch: 'main' })
    expect(loggerMock.dir).not.toHaveBeenCalled()
  })

  it('stops and resumes an active spinner around directory output', () => {
    process.env['DEBUG'] = 'git'
    const value = { branch: 'main' }
    const inspectOptions = { depth: 2 }
    spinnerMock.isSpinning = true

    debugDir({ namespaces: 'git', spinner: spinnerMock }, value, inspectOptions)

    expect(spinnerMock.stop).toHaveBeenCalledOnce()
    expect(loggerMock.dir).toHaveBeenCalledWith(value, inspectOptions)
    expect(spinnerMock.start).toHaveBeenCalledOnce()
  })

  it('prefixes each line and preserves extra debug arguments', () => {
    debugFn('notice', 'first line\nsecond line', { branch: 'main' })

    expect(loggerMock.info).toHaveBeenCalledOnce()
    const [message, details] = loggerMock.info.mock.calls[0]!
    expect(message).toMatch(/^\[DEBUG\] .*first line\n\[DEBUG\] second line$/)
    expect(details).toEqual({ branch: 'main' })
  })

  it('uses an object method name without the V8 Object prefix', () => {
    const message = 'inspecting branch'
    function logBranch() {
      debugFn('notice', message)
    }
    const branch = {
      inspectBranch() {
        logBranch()
      },
    }
    branch.inspectBranch()
    expect(loggerMock.info).toHaveBeenCalledWith(
      expect.stringMatching(/\[DEBUG\] inspectBranch [▸>] inspecting branch/u),
    )
  })

  it('formats non-string debug values with Node inspect options', () => {
    debugLog('notice', 'branch=%s changed=%d', 'main', 2)
    expect(loggerMock.info).toHaveBeenCalledWith('branch=main changed=2')
  })

  it('logs successful file and Git operations at the silly namespace', () => {
    process.env['DEBUG'] = 'silly'

    debugFileOp('write', '/repo/socket.json')
    debugGit('status', true)

    expect(
      loggerMock.info.mock.calls.map(([message]) => String(message)),
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining('File write: /repo/socket.json'),
        expect.stringContaining('Git status'),
      ]),
    )
  })

  it('reads Node inspect options from DEBUG_* settings when the module loads', async () => {
    const previous = Object.fromEntries(
      [
        'DEBUG',
        'DEBUG_SHOW_HIDDEN',
        'DEBUG_COLORS',
        'DEBUG_COMPACT',
        'DEBUG_DEPTH',
        'TERM',
      ].map(key => [key, process.env[key]]),
    )
    process.env['DEBUG'] = ''
    process.env['DEBUG_SHOW_HIDDEN'] = 'yes'
    process.env['DEBUG_COLORS'] = 'off'
    process.env['DEBUG_COMPACT'] = 'null'
    process.env['DEBUG_DEPTH'] = '2'
    process.env['TERM'] = 'linux'
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })

    try {
      vi.resetModules()
      const freshDebug = await import('../../../../src/utils/debug.mts')
      freshDebug.debugDir('notice', { nested: { value: true } })
      freshDebug.debugFn('notice', 'plain terminal output')

      expect(loggerMock.dir).toHaveBeenCalledWith(
        { nested: { value: true } },
        { showHidden: true, colors: false, compact: null, depth: 2 },
      )
      expect(loggerMock.info.mock.calls.at(-1)?.[0]).toContain(
        '> plain terminal output',
      )
    } finally {
      Object.defineProperty(process, 'platform', platform)
      for (const [key, value] of Object.entries(previous)) {
        if (typeof value === 'string') {
          process.env[key] = value
        } else {
          delete process.env[key]
        }
      }
      vi.resetModules()
    }
  })
})

describe('structured API and command debug events', () => {
  it('logs API request and success details only in debug mode', () => {
    constantsMock.ENV.SOCKET_CLI_DEBUG = false
    debugApiRequest('GET', '/api/scans')
    debugApiResponse('GET', '/api/scans', 200)
    expect(loggerMock.info).not.toHaveBeenCalled()

    constantsMock.ENV.SOCKET_CLI_DEBUG = true
    debugApiRequest('GET', '/api/scans', 1500)
    debugApiResponse('GET', '/api/scans', 200, undefined, 42)
    expect(loggerMock.info).toHaveBeenCalledTimes(2)
    expect(loggerMock.info.mock.calls[0]?.[0]).toContain('(timeout: 1500ms)')
    expect(loggerMock.info.mock.calls[1]?.[0]).toContain('HTTP 200 (42ms)')
  })

  it('logs API errors and response headers', () => {
    debugApiResponse('POST', '/api/scans', 500, new Error('offline'), 12, {
      'retry-after': '2',
    })

    expect(loggerMock.fail.mock.calls[0]?.[0]).toContain('request error')
    expect(loggerMock.fail.mock.calls[0]?.[0]).toContain('offline (12ms)')
    expect(loggerMock.info.mock.calls[0]?.[0]).toContain('"retry-after": "2"')
  })

  it('includes headers on unsuccessful HTTP responses without a transport error', () => {
    debugApiResponse('GET', '/api/scans', 503, undefined, 18, {
      'retry-after': '3',
    })

    expect(loggerMock.info.mock.calls[0]?.[0]).toContain('HTTP 503 (18ms)')
    expect(loggerMock.info.mock.calls[1]?.[0]).toContain('"retry-after": "3"')
  })

  it('reports scan, config, git and file operation events on their matching paths', () => {
    process.env['DEBUG'] = 'silly,notice,warn,error'

    debugScan('start', 3)
    debugScan('progress', 2)
    debugScan('complete')
    debugScan('error', undefined, { reason: 'offline' })
    debugConfig('socket.json', true)
    debugConfig('socket.json', false)
    debugConfig('socket.json', false, new Error('invalid'))
    debugGit('push origin', true)
    debugGit('status', false, { code: 1 })
    debugFileOp('read', '/repo/socket.json', new Error('missing'))

    expect(loggerMock.dir).toHaveBeenCalledWith(
      { phase: 'scan_error', details: { reason: 'offline' } },
      expect.any(Object),
    )
    expect(loggerMock.dir).toHaveBeenCalledWith(
      { source: 'socket.json', error: 'invalid' },
      expect.any(Object),
    )
    expect(loggerMock.dir).toHaveBeenCalledWith(
      { git_op: 'status', code: 1 },
      expect.any(Object),
    )
    expect(loggerMock.dir).toHaveBeenCalledWith(
      { operation: 'read', filepath: '/repo/socket.json', error: 'missing' },
      expect.any(Object),
    )
    expect(
      loggerMock.info.mock.calls.some(([message]) =>
        String(message).includes('Scan complete'),
      ),
    ).toBe(true)
  })

  it('logs successful commits even when no debug namespaces are configured', () => {
    debugGit('commit', true)

    expect(loggerMock.info).toHaveBeenCalledOnce()
    expect(loggerMock.info.mock.calls[0]?.[0]).toMatch(/Git commit succeeded/)
  })
})
