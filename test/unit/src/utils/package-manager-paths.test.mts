import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockFindBinPathDetails = vi.hoisted(() => vi.fn())
const mockLogger = vi.hoisted(() => ({ fail: vi.fn() }))

vi.mock('../../../../src/utils/path-resolve.mts', () => ({
  findBinPathDetailsSync: mockFindBinPathDetails,
}))
vi.mock('../../../../src/utils/logger.mts', () => ({ logger: mockLogger }))

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  process.exitCode = 0
})

describe('PNPM executable path resolution', () => {
  it('caches the resolved executable details across path queries', async () => {
    mockFindBinPathDetails.mockReturnValue({
      name: 'pnpm',
      path: '/tools/pnpm',
      shadowed: false,
    })
    const paths = await import('../../../../src/utils/pnpm-paths.mts')

    expect(paths.getPnpmBinPathDetails()).toEqual({
      name: 'pnpm',
      path: '/tools/pnpm',
      shadowed: false,
    })
    expect(paths.getPnpmBinPath()).toBe('/tools/pnpm')
    expect(paths.isPnpmBinPathShadowed()).toBe(false)
    expect(mockFindBinPathDetails).toHaveBeenCalledOnce()
  })

  it('exits with a clear message when pnpm cannot be located', async () => {
    mockFindBinPathDetails.mockReturnValue({
      name: 'pnpm',
      path: '',
      shadowed: false,
    })
    const paths = await import('../../../../src/utils/pnpm-paths.mts')
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never)

    try {
      expect(() => paths.getPnpmBinPath()).toThrow('process.exit called')
      expect(exit).toHaveBeenCalledWith(127)
      expect(mockLogger.fail).toHaveBeenCalledWith(
        expect.stringContaining('unable to locate pnpm'),
      )
    } finally {
      exit.mockRestore()
    }
  })
})

describe('Yarn executable path resolution', () => {
  it('reports a shadowed Yarn executable using cached path details', async () => {
    mockFindBinPathDetails.mockReturnValue({
      name: 'yarn',
      path: '/tools/yarn',
      shadowed: true,
    })
    const paths = await import('../../../../src/utils/yarn-paths.mts')

    expect(paths.getYarnBinPath()).toBe('/tools/yarn')
    expect(paths.isYarnBinPathShadowed()).toBe(true)
    expect(mockFindBinPathDetails).toHaveBeenCalledWith('yarn')
    expect(mockFindBinPathDetails).toHaveBeenCalledOnce()
  })

  it('exits with a clear message when yarn cannot be located', async () => {
    mockFindBinPathDetails.mockReturnValue({
      name: 'yarn',
      path: '',
      shadowed: false,
    })
    const paths = await import('../../../../src/utils/yarn-paths.mts')
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never)

    try {
      expect(() => paths.getYarnBinPath()).toThrow('process.exit called')
      expect(exit).toHaveBeenCalledWith(127)
      expect(mockLogger.fail).toHaveBeenCalledWith(
        expect.stringContaining('unable to locate yarn'),
      )
    } finally {
      exit.mockRestore()
    }
  })
})
