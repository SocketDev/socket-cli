import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockSpawn = vi.hoisted(() => vi.fn())
const mockResolveBinPathSync = vi.hoisted(() =>
  vi.fn((bin: string) => `/resolved/${bin}`),
)
const mockGetNpmBinPath = vi.hoisted(() => vi.fn(() => '/npm/bin/npm-cli.js'))
const mockIsDebug = vi.hoisted(() => vi.fn(() => false))
const mockIpcSend = vi.hoisted(() => vi.fn())

vi.mock('../../../../../src/constants.mts', () => ({
  default: {
    execPath: '/node',
    nodeNoWarningsFlags: ['--no-warnings'],
    nodeDebugFlags: ['--inspect=0'],
    nodeHardenFlags: ['--disable-proto=throw'],
    nodeMemoryFlags: ['--max-old-space-size=4096'],
    ENV: { INLINED_SOCKET_CLI_SENTRY_BUILD: false },
    shadowNpmInjectPath: '/socket/agent/npm/inject.js',
    processEnv: { SOCKET_SHADOWED_NPM: '1' },
    SOCKET_IPC_HANDSHAKE: 'socket-handshake',
    SOCKET_CLI_SHADOW_BIN: 'shadow-bin',
    SOCKET_CLI_SHADOW_PROGRESS: 'show-progress',
  },
  FLAG_LOGLEVEL: '--loglevel',
  NPM: 'npm',
}))

vi.mock('../../../../../src/utils/agent.mts', () => ({
  isNpmAuditFlag: (arg: string) => arg === '--audit' || arg === '--no-audit',
  isNpmFundFlag: (arg: string) => arg === '--fund' || arg === '--no-fund',
  isNpmLoglevelFlag: (arg: string) =>
    arg === '--loglevel' || arg.startsWith('--loglevel='),
  isNpmProgressFlag: (arg: string) =>
    arg === '--progress' || arg === '--no-progress',
}))
vi.mock('../../../../../src/utils/bin.mts', () => ({
  resolveBinPathSync: mockResolveBinPathSync,
}))
vi.mock('../../../../../src/utils/debug.mts', () => ({ isDebug: mockIsDebug }))
vi.mock('../../../../../src/utils/npm-paths.mts', () => ({
  getNpmBinPath: mockGetNpmBinPath,
}))
vi.mock('../../../../../src/utils/spawn.mts', () => ({ spawn: mockSpawn }))

import { shadowNpmInstall } from '../../../../../src/shadow/npm/install.mts'

function spawnResult() {
  const result = Promise.resolve({
    cmd: '/node',
    args: [],
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  }) as ReturnType<typeof mockSpawn>
  result.process = { send: mockIpcSend } as never
  result.stdin = null
  return result
}

describe('shadowed npm install arguments', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('uses the configured npm executable and removes duplicate audit and progress flags', () => {
    mockSpawn.mockReturnValueOnce(spawnResult())

    shadowNpmInstall({
      args: ['--audit', '--fund', '--progress', '--no-progress', 'left-pad'],
    })

    expect(mockGetNpmBinPath).toHaveBeenCalledOnce()
    expect(mockResolveBinPathSync).toHaveBeenCalledWith('/npm/bin/npm-cli.js')
    expect(mockSpawn).toHaveBeenCalledWith(
      '/node',
      [
        '--no-warnings',
        '--inspect=0',
        '--disable-proto=throw',
        '--max-old-space-size=4096',
        '--require',
        '/socket/agent/npm/inject.js',
        '/resolved//npm/bin/npm-cli.js',
        'install',
        '--no-audit',
        '--no-fund',
        '--no-progress',
        '--loglevel',
        'silent',
        'left-pad',
      ],
      expect.objectContaining({
        env: expect.objectContaining({ SOCKET_SHADOWED_NPM: '1' }),
        stdio: 'pipe',
      }),
    )
  })

  it('preserves npm options after the separator and honors an explicit log level', () => {
    mockSpawn.mockReturnValueOnce(spawnResult())

    shadowNpmInstall({
      agentExecPath: '/custom/npm',
      args: ['--loglevel=warn', '--audit', '--', '--fund', '--progress'],
      stdio: 'inherit',
    })

    const args = mockSpawn.mock.calls[0]![1] as string[]
    expect(args).toContain('/resolved//custom/npm')
    expect(args).toContain('--loglevel=warn')
    expect(args).not.toContain('--loglevel')
    expect(args.slice(args.indexOf('--'))).toEqual([
      '--',
      '--fund',
      '--progress',
    ])
    expect(mockSpawn.mock.calls[0]![2]).toMatchObject({
      stdio: ['inherit', 'inherit', 'inherit'],
    })
  })

  it('adds IPC stdio and sends the socket handshake with the chosen progress setting', () => {
    mockSpawn.mockReturnValueOnce(spawnResult())
    const ipc = { requestId: 'request-1' }

    shadowNpmInstall({
      agentExecPath: '/custom/npm',
      args: ['--no-progress', 'install'],
      ipc,
      stdio: 'ignore',
    })

    expect(mockSpawn.mock.calls[0]![2]).toMatchObject({
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    })
    expect(mockIpcSend).toHaveBeenCalledWith({
      'socket-handshake': {
        'shadow-bin': 'npm',
        'show-progress': false,
        requestId: 'request-1',
      },
    })
  })

  it('appends IPC to an existing stdio array and does not duplicate it', () => {
    mockSpawn.mockReturnValue(spawnResult())
    const ipc = { requestId: 'request-2' }

    shadowNpmInstall({
      agentExecPath: '/custom/npm',
      ipc,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    expect(mockSpawn.mock.calls[0]![2]).toMatchObject({
      stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
    })

    shadowNpmInstall({
      agentExecPath: '/custom/npm',
      ipc,
      stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
    })
    expect(mockSpawn.mock.calls[1]![2]).toMatchObject({
      stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
    })
    expect(mockIpcSend).toHaveBeenCalledTimes(2)
  })

  it('uses debug output and accepts an object-like IPC payload', () => {
    mockIsDebug.mockReturnValueOnce(true)
    mockSpawn.mockReturnValueOnce(spawnResult())

    shadowNpmInstall({
      agentExecPath: '/custom/npm',
      args: ['--fund', 'install'],
      ipc: [],
    })

    const args = mockSpawn.mock.calls[0]![1] as string[]
    expect(args).not.toContain('silent')
    expect(mockIpcSend).toHaveBeenCalledWith({
      'socket-handshake': {
        'shadow-bin': 'npm',
        'show-progress': true,
      },
    })
  })
})
