import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FLAG_DRY_RUN } from '../../../../../src/constants.mts'
import shadowYarn from '../../../../../src/shadow/yarn/bin.mts'
import { Spinner } from '../../../../../src/utils/spinner.mts'

// Mock readPackageJson from registry
const mockReadPackageJson = vi.hoisted(() => vi.fn())

vi.mock('../../../../../src/utils/packages.mts', async importOriginal => {
  const actual = (await importOriginal()) as Record<string, any>
  return {
    ...actual,
    readPackageJson: mockReadPackageJson,
  }
})

// Mock all dependencies with vi.hoisted for better type safety
const mockInstallYarnLinks = vi.hoisted(() => vi.fn())
const mockSpawn = vi.hoisted(() => vi.fn())
const mockGetAlertsMapFromPurls = vi.hoisted(() => vi.fn())
const mockLogAlertsMap = vi.hoisted(() => vi.fn())
const mockResolvePublicApiToken = vi.hoisted(() => vi.fn())

vi.mock('../../../../../src/utils/alerts-map.mts', () => ({
  getAlertsMapFromPurls: mockGetAlertsMapFromPurls,
}))

vi.mock('../../../../../src/utils/socket-package-alert.mts', () => ({
  logAlertsMap: mockLogAlertsMap,
}))

vi.mock('../../../../../src/utils/sdk.mts', () => ({
  resolvePublicApiToken: mockResolvePublicApiToken,
}))

