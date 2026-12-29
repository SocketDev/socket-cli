import { fileURLToPath } from 'node:url'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import shadowNpmBin from '../../../../../src/shadow/npm/bin.mts'

// Mock all dependencies with vi.hoisted for better type safety.
const mockInstallNpmLinks = vi.hoisted(() => vi.fn())
const mockSpawn = vi.hoisted(() => vi.fn())
const mockFindUp = vi.hoisted(() => vi.fn())
const mockGetDefaultApiToken = vi.hoisted(() => vi.fn())
const mockResolveDefaultApiToken = vi.hoisted(() => vi.fn())

vi.mock('../../../../../src/utils/shadow-links.mts', () => ({
  installNpmLinks: mockInstallNpmLinks,
}))

vi.mock('../../../../../src/utils/spawn.mts', () => ({
  spawn: mockSpawn,
}))

vi.mock('../../../../../src/utils/fs.mts', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../../../src/utils/fs.mts')>()),
  findUp: mockFindUp,
}))

vi.mock('../../../../../src/utils/config.mts', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../../src/utils/config.mts')
  >()),
  getConfigValueOrUndef: () => 'http://proxy.example.test:8080',
}))

vi.mock('../../../../../src/utils/sdk.mts', () => ({
  getDefaultApiToken: mockGetDefaultApiToken,
  resolveDefaultApiToken: mockResolveDefaultApiToken,
}))

