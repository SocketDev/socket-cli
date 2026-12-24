import { existsSync, promises as fs } from 'node:fs'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FLAG_DRY_RUN } from '../../../../../src/constants.mts'
import shadowPnpm from '../../../../../src/shadow/pnpm/bin.mts'
import { Spinner } from '../../../../../src/utils/spinner.mts'

// Mock fs module
vi.mock('node:fs', async importOriginal => {
  const actual = (await importOriginal()) as Record<string, any>
  return {
    ...actual,
    existsSync: vi.fn(),
    promises: {
      readFile: vi.fn(),
    },
  }
})

// Mock all dependencies with vi.hoisted for better type safety
const mockInstallPnpmLinks = vi.hoisted(() => vi.fn())
const mockSpawn = vi.hoisted(() => vi.fn())
const mockGetAlertsMapFromPurls = vi.hoisted(() => vi.fn())
const mockGetAlertsMapFromPnpmLockfile = vi.hoisted(() => vi.fn())
const mockParsePnpmLockfile = vi.hoisted(() => vi.fn())
const mockReadPnpmLockfile = vi.hoisted(() => vi.fn())
const mockLogAlertsMap = vi.hoisted(() => vi.fn())
const mockExistsSync = vi.hoisted(() => vi.fn())
const mockResolvePublicApiToken = vi.hoisted(() => vi.fn())

vi.mock('../../../../../src/utils/alerts-map.mts', () => ({
  getAlertsMapFromPnpmLockfile: mockGetAlertsMapFromPnpmLockfile,
  getAlertsMapFromPurls: mockGetAlertsMapFromPurls,
}))

vi.mock('../../../../../src/utils/pnpm.mts', () => ({
  parsePnpmLockfile: mockParsePnpmLockfile,
  readPnpmLockfile: mockReadPnpmLockfile,
}))

vi.mock('../../../../../src/utils/sdk.mts', () => ({
  resolvePublicApiToken: mockResolvePublicApiToken,
}))

vi.mock('../../../../../src/utils/socket-package-alert.mts', () => ({
  logAlertsMap: mockLogAlertsMap,
}))

vi.mock('../../../../../src/utils/shadow-links.mts', () => ({
  installPnpmLinks: mockInstallPnpmLinks,
}))

vi.mock('../../../../../src/utils/spawn.mts', () => ({
  spawn: mockSpawn,
}))

vi.mock('../../../../../src/constants.mts', async importOriginal => {
  const actual = (await importOriginal()) as Record<string, any>
  const defaultConstants = {
    ...actual.default,
    shadowBinPath: '/mock/shadow-bin',
    ENV: new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === 'SOCKET_CLI_ACCEPT_RISKS') {
            return process.env.SOCKET_CLI_ACCEPT_RISKS || ''
          }
          if (prop === 'SOCKET_CLI_VIEW_ALL_RISKS') {
            return process.env.SOCKET_CLI_VIEW_ALL_RISKS || ''
          }
          return ''
        },
      },
    ),
  }
  const internalsSymbol = actual.default.kInternalsSymbol
  Object.defineProperties(defaultConstants, {
    kInternalsSymbol: { value: internalsSymbol },
    [internalsSymbol]: { value: actual.default[internalsSymbol] },
  })
  return {
    ...actual,
    default: defaultConstants,
  }
})

