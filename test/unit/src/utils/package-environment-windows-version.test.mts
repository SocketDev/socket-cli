import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  existsSyncMock,
  findUpMock,
  npmExecPath,
  resolveBinPathSyncMock,
  spawnMock,
  whichBinMock,
} = vi.hoisted(() => ({
  existsSyncMock: vi.fn((_file: unknown) => false),
  findUpMock: vi.fn<() => Promise<string | undefined>>(async () => undefined),
  npmExecPath: { value: '/fake/npm-cli.js' },
  resolveBinPathSyncMock: vi.fn(() => '/fake/npm-cli.js'),
  spawnMock: vi.fn(async () => ({ stdout: '11.6.0' })),
  whichBinMock: vi.fn(
    async (_name: string): Promise<string | undefined> => 'npm',
  ),
}))

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, existsSync: existsSyncMock }
})

vi.mock('../../../../src/utils/spawn.mts', () => ({
  spawn: spawnMock,
}))

vi.mock('../../../../src/utils/bin.mts', () => ({
  resolveBinPathSync: resolveBinPathSyncMock,
  whichBin: whichBinMock,
}))

vi.mock('../../../../src/utils/fs.mts', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../../src/utils/fs.mts')>()),
  findUp: findUpMock,
}))

// Mock constants to simulate Windows platform for these tests.
vi.mock('../../../../src/constants.mts', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../../../../src/constants.mts')>()
  return {
    ...actual,
    default: new Proxy(actual.default, {
      get(target, key, receiver) {
        if (key === 'WIN32') {
          return true
        }
        if (key === 'pnpmExecPath') {
          return '/tools/pnpm.cmd'
        }
        if (key === 'npmExecPath') {
          return npmExecPath.value
        }
        return Reflect.get(target, key, receiver)
      },
    }),
  }
})

const { detectPackageEnvironment } = await import(
  '../../../../src/utils/package-environment.mts'
)