vi.mock('../../../../../src/constants.mts', async importOriginal => {
  const actual = (await importOriginal()) as Record<string, any>
  const defaultConstants = {
    ...actual.default,
    shadowBinPath: '/mock/shadow-bin',
    shadowNpmInjectPath: '/mock/inject.js',
    execPath: '/usr/bin/node',
    npmGlobalPrefix: '/usr/local',
    npmCachePath: '/home/.npm',
    nodeNoWarningsFlags: [],
    nodeDebugFlags: [],
    nodeHardenFlags: [],
    nodeMemoryFlags: [],
    processEnv: {},
    ENV: { INLINED_SOCKET_CLI_SENTRY_BUILD: false },
    SUPPORTS_NODE_PERMISSION_FLAG: false,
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

describe('shadowNpmBin', () => {
  beforeEach(() => {
    vi.clearAllMocks()

    // Default mock implementations.
    mockInstallNpmLinks.mockResolvedValue('/usr/bin/npm')
    mockFindUp.mockResolvedValue(null)
    mockResolveDefaultApiToken.mockResolvedValue('test-token')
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
  })

  it('checks for project dependencies in the directory named by a file URL', async () => {
    const cwd = new URL('.', import.meta.url)
    await shadowNpmBin(['--version'], { cwd })
    expect(mockFindUp).toHaveBeenCalledWith('node_modules', {
      cwd: fileURLToPath(cwd),
      onlyDirectories: true,
    })
  })

  it('should accept args as an array and handle findLast correctly', async () => {
    const args = ['install', '--no-progress', '--loglevel=error']
    const result = await shadowNpmBin(args)

    expect(result).toHaveProperty('spawnPromise')
    expect(mockSpawn).toHaveBeenCalled()

    // Verify spawn was called with correct arguments.
    const spawnArgs = mockSpawn.mock.calls[0]
    expect(spawnArgs).toBeDefined()
  })

  it('should handle array with terminator correctly', async () => {
    const args = ['install', '--no-progress', '--', 'extra', 'args']
    const result = await shadowNpmBin(args)

    expect(result).toHaveProperty('spawnPromise')
    expect(mockSpawn).toHaveBeenCalled()
  })

  it('should handle empty args array', async () => {
    const args: string[] = []
    const result = await shadowNpmBin(args)

    expect(result).toHaveProperty('spawnPromise')
    expect(mockSpawn).toHaveBeenCalled()
  })

  it('skips all token lookups for local npm commands', async () => {
    mockResolveDefaultApiToken.mockRejectedValue(
      new Error('The saved session expired.'),
    )

    await expect(shadowNpmBin(['--version'])).resolves.toHaveProperty(
      'spawnPromise',
    )
    await expect(shadowNpmBin(['run', 'test'])).resolves.toHaveProperty(
      'spawnPromise',
    )
    await expect(shadowNpmBin(['install', '--help'])).resolves.toHaveProperty(
      'spawnPromise',
    )
    await expect(shadowNpmBin(['audit'])).resolves.toHaveProperty(
      'spawnPromise',
    )
    expect(mockGetDefaultApiToken).not.toHaveBeenCalled()
    expect(mockResolveDefaultApiToken).not.toHaveBeenCalled()
  })

  it.each([
    ['install'],
    ['add', 'example'],
    ['rm', 'example'],
    ['dedupe'],
    ['prune'],
    ['exec', '--', 'example'],
    ['audit', 'fix'],
  ])('resolves a token for npm scans: %s', async (...args) => {
    await shadowNpmBin(args)

    expect(mockResolveDefaultApiToken).toHaveBeenCalledOnce()
    expect(mockSpawn.mock.results[0]?.value.process.send).toHaveBeenCalledWith({
      SOCKET_IPC_HANDSHAKE: expect.objectContaining({
        SOCKET_CLI_SHADOW_API_TOKEN: 'test-token',
      }),
    })
  })

  it('should handle readonly array correctly', async () => {
    const args: readonly string[] = ['install', '--no-progress'] as const
    const result = await shadowNpmBin(args)

    expect(result).toHaveProperty('spawnPromise')
    expect(mockSpawn).toHaveBeenCalled()
  })

  it('should not throw "findLast is not a function" error', async () => {
    // This test specifically validates the fix for issue #911.
    // The bug was caused by passing a string instead of an array,
    // which made rawBinArgs.findLast() fail because strings don't
    // have the findLast method.
    const args = ['install', '--progress']

    await expect(shadowNpmBin(args)).resolves.toHaveProperty('spawnPromise')
  })

  it('should correctly identify progress flags using findLast', async () => {
    // Test that findLast correctly finds the last progress flag.
    const args = ['install', '--progress', '--no-progress']
    await shadowNpmBin(args)

    // Verify spawn was called - the actual flag processing happens inside.
    expect(mockSpawn).toHaveBeenCalled()
    const spawnArgs = mockSpawn.mock.calls[0][1] as string[]

    // Should include --no-progress in the final args since it was last.
    expect(spawnArgs).toContain('--no-progress')
  })

  it('always passes --node-options without permission flags', async () => {
    vi.stubEnv('NODE_OPTIONS', '')
    await shadowNpmBin(['install'])
    vi.unstubAllEnvs()

    const spawnArgs = mockSpawn.mock.calls[0][1] as string[]
    expect(spawnArgs.filter(a => a.startsWith('--node-options='))).toEqual([
      '--node-options=',
    ])
  })

  it('passes the merged node options last, before the terminator', async () => {
    vi.stubEnv('NODE_OPTIONS', '--enable-source-maps')
    await shadowNpmBin([
      'install',
      '--node-options',
      '--trace-warnings',
      '--',
      'arg',
    ])
    vi.unstubAllEnvs()

    const spawnArgs = mockSpawn.mock.calls[0][1] as string[]
    expect(spawnArgs.slice(-3)).toEqual([
      '--node-options=--enable-source-maps --trace-warnings',
      '--',
      'arg',
    ])
  })

  it.each(['--enable-source-maps', ''])(
    'uses the caller-supplied NODE_OPTIONS value %j for npm scripts',
    async nodeOptions => {
      vi.stubEnv('NODE_OPTIONS', '--trace-warnings')
      try {
        await shadowNpmBin(['install'], { env: { NODE_OPTIONS: nodeOptions } })
      } finally {
        vi.unstubAllEnvs()
      }

      const spawnArgs = mockSpawn.mock.calls[0][1] as string[]
      expect(spawnArgs.at(-1)).toBe(`--node-options=${nodeOptions}`)
      expect(mockSpawn.mock.calls[0][2]).toMatchObject({
        env: { NODE_OPTIONS: nodeOptions },
      })
    },
  )

  it('sends the scan token only to the npm scanner over IPC', async () => {
    vi.stubEnv('SOCKET_CLI_API_TOKEN', 'test-token')
    vi.stubEnv('socket_cli_api_key', 'test-token')
    try {
      await shadowNpmBin(['install'], {
        env: {
          NODE_ENV: 'test',
          SOCKET_CLI_CONFIG: '{"apiToken":"test-token"}',
          SOCKET_SECURITY_API_KEY: 'test-token',
          SOCKET_SECURITY_API_TOKEN: 'test-token',
        },
      })
      expect(process.env['SOCKET_CLI_API_TOKEN']).toBe('test-token')
    } finally {
      vi.unstubAllEnvs()
    }

    expect(mockSpawn.mock.calls[0]?.[2].env).toMatchObject({
      NODE_ENV: 'test',
      SOCKET_CLI_API_TOKEN: undefined,
      SOCKET_CLI_CONFIG: undefined,
      SOCKET_SECURITY_API_KEY: undefined,
      SOCKET_SECURITY_API_TOKEN: undefined,
      socket_cli_api_key: undefined,
    })
    expect(JSON.stringify(mockSpawn.mock.calls[0]?.[2].env)).not.toContain(
      'proxy.example.test',
    )
    const send = mockSpawn.mock.results[0]?.value.process.send
    expect(send).toHaveBeenCalledWith({
      SOCKET_IPC_HANDSHAKE: expect.objectContaining({
        SOCKET_CLI_SHADOW_API_PROXY: 'http://proxy.example.test:8080',
        SOCKET_CLI_SHADOW_API_TOKEN: 'test-token',
      }),
    })
  })
})