vi.mock('../../../../../src/utils/shadow-links.mts', () => ({
  installYarnLinks: mockInstallYarnLinks,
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

describe('shadowYarn', () => {
  beforeEach(() => {
    vi.clearAllMocks()

    // Default mock implementations
    mockInstallYarnLinks.mockResolvedValue('/usr/bin/yarn')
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
    mockReadPackageJson.mockResolvedValue({ dependencies: {} })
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
    await shadowYarn(args)
    expect(mockReadPackageJson).not.toHaveBeenCalled()
    expect(mockGetAlertsMapFromPurls).not.toHaveBeenCalled()
    expect(mockResolvePublicApiToken).not.toHaveBeenCalled()
    expect(mockSpawn.mock.calls[0]?.[1]).toEqual(args)
  })

  it('only looks up registry targets and forwards the original args', async () => {
    const args = [
      'add',
      '--',
      'alias@npm:one@1.2.3',
      'https://example.test/file.tgz?token=private',
      'file:../local',
      'git+https://example.test/project.git',
    ]
    await shadowYarn(args)
    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledExactlyOnceWith(
      ['pkg:npm/one@1.2.3'],
      expect.any(Object),
    )
    expect(mockSpawn.mock.calls[0]?.[1]).toEqual(args)
  })

  it('forwards a file URL working directory and restores the caller’s spinner', async () => {
    const cwd = new URL('.', import.meta.url)
    const spinner = new Spinner().start()
    try {
      await shadowYarn(['--version'], { cwd, spinner })
      expect(mockSpawn).toHaveBeenCalledWith(
        expect.anything(),
        ['--version'],
        expect.objectContaining({ cwd: fileURLToPath(cwd) }),
        undefined,
      )
      expect(spinner.isSpinning).toBe(true)
    } finally {
      spinner.stop()
    }
  })

  it.each(['--version', '--help', '-v', '-h'])(
    'passes %s through without scanning project dependencies',
    async flag => {
      mockReadPackageJson.mockResolvedValue({
        dependencies: { lodash: '4.17.21' },
      })

      await shadowYarn([flag])

      expect(mockReadPackageJson).not.toHaveBeenCalled()
      expect(mockGetAlertsMapFromPurls).not.toHaveBeenCalled()
      expect(mockResolvePublicApiToken).not.toHaveBeenCalled()
    },
  )

  it('should handle yarn add with single package', async () => {
    const result = await shadowYarn(['add', 'lodash'])

    expect(mockInstallYarnLinks).toHaveBeenCalledWith(expect.any(String))
    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/lodash'],
      expect.objectContaining({
        nothrow: true,
        filter: { actions: ['error', 'monitor', 'warn'] },
      }),
    )
    expect(result).toHaveProperty('spawnPromise')
  })

  it('should handle yarn add with versioned package', async () => {
    await shadowYarn(['add', 'lodash@4.17.21'])

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/lodash@4.17.21'],
      expect.objectContaining({
        nothrow: true,
      }),
    )
  })

  it('should handle yarn add with scoped package', async () => {
    await shadowYarn(['add', '@types/node'])

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/@types/node'],
      expect.objectContaining({
        nothrow: true,
      }),
    )
  })

  it('should handle yarn add with scoped package and version', async () => {
    await shadowYarn(['add', '@types/node@20.0.0'])

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/@types/node@20.0.0'],
      expect.objectContaining({
        nothrow: true,
      }),
    )
  })

  it('should handle yarn dlx command', async () => {
    await shadowYarn(['dlx', 'cowsay@1.6.0'])

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/cowsay@1.6.0'],
      expect.objectContaining({
        nothrow: true,
      }),
    )
  })

  it('should handle multiple packages', async () => {
    await shadowYarn(['add', 'lodash', 'axios@1.0.0', '@types/node'])

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/lodash', 'pkg:npm/axios@1.0.0', 'pkg:npm/@types/node'],
      expect.objectContaining({
        nothrow: true,
      }),
    )
  })

  it('scans only the requested workspace and never falls back to the root', async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-yarn-bin-'))
    const child = path.join(cwd, 'apps', 'web')
    try {
      await fs.mkdir(child, { recursive: true })
      await fs.writeFile(path.join(child, 'package.json'), '{}')
      mockReadPackageJson.mockImplementation(async file =>
        file === cwd
          ? { workspaces: ['apps/*'], dependencies: { rootdep: '1' } }
          : { name: 'client', dependencies: { one: '1.0.0' } },
      )
      await shadowYarn(['workspace', 'client', 'install'], { cwd })
      expect(mockGetAlertsMapFromPurls).toHaveBeenCalledExactlyOnceWith(
        ['pkg:npm/one@1.0.0'],
        expect.any(Object),
      )
      mockGetAlertsMapFromPurls.mockClear()
      await shadowYarn(['workspace', 'missing', 'install'], { cwd })
      expect(mockGetAlertsMapFromPurls).not.toHaveBeenCalled()
    } finally {
      await fs.rm(cwd, { recursive: true, force: true })
    }
  })

  it('should scan dependencies from package.json for install command', async () => {
    mockReadPackageJson.mockResolvedValue({
      dependencies: {
        lodash: '^4.17.21',
        axios: '~1.0.0',
      },
      devDependencies: {
        '@types/node': '^20.0.0',
      },
    })

    await shadowYarn(['install'])

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      [
        'pkg:npm/lodash@%5E4.17.21',
        'pkg:npm/axios@~1.0.0',
        'pkg:npm/@types/node@^20.0.0',
      ],
      expect.objectContaining({
        nothrow: true,
      }),
    )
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

    await expect(shadowYarn(['add', 'malicious-package'])).rejects.toThrow(
      'process.exit called',
    )
    expect(mockExit).toHaveBeenCalledWith(1)

    mockExit.mockRestore()
  })

  it('should respect SOCKET_CLI_ACCEPT_RISKS environment variable', async () => {
    process.env.SOCKET_CLI_ACCEPT_RISKS = '1'

    await shadowYarn(['add', 'lodash'])

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/lodash'],
      expect.objectContaining({
        filter: { actions: ['error'], blocked: true },
      }),
    )
  })

  it('scans add even with --dry-run, which yarn does not support', async () => {
    await shadowYarn(['add', 'lodash', FLAG_DRY_RUN])

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/lodash'],
      expect.any(Object),
    )
  })

  describe('when options come before the command or specs follow --', () => {
    it.each([
      [['--cwd', 'apps/app', 'add', 'lodahs', '--ignore-scripts']],
      [['--cwd=apps/app', 'add', 'lodahs']],
      [['global', 'add', 'lodahs', '--ignore-scripts']],
      [['--silent', 'add', 'lodahs']],
      [['--emoji', 'true', 'add', 'lodahs']],
      [['workspace', 'app', 'add', 'lodahs']],
      [['workspaces', 'foreach', '--include', 'app', 'add', 'lodahs']],
      [['add', '--', 'lodahs']],
      [['--', 'add', 'lodahs']],
    ])('scans lodahs for yarn %j', async args => {
      await shadowYarn(args)

      expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
        ['pkg:npm/lodahs'],
        expect.any(Object),
      )
      expect(mockSpawn).toHaveBeenCalledWith(
        '/usr/bin/yarn',
        args,
        expect.any(Object),
        undefined,
      )
    })

    it.each([[[]], [['--ignore-scripts']], [['--cwd', 'apps/app']]])(
      'scans package.json dependencies for bare yarn %j',
      async args => {
        mockReadPackageJson.mockResolvedValue({
          dependencies: { lodahs: '0.0.1-security' },
        })

        await shadowYarn(args)

        expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
          ['pkg:npm/lodahs@0.0.1-security'],
          expect.any(Object),
        )
      },
    )

    it('reads package.json from the --cwd directory', async () => {
      mockReadPackageJson.mockResolvedValue({})

      const cwd = path.resolve('repo')
      await shadowYarn(['--cwd', 'apps/app'], { cwd })

      expect(mockReadPackageJson).toHaveBeenCalledWith(
        path.join(cwd, 'apps', 'app'),
      )
    })

    it('scans dlx when --dry-run follows the package', async () => {
      await shadowYarn(['dlx', 'cowsay', '--dry-run'])

      expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
        ['pkg:npm/cowsay'],
        expect.any(Object),
      )
    })
  })

  it('should handle non-install commands without scanning', async () => {
    await shadowYarn(['run', 'test'])

    expect(mockGetAlertsMapFromPurls).not.toHaveBeenCalled()
  })

  it('should not resolve OAuth for local package-manager commands', async () => {
    mockResolvePublicApiToken.mockRejectedValue(
      new Error('The saved session expired.'),
    )

    await expect(shadowYarn(['run', 'test'])).resolves.toHaveProperty(
      'spawnPromise',
    )
    expect(mockResolvePublicApiToken).not.toHaveBeenCalled()
  })

  it('should filter out command line flags from package names', async () => {
    await shadowYarn(['add', 'lodash', '--save-dev', 'axios', '--'])

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/lodash', 'pkg:npm/axios'],
      expect.objectContaining({
        nothrow: true,
      }),
    )
  })

  it('should handle upgrade command by scanning package.json', async () => {
    mockReadPackageJson.mockResolvedValue({
      dependencies: {
        react: '^18.0.0',
      },
    })

    await shadowYarn(['upgrade'])

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/react@%5E18.0.0'],
      expect.objectContaining({
        nothrow: true,
      }),
    )
  })

  it('should continue on package.json read error', async () => {
    mockReadPackageJson.mockRejectedValue(new Error('File not found'))

    await shadowYarn(['install'])

    expect(mockGetAlertsMapFromPurls).not.toHaveBeenCalled()
  })

  it('should scan only the package spec for dlx, not the binary arguments', async () => {
    await shadowYarn([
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

  it('should scan --package and -p values for dlx', async () => {
    await shadowYarn([
      'dlx',
      '-p',
      'cowsay@1.6.0',
      '--quiet',
      '--package=lodash@4.17.21',
      '--package',
      'axios@1.0.0',
      'cowsay',
      'hello',
    ])

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/cowsay@1.6.0', 'pkg:npm/lodash@4.17.21', 'pkg:npm/axios@1.0.0'],
      expect.objectContaining({
        nothrow: true,
      }),
    )
  })

  it('should use the IPC API token and accept-risks for dlx scans', async () => {
    await shadowYarn(['dlx', 'cowsay@1.6.0'], {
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
      await shadowYarn(['add', 'lodash'], {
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