describe('detectPackageEnvironment - Windows package manager versions', () => {
  beforeEach(() => {
    existsSyncMock.mockReset().mockReturnValue(false)
    npmExecPath.value = '/fake/npm-cli.js'
    resolveBinPathSyncMock.mockReset().mockReturnValue('/fake/npm-cli.js')
    spawnMock.mockReset().mockResolvedValue({ stdout: '11.6.0' })
    whichBinMock.mockReset().mockResolvedValue('npm')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('runs the pnpm shim directly in the native CLI', async () => {
    vi.stubEnv('SOCKET_SEA_BUILD', 'true')
    findUpMock.mockResolvedValueOnce('/project/pnpm-lock.yaml')
    existsSyncMock.mockImplementation(file => file === '/tools/pnpm.cmd')
    resolveBinPathSyncMock.mockReturnValue('/tools/pnpm.cjs')
    spawnMock.mockResolvedValue({ stdout: '12.0.0' })

    const details = await detectPackageEnvironment({ cwd: '/project' })

    expect(details.agent).toBe('pnpm')
    expect(details.agentVersion?.major).toBe(12)
    expect(spawnMock).toHaveBeenCalledWith('/tools/pnpm.cmd', ['--version'], {
      cwd: '/project',
    })
  })

  it('detects npm version when resolved to JS entrypoint', async () => {
    spawnMock.mockClear()
    resolveBinPathSyncMock.mockClear()
    whichBinMock.mockClear()
    resolveBinPathSyncMock.mockReturnValue('/fake/npm-cli.js')
    spawnMock.mockResolvedValue({ stdout: '11.6.0' })

    const details = await detectPackageEnvironment({ cwd: process.cwd() })

    expect(details.agent).toBe('npm')
    expect(details.agentVersion?.major).toBe(11)

    expect(spawnMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.arrayContaining(['/fake/npm-cli.js', '--version']),
      expect.objectContaining({ cwd: process.cwd() }),
    )
  })

  it('falls back to direct spawn when resolveBinPathSync fails', async () => {
    spawnMock.mockClear()
    resolveBinPathSyncMock.mockClear()
    whichBinMock.mockClear()
    resolveBinPathSyncMock.mockImplementation(() => {
      throw new Error('Resolution failed')
    })
    spawnMock.mockResolvedValue({ stdout: '10.5.0' })

    const details = await detectPackageEnvironment({ cwd: process.cwd() })

    expect(details.agent).toBe('npm')
    expect(details.agentVersion?.major).toBe(10)

    expect(spawnMock).toHaveBeenCalledWith(expect.any(String), ['--version'], {
      cwd: process.cwd(),
    })
  })

  it('uses direct spawn when resolved to non-JS executable', async () => {
    spawnMock.mockClear()
    resolveBinPathSyncMock.mockClear()
    whichBinMock.mockClear()
    resolveBinPathSyncMock.mockReturnValue('/fake/npm.cmd')
    spawnMock.mockResolvedValue({ stdout: '9.8.1' })

    const details = await detectPackageEnvironment({ cwd: process.cwd() })

    expect(details.agent).toBe('npm')
    expect(details.agentVersion?.major).toBe(9)

    expect(spawnMock).toHaveBeenCalledWith(expect.any(String), ['--version'], {
      cwd: process.cwd(),
    })
  })

  it('keeps a relative npm command instead of looking for a Windows shim', async () => {
    npmExecPath.value = 'npm'
    existsSyncMock.mockImplementation(file => file === 'npm')

    const details = await detectPackageEnvironment({ cwd: process.cwd() })

    expect(details.agentExecPath).toBe('npm')
  })

  it('preserves an absolute executable path that already has an extension', async () => {
    npmExecPath.value = '/tools/npm.exe'
    existsSyncMock.mockImplementation(file => file === '/tools/npm.exe')

    const details = await detectPackageEnvironment({ cwd: process.cwd() })

    expect(details.agentExecPath).toBe('/tools/npm.exe')
  })

  it('keeps a path whose basename is not npm instead of appending a shim', async () => {
    npmExecPath.value = '/tools/npm/nested'
    existsSyncMock.mockImplementation(file => file === '/tools/npm/nested')

    const details = await detectPackageEnvironment({ cwd: process.cwd() })

    expect(details.agentExecPath).toBe('/tools/npm/nested')
  })

  it('uses the npm cmd shim next to its configured extensionless path when present', async () => {
    npmExecPath.value = '/tools/npm'
    const cmdShim = path.join(path.dirname(npmExecPath.value), 'npm.cmd')
    existsSyncMock.mockImplementation(file => file === cmdShim)

    const details = await detectPackageEnvironment({ cwd: process.cwd() })

    expect(details.agentExecPath).toBe(cmdShim)
  })

  it('falls back to the original extensionless path when its cmd shim is missing', async () => {
    npmExecPath.value = '/tools/npm'
    existsSyncMock.mockImplementation(file => file === '/tools/npm')

    const details = await detectPackageEnvironment({ cwd: process.cwd() })

    expect(details.agentExecPath).toBe('/tools/npm')
  })

  it('uses npm.cmd next to Node when the configured npm path is unavailable', async () => {
    const nodeNpmCmd = path.join(path.dirname(process.execPath), 'npm.cmd')
    existsSyncMock.mockImplementation(file => file === nodeNpmCmd)

    const details = await detectPackageEnvironment({ cwd: process.cwd() })

    expect(details.agentExecPath).toBe(nodeNpmCmd)
  })

  it('uses an extensionless npm beside Node when no cmd shim is installed', async () => {
    const nodeNpm = path.join(path.dirname(process.execPath), 'npm')
    existsSyncMock.mockImplementation(file => file === nodeNpm)

    const details = await detectPackageEnvironment({ cwd: process.cwd() })

    expect(details.agentExecPath).toBe(nodeNpm)
  })

  it('falls back to the npm command name when no executable path is found', async () => {
    whichBinMock.mockResolvedValue(undefined)

    const details = await detectPackageEnvironment({ cwd: process.cwd() })

    expect(details.agentExecPath).toBe('npm')
  })
})
