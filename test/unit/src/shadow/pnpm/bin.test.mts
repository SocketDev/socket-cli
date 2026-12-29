import { promises as fs } from 'node:fs'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FLAG_DRY_RUN } from '../../../../../src/constants.mts'
import { getPnpmResolveInvocation } from '../../../../../src/shadow/pm-argv.mts'
import shadowPnpm from '../../../../../src/shadow/pnpm/bin.mts'
import { Spinner } from '../../../../../src/utils/spinner.mts'

// Mock fs module
vi.mock('node:fs', async importOriginal => {
  const actual = (await importOriginal()) as Record<string, any>
  return {
    ...actual,
    existsSync: vi.fn(),
    promises: {
      readFile: vi.fn(async () => {
        throw Object.assign(new Error('File not found'), { code: 'ENOENT' })
      }),
      rm: vi.fn(async () => {}),
      writeFile: vi.fn(async () => {}),
    },
  }
})

// Mock all dependencies with vi.hoisted for better type safety
const mockInstallPnpmLinks = vi.hoisted(() => vi.fn())
const mockSpawn = vi.hoisted(() => vi.fn())
const mockGetAlertsMapFromPurls = vi.hoisted(() => vi.fn())
const mockExtractPurlsFromPnpmLockfile = vi.hoisted(() => vi.fn())
const mockParsePnpmLockfile = vi.hoisted(() => vi.fn())
const mockReadPnpmLockfile = vi.hoisted(() => vi.fn())
const mockLogAlertsMap = vi.hoisted(() => vi.fn())
const mockResolvePublicApiToken = vi.hoisted(() => vi.fn())

vi.mock('../../../../../src/utils/alerts-map.mts', () => ({
  getAlertsMapFromPurls: mockGetAlertsMapFromPurls,
}))