describe('shadowPnpm', () => {
  beforeEach(() => {
    vi.clearAllMocks()

    // Default mock implementations
    mockInstallPnpmLinks.mockResolvedValue('/usr/bin/pnpm')
    mockSpawn.mockReturnValue({
      process: {
        send: vi.fn(),
        on: vi.fn(),
      },
      then: vi.fn().mockImplementation(cb =>
        cb({
          success: true,
          code: 0,
          stdout: '',
          stderr: '',
        }),
      ),
    })
    mockGetAlertsMapFromPurls.mockResolvedValue(new Map())
    mockReadPnpmLockfile.mockResolvedValue('lockfile content')
    mockParsePnpmLockfile.mockReturnValue({ importers: {} })
    mockGetAlertsMapFromPnpmLockfile.mockResolvedValue(new Map())
    mockExistsSync.mockReturnValue(false)
    mockResolvePublicApiToken.mockResolvedValue('public-token')

    // Mock process.env
    process.env.SOCKET_CLI_ACCEPT_RISKS = ''
    process.env.SOCKET_CLI_VIEW_ALL_RISKS = ''
  })

  afterEach(() => {
    delete process.env.SOCKET_CLI_ACCEPT_RISKS
    delete process.env.SOCKET_CLI_VIEW_ALL_RISKS
  })

  it('should handle pnpm add with single package', async () => {
    const result = await shadowPnpm(['add', 'lodash'])

    expect(mockInstallPnpmLinks).toHaveBeenCalledWith(expect.any(String))
    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/lodash'],
      expect.objectContaining({
        nothrow: true,
        filter: { actions: ['error', 'monitor', 'warn'] },
      }),
    )
    expect(result).toHaveProperty('spawnPromise')
  })

  it('should handle pnpm add with versioned package', async () => {
    await shadowPnpm(['add', 'lodash@4.17.21'])

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/lodash@4.17.21'],
      expect.objectContaining({
        nothrow: true,
      }),
    )
  })

  it('should handle pnpm add with scoped package', async () => {
    await shadowPnpm(['add', '@types/node'])

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/@types/node'],
      expect.objectContaining({
        nothrow: true,
      }),
    )
  })

  it('should handle pnpm add with scoped package and version', async () => {
    await shadowPnpm(['add', '@types/node@20.0.0'])

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/@types/node@20.0.0'],
      expect.objectContaining({
        nothrow: true,
      }),
    )
  })

  it('should handle multiple packages', async () => {
    await shadowPnpm(['add', 'lodash', 'axios@1.0.0', '@types/node'])

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/lodash', 'pkg:npm/axios@1.0.0', 'pkg:npm/@types/node'],
      expect.objectContaining({
        nothrow: true,
      }),
    )
  })

  it('should skip scanning for install without lockfile', async () => {
    mockExistsSync.mockReturnValue(false)

    await shadowPnpm(['install'])

    expect(mockGetAlertsMapFromPurls).not.toHaveBeenCalled()
  })

  it('scans an existing pnpm lockfile before continuing install', async () => {
    vi.mocked(existsSync).mockReturnValue(true)

    const spinner = new Spinner().start()
    try {
      await shadowPnpm(['install'], { spinner })
      expect(spinner.isSpinning).toBe(true)
    } finally {
      spinner.stop()
    }

    expect(mockReadPnpmLockfile).toHaveBeenCalledWith(
      expect.stringContaining('pnpm-lock.yaml'),
    )
    expect(mockParsePnpmLockfile).toHaveBeenCalledWith('lockfile content')
    expect(mockGetAlertsMapFromPnpmLockfile).toHaveBeenCalledWith(
      { importers: {} },
      expect.objectContaining({
        nothrow: true,
        filter: { actions: ['error', 'monitor', 'warn'] },
      }),
    )
    expect(mockSpawn).toHaveBeenCalled()
  })

  it('reports lockfile risks and requests a failing exit before installing', async () => {
    const previousExitCode = process.exitCode
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit intercepted')
    })
    const alerts = new Map([['pkg:npm/example', [{ action: 'error' }]]])
    vi.mocked(existsSync).mockReturnValue(true)
    mockGetAlertsMapFromPnpmLockfile.mockResolvedValueOnce(alerts)
    try {
      await shadowPnpm(['install'], { cwd: new URL('.', import.meta.url) })
      expect(exit).toHaveBeenCalledWith(1)
      expect(mockLogAlertsMap).toHaveBeenCalledWith(alerts, {
        hideAt: 'middle',
        output: process.stderr,
      })
    } finally {
      process.exitCode = previousExitCode
      exit.mockRestore()
    }
  })

  it('continues install when pnpm lockfile reading fails', async () => {
    vi.mocked(existsSync).mockReturnValue(true)
    mockReadPnpmLockfile.mockRejectedValueOnce(new Error('unreadable lockfile'))

    await expect(shadowPnpm(['install'])).resolves.toHaveProperty(
      'spawnPromise',
    )

    expect(mockGetAlertsMapFromPnpmLockfile).not.toHaveBeenCalled()
    expect(mockSpawn).toHaveBeenCalled()
  })

  it('should exit with code 1 when risks are found', async () => {
    const mockExit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit called')
    })

    mockGetAlertsMapFromPurls.mockResolvedValue(
      new Map([
        [
          'pkg:npm/malicious-package',
          [{ action: 'error', description: 'Malicious code detected' }],
        ],
      ]),
    )

    await expect(shadowPnpm(['add', 'malicious-package'])).rejects.toThrow(
      'process.exit called',
    )
    expect(mockExit).toHaveBeenCalledWith(1)

    mockExit.mockRestore()
  })

  it('should respect SOCKET_CLI_ACCEPT_RISKS environment variable', async () => {
    process.env.SOCKET_CLI_ACCEPT_RISKS = '1'

    await shadowPnpm(['add', 'lodash'])

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/lodash'],
      expect.objectContaining({
        filter: { actions: ['error'], blocked: true },
      }),
    )
  })

  it('should handle dry-run flag by skipping scanning', async () => {
    await shadowPnpm(['add', 'lodash', FLAG_DRY_RUN])

    expect(mockGetAlertsMapFromPurls).not.toHaveBeenCalled()
  })

  it('should handle non-install commands without scanning', async () => {
    await shadowPnpm(['run', 'test'])

    expect(mockGetAlertsMapFromPurls).not.toHaveBeenCalled()
  })

  it('should not resolve OAuth for local package-manager commands', async () => {
    mockResolvePublicApiToken.mockRejectedValue(
      new Error('The saved session expired.'),
    )

    await expect(shadowPnpm(['run', 'test'])).resolves.toHaveProperty(
      'spawnPromise',
    )
    expect(mockResolvePublicApiToken).not.toHaveBeenCalled()
  })

  it('should filter out command line flags from package names', async () => {
    await shadowPnpm(['add', 'lodash', '--save-dev', 'axios', '--'])

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/lodash', 'pkg:npm/axios'],
      expect.objectContaining({
        nothrow: true,
      }),
    )
  })

  it('should scan only the package spec for dlx, not the binary arguments', async () => {
    await shadowPnpm([
      'dlx',
      '@coana-tech/cli@15.10.55',
      'run',
      '.',
      '--output-dir',
      '/tmp/out',
      '--analysis-timeout',
      '3h',
    ])

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/@coana-tech/cli@15.10.55'],
      expect.objectContaining({
        nothrow: true,
      }),
    )
  })

  it('should scan --package values for dlx', async () => {
    await shadowPnpm([
      'dlx',
      '--package',
      'cowsay@1.6.0',
      '--package=lodash@4.17.21',
      'cowsay',
      'hello',
    ])

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/cowsay@1.6.0', 'pkg:npm/lodash@4.17.21'],
      expect.objectContaining({
        nothrow: true,
      }),
    )
  })

  it('should skip dlx option values when picking the package', async () => {
    await shadowPnpm([
      'dlx',
      '--allow-build',
      'esbuild',
      '--reporter',
      'append-only',
      'vite@6.0.0',
      '--help',
    ])

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/vite@6.0.0'],
      expect.objectContaining({
        nothrow: true,
      }),
    )
  })

  it('should scan every --package across other dlx options', async () => {
    await shadowPnpm([
      'dlx',
      '--package',
      'cowsay@1.6.0',
      '--allow-build',
      'esbuild',
      '--package',
      'lodash@4.17.21',
      'cowsay',
    ])

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/cowsay@1.6.0', 'pkg:npm/lodash@4.17.21'],
      expect.objectContaining({
        nothrow: true,
      }),
    )
  })

  it('should treat -p as a boolean option for dlx', async () => {
    await shadowPnpm(['dlx', '-p', 'cowsay@1.6.0', 'hello'])

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/cowsay@1.6.0'],
      expect.objectContaining({
        nothrow: true,
      }),
    )
  })

  it('should use the IPC API token and accept-risks for dlx scans', async () => {
    await shadowPnpm(['dlx', 'cowsay@1.6.0'], {
      ipc: {
        SOCKET_CLI_SHADOW_ACCEPT_RISKS: true,
        SOCKET_CLI_SHADOW_API_TOKEN: 'public-token',
      },
    })

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/cowsay@1.6.0'],
      expect.objectContaining({
        apiToken: 'public-token',
        filter: { actions: ['error'], blocked: true },
      }),
    )
  })

  it('keeps Socket API tokens out of the package manager env and IPC', async () => {
    vi.stubEnv('SOCKET_CLI_API_TOKEN', 'user-token')
    vi.stubEnv('SOCKET_SECURITY_API_KEY', 'user-token')
    try {
      await shadowPnpm(['add', 'lodash'], {
        env: { SOCKET_CLI_CONFIG: '{"apiToken":"user-token"}' },
        ipc: {
          SOCKET_CLI_SHADOW_API_PROXY: 'http://proxy.example.test:8080',
          SOCKET_CLI_SHADOW_API_TOKEN: 'user-token',
        },
      })
    } finally {
      vi.unstubAllEnvs()
    }

    const spawnOptions = mockSpawn.mock.calls[0]?.[2]
    expect(spawnOptions.env).toMatchObject({
      SOCKET_CLI_API_TOKEN: undefined,
      SOCKET_CLI_CONFIG: undefined,
      SOCKET_SECURITY_API_KEY: undefined,
    })
    const send = mockSpawn.mock.results[0]?.value.process.send
    const messages = JSON.stringify(send.mock.calls)
    expect(messages).not.toContain('user-token')
    expect(messages).not.toContain('proxy.example.test')
  })
})
