import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getYarnBinPath, spawnSync } = vi.hoisted(() => ({
  getYarnBinPath: vi.fn(() => '/test/bin/yarn'),
  spawnSync: vi.fn(),
}))

vi.mock('../../../../src/utils/yarn-paths.mts', () => ({ getYarnBinPath }))
vi.mock('../../../../src/utils/spawn-sync.mts', () => ({ spawnSync }))
vi.mock('../../../../src/constants.mts', () => ({
  default: { WIN32: false },
  FLAG_VERSION: '--version',
  UTF8: 'utf8',
}))

describe('Yarn generation detection', () => {
  beforeEach(() => {
    vi.resetModules()
    getYarnBinPath.mockReset().mockReturnValue('/test/bin/yarn')
    spawnSync.mockReset()
  })

  it('recognizes Yarn Berry from a successful major version 2 response', async () => {
    spawnSync.mockReturnValue({ status: 0, stdout: Buffer.from('4.2.0\n') })
    const { isYarnBerry } = await import(
      '../../../../src/utils/yarn-version.mts'
    )

    expect(isYarnBerry()).toBe(true)
    expect(isYarnBerry()).toBe(true)
    expect(spawnSync).toHaveBeenCalledTimes(1)
    expect(spawnSync).toHaveBeenCalledWith('/test/bin/yarn', ['--version'], {
      encoding: 'utf8',
      shell: false,
    })
  })

  it('treats a successful Yarn 1 version as Classic', async () => {
    spawnSync.mockReturnValue({ status: 0, stdout: Buffer.from('1.22.22') })
    const { isYarnBerry } = await import(
      '../../../../src/utils/yarn-version.mts'
    )

    expect(isYarnBerry()).toBe(false)
  })

  it('treats a failed version command as Classic', async () => {
    spawnSync.mockReturnValue({ status: 1, stdout: Buffer.from('') })
    const { isYarnBerry } = await import(
      '../../../../src/utils/yarn-version.mts'
    )

    expect(isYarnBerry()).toBe(false)
  })

  it('falls back to Classic when Yarn cannot be located', async () => {
    getYarnBinPath.mockImplementation(() => {
      throw new Error('yarn not found')
    })
    const { isYarnBerry } = await import(
      '../../../../src/utils/yarn-version.mts'
    )

    expect(isYarnBerry()).toBe(false)
  })
})
