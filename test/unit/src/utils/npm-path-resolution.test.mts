import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  mockExistsSync,
  mockFindBinPathDetails,
  mockFindNpmDirPath,
  mockNpmHome,
  mockResolveBinPath,
} = vi.hoisted(() => ({
  mockExistsSync: vi.fn(() => false),
  mockFindBinPathDetails: vi.fn(),
  mockFindNpmDirPath: vi.fn(),
  mockNpmHome: { value: '/configured/npm' as string | undefined },
  mockResolveBinPath: vi.fn((filepath: string) => filepath),
}))

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, existsSync: mockExistsSync }
})
vi.mock('../../../../src/utils/bin.mts', () => ({
  resolveBinPathSync: mockResolveBinPath,
}))
vi.mock('../../../../src/utils/path-resolve.mts', () => ({
  findBinPathDetailsSync: mockFindBinPathDetails,
  findNpmDirPathSync: mockFindNpmDirPath,
}))
vi.mock('../../../../src/constants.mts', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../../../../src/constants.mts')>()
  return {
    ...actual,
    default: {
      ...actual.default,
      ENV: {
        ...actual.default.ENV,
        get SOCKET_CLI_NPM_PATH() {
          return mockNpmHome.value
        },
      },
    },
  }
})

const volumeRoot = path.parse(process.cwd()).root
const npmWrapper = path.join(volumeRoot, 'tools', 'npm-wrapper')
const npmInstall = path.join(volumeRoot, 'tools', 'npm-install')
const configuredNpm = path.join(volumeRoot, 'configured', 'npm')

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  mockExistsSync.mockReturnValue(false)
  mockFindBinPathDetails.mockImplementation((name: string) => ({
    name,
    path: '',
    shadowed: false,
  }))
  mockFindNpmDirPath.mockReturnValue(undefined)
  mockNpmHome.value = configuredNpm
  mockResolveBinPath.mockImplementation((filepath: string) => filepath)
  process.exitCode = 0
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('npm and npx executable resolution', () => {
  it('prefers the JavaScript CLI entry inside an npm wrapper installation', async () => {
    mockFindBinPathDetails.mockReturnValue({
      name: 'npm',
      path: npmWrapper,
      shadowed: true,
    })
    mockFindNpmDirPath.mockReturnValue(npmInstall)
    mockExistsSync.mockImplementation(
      (filepath: unknown) =>
        filepath === path.join(npmInstall, 'bin', 'npm-cli.js'),
    )
    const paths = await import('../../../../src/utils/npm-paths.mts')

    expect(paths.getNpmBinPath()).toBe(
      path.join(npmInstall, 'bin', 'npm-cli.js'),
    )
    expect(paths.isNpmBinPathShadowed()).toBe(true)
    expect(mockFindBinPathDetails).toHaveBeenCalledOnce()
    expect(mockFindNpmDirPath).toHaveBeenCalledWith(npmWrapper)
  })

  it('keeps a non-JavaScript npm wrapper when its install has no CLI entry', async () => {
    mockFindBinPathDetails.mockReturnValue({
      name: 'npm',
      path: npmWrapper,
      shadowed: false,
    })
    mockFindNpmDirPath.mockReturnValue(npmInstall)
    const paths = await import('../../../../src/utils/npm-paths.mts')

    expect(paths.getNpmBinPath()).toBe(npmWrapper)
    expect(paths.isNpmBinPathShadowed()).toBe(false)
  })

  it('resolves npx once and exposes its shadowed state', async () => {
    mockFindBinPathDetails.mockReturnValue({
      name: 'npx',
      path: '/tools/npx',
      shadowed: true,
    })
    const paths = await import('../../../../src/utils/npm-paths.mts')

    expect(paths.getNpxBinPath()).toBe('/tools/npx')
    expect(paths.isNpxBinPathShadowed()).toBe(true)
    expect(mockFindBinPathDetails).toHaveBeenCalledOnce()
    expect(mockFindBinPathDetails).toHaveBeenCalledWith('npx')
  })

  it('uses an npm executable beside the active Node binary before searching PATH', async () => {
    mockExistsSync.mockImplementation(
      (filepath: unknown) =>
        filepath === path.join(path.dirname(process.execPath), 'npm'),
    )
    const paths = await import('../../../../src/utils/npm-paths.mts')

    expect(paths.getNpmBinPath()).toBe(
      path.join(path.dirname(process.execPath), 'npm'),
    )
    expect(mockFindBinPathDetails).not.toHaveBeenCalled()
  })

  it('falls back to PATH when resolving the npm shim beside Node fails', async () => {
    mockExistsSync.mockImplementation(
      (filepath: unknown) =>
        filepath === path.join(path.dirname(process.execPath), 'npm'),
    )
    mockResolveBinPath.mockImplementationOnce(() => {
      throw new Error('unrecognized npm shim')
    })
    mockFindBinPathDetails.mockReturnValue({
      name: 'npm',
      path: path.join(volumeRoot, 'tools', 'npm'),
      shadowed: false,
    })
    const paths = await import('../../../../src/utils/npm-paths.mts')

    expect(paths.getNpmBinPath()).toBe(path.join(volumeRoot, 'tools', 'npm'))
    expect(mockFindBinPathDetails).toHaveBeenCalledWith('npm')
  })

  it('uses the configured npm install directory when it cannot infer one from the executable', async () => {
    mockFindBinPathDetails.mockReturnValue({
      name: 'npm',
      path: path.join(volumeRoot, 'tools', 'npm'),
      shadowed: false,
    })
    mockExistsSync.mockImplementation(
      (filepath: unknown) =>
        filepath === path.join(configuredNpm, 'node_modules', 'npm'),
    )
    const paths = await import('../../../../src/utils/npm-paths.mts')

    expect(paths.getNpmDirPath()).toBe(configuredNpm)
    expect(typeof paths.getNpmRequire()).toBe('function')
  })

  it('reports when the npm install directory cannot be resolved or configured', async () => {
    mockNpmHome.value = undefined
    mockFindBinPathDetails.mockReturnValue({
      name: 'npm',
      path: path.join(volumeRoot, 'tools', 'npm'),
      shadowed: false,
    })
    const paths = await import('../../../../src/utils/npm-paths.mts')
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never)

    expect(() => paths.getNpmDirPath()).toThrow('process.exit called')
    expect(exit).toHaveBeenCalledWith(127)
  })

  it('exits with status 127 when npm cannot be located', async () => {
    const paths = await import('../../../../src/utils/npm-paths.mts')
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never)

    expect(() => paths.getNpmBinPath()).toThrow('process.exit called')
    expect(exit).toHaveBeenCalledWith(127)
  })

  it('exits with status 127 when npx cannot be located', async () => {
    const paths = await import('../../../../src/utils/npm-paths.mts')
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never)

    expect(() => paths.getNpxBinPath()).toThrow('process.exit called')
    expect(exit).toHaveBeenCalledWith(127)
  })
})