vi.mock('../../../../../src/utils/pnpm.mts', () => ({
  extractPurlsFromPnpmLockfile: mockExtractPurlsFromPnpmLockfile,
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
    mockSpawn.mockImplementation((_command, args: string[]) => ({
      process: {
        send: vi.fn(),
        on: vi.fn(),
      },
      then: vi.fn().mockImplementation(cb =>
        cb({
          success: true,
          code: 0,
          stdout: args[0] === 'config' ? '{}' : args[0] === 'list' ? '[]' : '',
          stderr: '',
        }),
      ),
    }))
    mockGetAlertsMapFromPurls.mockResolvedValue(new Map())
    mockReadPnpmLockfile.mockResolvedValue('lockfile content')
    mockParsePnpmLockfile.mockReturnValue({ importers: {} })
    mockExtractPurlsFromPnpmLockfile.mockResolvedValue([])
    mockResolvePublicApiToken.mockResolvedValue('public-token')

    // Mock process.env
    process.env.SOCKET_CLI_ACCEPT_RISKS = ''
    process.env.SOCKET_CLI_VIEW_ALL_RISKS = ''
  })

  afterEach(() => {
    delete process.env.SOCKET_CLI_ACCEPT_RISKS
    delete process.env.SOCKET_CLI_VIEW_ALL_RISKS
  })

  it.each([
    [['--help', 'install']],
    [['install', '--help']],
    [['add', 'one', '-h']],
    [['dlx', '--help']],
  ])('passes help through without scanning %j', async args => {
    await shadowPnpm(args)
    expect(mockReadPnpmLockfile).not.toHaveBeenCalled()
    expect(mockGetAlertsMapFromPurls).not.toHaveBeenCalled()
    expect(mockResolvePublicApiToken).not.toHaveBeenCalled()
    expect(mockSpawn.mock.calls[0]?.[1]).toEqual(args)
  })

  it('only looks up registry targets and preserves the specs during resolution', async () => {
    const args = [
      'add',
      '--',
      'alias@npm:one@1.2.3',
      'https://example.test/file.tgz?token=private',
      'file:../local',
      'git+https://example.test/project.git',
    ]
    await shadowPnpm(args)
    expect(
      mockGetAlertsMapFromPurls.mock.calls.map(([purls]) => purls),
    ).toEqual([['pkg:npm/one@1.2.3'], []])
    expect(mockSpawn.mock.calls[1]?.[1]).toEqual([
      'add',
      '--lockfile-only',
      '--ignore-scripts',
      ...args.slice(1),
    ])
    expect(mockSpawn.mock.calls[2]?.[1]).toEqual([
      'install',
      '--frozen-lockfile',
    ])
  })

  it.each(['install', 'i'])(
    'scans a package named after %s before resolving it as an add',
    async command => {
      await shadowPnpm([command, '--', 'example'])
      expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
        ['pkg:npm/example'],
        expect.any(Object),
      )
      expect(mockSpawn.mock.calls[1]?.[1]).toEqual([
        'add',
        '--lockfile-only',
        '--ignore-scripts',
        '--',
        'example',
      ])
    },
  )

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

  it('resolves without scripts before scanning install', async () => {
    mockExtractPurlsFromPnpmLockfile.mockResolvedValueOnce([
      'pkg:npm/example@1.0.1',
    ])

    await shadowPnpm(['install', '--filter', 'app'], {
      env: { SOCKET_CLI_API_TOKEN: 'test-token', PNPM_HOME: 'test-pnpm-home' },
    })

    expect(mockSpawn).toHaveBeenNthCalledWith(
      2,
      '/usr/bin/pnpm',
      ['install', '--filter', 'app', '--lockfile-only', '--ignore-scripts'],
      expect.objectContaining({
        env: expect.objectContaining({
          PNPM_HOME: 'test-pnpm-home',
          SOCKET_CLI_API_TOKEN: undefined,
        }),
        stdio: 'pipe',
      }),
    )
    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/example@1.0.1'],
      expect.objectContaining({
        filter: { actions: ['error', 'monitor', 'warn'] },
      }),
    )
    expect(mockSpawn).toHaveBeenNthCalledWith(
      3,
      '/usr/bin/pnpm',
      ['install', '--filter', 'app', '--frozen-lockfile'],
      expect.anything(),
      undefined,
    )
    const [, resolveCall, installCall] = mockSpawn.mock.invocationCallOrder
    const [scanCall] = mockGetAlertsMapFromPurls.mock.invocationCallOrder
    expect(resolveCall).toBeLessThan(scanCall!)
    expect(scanCall).toBeLessThan(installCall!)
  })

  it('resolves install-test as install so tests do not run early', async () => {
    await shadowPnpm(['it'])

    expect(mockSpawn).toHaveBeenNthCalledWith(
      2,
      '/usr/bin/pnpm',
      ['install', '--lockfile-only', '--ignore-scripts'],
      expect.anything(),
    )
    expect(mockSpawn).toHaveBeenNthCalledWith(
      3,
      '/usr/bin/pnpm',
      ['install-test', '--frozen-lockfile'],
      expect.anything(),
      undefined,
    )
  })

  it('materializes an add without treating its save flags as install flags', async () => {
    await shadowPnpm(['add', 'example', '-D', '--save-exact', '--offline'])
    expect(mockSpawn).toHaveBeenNthCalledWith(
      3,
      '/usr/bin/pnpm',
      ['install', '--offline', '--frozen-lockfile'],
      expect.anything(),
      undefined,
    )
  })

  it('installs from the resolved lockfile after an interactive update', async () => {
    await shadowPnpm([
      'update',
      'example',
      '-i',
      '--latest',
      '--filter',
      'demo',
      '--prod',
      '--offline',
      '--ignore-scripts',
      '-C',
      'test',
    ])

    expect(mockSpawn).toHaveBeenNthCalledWith(
      2,
      '/usr/bin/pnpm',
      [
        'update',
        'example',
        '-i',
        '--latest',
        '--filter',
        'demo',
        '--prod',
        '--offline',
        '--ignore-scripts',
        '-C',
        'test',
        '--lockfile-only',
        '--ignore-scripts',
      ],
      expect.objectContaining({ stdio: 'inherit' }),
    )
    expect(mockSpawn).toHaveBeenNthCalledWith(
      3,
      '/usr/bin/pnpm',
      [
        'install',
        '--filter',
        'demo',
        '--prod',
        '--offline',
        '--ignore-scripts',
        '-C',
        'test',
        '--frozen-lockfile',
      ],
      expect.anything(),
      undefined,
    )
  })

  it('reports resolved risks and exits before installing', async () => {
    const previousExitCode = process.exitCode
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit intercepted')
    })
    const alerts = new Map([['pkg:npm/example', [{ action: 'error' }]]])
    mockExtractPurlsFromPnpmLockfile.mockResolvedValueOnce([
      'pkg:npm/example@1.0.1',
    ])
    mockGetAlertsMapFromPurls.mockResolvedValueOnce(alerts)
    try {
      await expect(
        shadowPnpm(['update'], { cwd: new URL('.', import.meta.url) }),
      ).rejects.toThrow('exit intercepted')
      expect(exit).toHaveBeenCalledWith(1)
      expect(mockLogAlertsMap).toHaveBeenCalledWith(alerts, {
        hideAt: 'middle',
        output: process.stderr,
      })
      expect(mockSpawn).toHaveBeenCalledTimes(2)
    } finally {
      process.exitCode = previousExitCode
      exit.mockRestore()
    }
  })

  it('does not install when the resolved lockfile cannot be read', async () => {
    const previousExitCode = process.exitCode
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit intercepted')
    })
    mockParsePnpmLockfile.mockReturnValue(null)
    try {
      await expect(shadowPnpm(['install'])).rejects.toThrow('exit intercepted')
      expect(mockGetAlertsMapFromPurls).not.toHaveBeenCalled()
      expect(mockSpawn).toHaveBeenCalledTimes(2)
    } finally {
      process.exitCode = previousExitCode
      exit.mockRestore()
    }
  })

  it('restores the project when a resolved lockfile cannot be inspected', async () => {
    const previousExitCode = process.exitCode
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit intercepted')
    })
    mockExtractPurlsFromPnpmLockfile.mockRejectedValueOnce(
      new Error('Invalid package data'),
    )
    try {
      await expect(shadowPnpm(['install'])).rejects.toThrow('exit intercepted')
      expect(fs.rm).toHaveBeenCalled()
      expect(mockSpawn).toHaveBeenCalledTimes(2)
    } finally {
      process.exitCode = previousExitCode
      exit.mockRestore()
    }
  })

  it('continues when the resolved lockfile cannot be read and risks are accepted', async () => {
    process.env.SOCKET_CLI_ACCEPT_RISKS = '1'
    mockParsePnpmLockfile.mockReturnValue(null)

    await expect(shadowPnpm(['install'])).resolves.toHaveProperty(
      'spawnPromise',
    )

    expect(mockSpawn).toHaveBeenCalledTimes(3)
  })

  it('restores the project and stops if the scan request fails', async () => {
    const previousExitCode = process.exitCode
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit intercepted')
    })
    mockExtractPurlsFromPnpmLockfile.mockResolvedValueOnce([
      'pkg:npm/example@1.0.1',
    ])
    mockGetAlertsMapFromPurls.mockRejectedValueOnce(
      new Error('API unavailable'),
    )
    try {
      await expect(shadowPnpm(['install'])).rejects.toThrow('exit intercepted')
      expect(fs.rm).toHaveBeenCalled()
      expect(exit).toHaveBeenCalledWith(1)
      expect(mockSpawn).toHaveBeenCalledTimes(2)
    } finally {
      process.exitCode = previousExitCode
      exit.mockRestore()
    }
  })

  it('restores the project and continues after a scan error if risks are accepted', async () => {
    process.env.SOCKET_CLI_ACCEPT_RISKS = '1'
    mockExtractPurlsFromPnpmLockfile.mockResolvedValueOnce([
      'pkg:npm/example@1.0.1',
    ])
    mockGetAlertsMapFromPurls.mockRejectedValueOnce(
      new Error('API unavailable'),
    )

    await expect(shadowPnpm(['install'])).resolves.toHaveProperty(
      'spawnPromise',
    )
    expect(fs.rm).toHaveBeenCalled()
    expect(mockSpawn).toHaveBeenCalledTimes(3)
  })

  it('does not start resolution if a file cannot be read', async () => {
    const previousExitCode = process.exitCode
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit intercepted')
    })
    vi.mocked(fs.readFile).mockRejectedValueOnce(
      Object.assign(new Error('Permission denied'), { code: 'EACCES' }),
    )
    try {
      await expect(shadowPnpm(['install'])).rejects.toThrow('exit intercepted')
      expect(mockSpawn).toHaveBeenCalledTimes(1)
    } finally {
      process.exitCode = previousExitCode
      exit.mockRestore()
    }
  })

  it('stops after a failed restore even when risks are accepted', async () => {
    const previousExitCode = process.exitCode
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit intercepted')
    })
    process.env.SOCKET_CLI_ACCEPT_RISKS = '1'
    mockParsePnpmLockfile.mockReturnValue(null)
    vi.mocked(fs.rm).mockRejectedValueOnce(new Error('Permission denied'))
    try {
      await expect(shadowPnpm(['install'])).rejects.toThrow('exit intercepted')
      expect(mockSpawn).toHaveBeenCalledTimes(2)
    } finally {
      process.exitCode = previousExitCode
      exit.mockRestore()
    }
  })

  it('does not install global updates it cannot scan', async () => {
    const previousExitCode = process.exitCode
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit intercepted')
    })
    try {
      await expect(shadowPnpm(['update', '--global'])).rejects.toThrow(
        'exit intercepted',
      )
      expect(mockSpawn).not.toHaveBeenCalled()
    } finally {
      process.exitCode = previousExitCode
      exit.mockRestore()
    }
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

  describe('when options come before the command or specs follow --', () => {
    it.each([
      [['--filter', 'app', 'add', 'lodahs', '--ignore-scripts']],
      [['-F', 'app', 'add', 'lodahs', '--ignore-scripts']],
      [['--filter=app', 'add', 'lodahs']],
      [['-C', '.', 'add', 'lodahs', '--ignore-scripts']],
      [['--dir', '.', 'add', 'lodahs']],
      [['-w', 'add', 'lodahs', '--ignore-scripts']],
      [['--silent', 'add', 'lodahs']],
      [['--', 'add', 'lodahs']],
      [['--store-dir', 'cache', 'add', 'lodahs']],
      [['-rF', 'app', 'add', 'lodahs']],
      [['recursive', 'add', 'lodahs']],
      [['add', '--', 'lodahs']],
      [['add', 'lodahs', '--filter', 'app']],
    ])('scans lodahs for pnpm %j', async args => {
      await shadowPnpm(args)

      expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
        ['pkg:npm/lodahs'],
        expect.any(Object),
      )
      expect(mockSpawn.mock.calls.at(-1)?.[1]).toEqual(
        expect.arrayContaining(['install', '--frozen-lockfile']),
      )
    })

    it('keeps tarball paths out of the API request', async () => {
      await shadowPnpm(['add', '--', '../example/example-1.0.0.tgz'])

      expect(mockGetAlertsMapFromPurls).toHaveBeenCalledExactlyOnceWith(
        [],
        expect.any(Object),
      )
      expect(mockSpawn).toHaveBeenNthCalledWith(
        2,
        '/usr/bin/pnpm',
        [
          'add',
          '--lockfile-only',
          '--ignore-scripts',
          '--',
          '../example/example-1.0.0.tgz',
        ],
        expect.anything(),
      )
    })

    it('scans dlx when --dry-run follows the package', async () => {
      await shadowPnpm(['dlx', 'cowsay', '--dry-run'])

      expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
        ['pkg:npm/cowsay'],
        expect.any(Object),
      )
    })

    it('skips dlx scanning when --dry-run comes before the package', async () => {
      await shadowPnpm(['dlx', '--dry-run', 'cowsay'])

      expect(mockGetAlertsMapFromPurls).not.toHaveBeenCalled()
    })

    it('resolves the selected project with options before the install command', async () => {
      const cwd = process.cwd()
      await shadowPnpm(['-C', '.', '--filter', 'app', 'install'], { cwd })

      expect(mockReadPnpmLockfile).toHaveBeenCalledWith(
        path.join(cwd, 'pnpm-lock.yaml'),
      )
      expect(mockSpawn).toHaveBeenNthCalledWith(
        3,
        '/usr/bin/pnpm',
        ['install', '-C', '.', '--filter', 'app', '--frozen-lockfile'],
        expect.anything(),
        undefined,
      )
    })

    it('retains the recursive prefix and forwarded arguments for resolution', () => {
      expect(
        getPnpmResolveInvocation(
          ['recursive', '--filter', 'app', 'add', '--', 'example'],
          3,
          0,
        ),
      ).toEqual({
        args: ['add', '--recursive', '--filter', 'app'],
        terminatorArgs: ['--', 'example'],
      })
    })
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

  it.each([
    [['--package=typescript@5.8.3']],
    [['--package', 'typescript@5.8.3']],
  ])('scans the package named before dlx in %j', async prefix => {
    const args = [...prefix, 'dlx', 'tsc', '--version']
    await shadowPnpm(args)

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/typescript@5.8.3'],
      expect.any(Object),
    )
    expect(mockSpawn).toHaveBeenCalledWith(
      expect.anything(),
      args,
      expect.any(Object),
      undefined,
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

    const spawnOptions = mockSpawn.mock.calls.at(-1)?.[2]
    expect(spawnOptions?.env).toMatchObject({
      SOCKET_CLI_API_TOKEN: undefined,
      SOCKET_CLI_CONFIG: undefined,
      SOCKET_SECURITY_API_KEY: undefined,
    })
    const send = mockSpawn.mock.results.at(-1)?.value.process.send
    const messages = JSON.stringify(send.mock.calls)
    expect(messages).not.toContain('user-token')
    expect(messages).not.toContain('proxy.example.test')
  })
})
