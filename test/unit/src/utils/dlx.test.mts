import { createRequire } from 'node:module'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import constants from '../../../../src/constants.mts'
import {
  spawnCdxgenDlx,
  spawnDlx,
  spawnSynpDlx,
} from '../../../../src/utils/dlx.mts'

import type { DlxPackageSpec } from '../../../../src/utils/dlx.mts'

const { findUpMock } = vi.hoisted(() => ({ findUpMock: vi.fn() }))
vi.mock('../../../../src/utils/fs.mts', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../../src/utils/fs.mts')>()),
  findUp: findUpMock,
}))

const require = createRequire(import.meta.url)

describe('utils/dlx', () => {
  describe('spawnDlx', () => {
    let mockShadowPnpmBin: ReturnType<typeof vi.fn>
    let mockShadowNpxBin: ReturnType<typeof vi.fn>
    let mockShadowYarnBin: ReturnType<typeof vi.fn>

    beforeEach(() => {
      // Create mock functions that return a promise with spawnPromise.
      const createMockBin = () =>
        vi.fn().mockResolvedValue({
          spawnPromise: Promise.resolve({ stdout: '', stderr: '' }),
        })

      mockShadowPnpmBin = createMockBin()
      mockShadowNpxBin = createMockBin()
      mockShadowYarnBin = createMockBin()
      findUpMock.mockReset().mockResolvedValue(undefined)

      // Mock the require calls for shadow binaries.
      vi.spyOn(require, 'resolve').mockImplementation((id: string) => {
        if (id === constants.shadowPnpmBinPath) {
          return id
        }
        if (id === constants.shadowNpxBinPath) {
          return id
        }
        if (id === constants.shadowYarnBinPath) {
          return id
        }
        throw new Error(`Unexpected require: ${id}`)
      })

      // @ts-ignore
      require.cache[constants.shadowPnpmBinPath] = {
        exports: mockShadowPnpmBin,
      }
      // @ts-ignore
      require.cache[constants.shadowNpxBinPath] = { exports: mockShadowNpxBin }
      // @ts-ignore
      require.cache[constants.shadowYarnBinPath] = {
        exports: mockShadowYarnBin,
      }
    })

    afterEach(() => {
      vi.restoreAllMocks()
      // Clean up require cache.
      // @ts-ignore
      delete require.cache[constants.shadowPnpmBinPath]
      // @ts-ignore
      delete require.cache[constants.shadowNpxBinPath]
      // @ts-ignore
      delete require.cache[constants.shadowYarnBinPath]
    })

    it('should place --silent before dlx for pnpm', async () => {
      const packageSpec: DlxPackageSpec = {
        name: '@coana-tech/cli',
        version: '1.0.0',
      }

      await spawnDlx(packageSpec, ['run', '/some/path'], {
        agent: 'pnpm',
        silent: true,
      })

      expect(mockShadowPnpmBin).toHaveBeenCalledTimes(1)
      const [spawnArgs] = mockShadowPnpmBin.mock.calls[0]

      // Verify that --silent comes before dlx.
      expect(spawnArgs[0]).toBe('--silent')
      expect(spawnArgs[1]).toBe('dlx')
      expect(spawnArgs[2]).toBe('@coana-tech/cli@1.0.0')
      expect(spawnArgs[3]).toBe('run')
      expect(spawnArgs[4]).toBe('/some/path')
    })

    it('should not add --silent for pnpm when silent is false', async () => {
      const packageSpec: DlxPackageSpec = {
        name: '@coana-tech/cli',
        version: '1.0.0',
      }

      await spawnDlx(packageSpec, ['run', '/some/path'], {
        agent: 'pnpm',
        silent: false,
      })

      expect(mockShadowPnpmBin).toHaveBeenCalledTimes(1)
      const [spawnArgs] = mockShadowPnpmBin.mock.calls[0]

      // Verify that --silent is not present.
      expect(spawnArgs[0]).toBe('dlx')
      expect(spawnArgs[1]).toBe('@coana-tech/cli@1.0.0')
      expect(spawnArgs[2]).toBe('run')
      expect(spawnArgs[3]).toBe('/some/path')
    })

    it('should place --silent after --yes for npm', async () => {
      const packageSpec: DlxPackageSpec = {
        name: '@coana-tech/cli',
        version: '1.0.0',
      }

      await spawnDlx(packageSpec, ['run', '/some/path'], {
        agent: 'npm',
        silent: true,
      })

      expect(mockShadowNpxBin).toHaveBeenCalledTimes(1)
      const [spawnArgs] = mockShadowNpxBin.mock.calls[0]

      // For npm/npx, --yes comes first, then --silent.
      expect(spawnArgs[0]).toBe('--yes')
      expect(spawnArgs[1]).toBe('--silent')
      expect(spawnArgs[2]).toBe('@coana-tech/cli@1.0.0')
      expect(spawnArgs[3]).toBe('run')
      expect(spawnArgs[4]).toBe('/some/path')
    })

    it('should set npm_config_ignore_pnpmfile env var for pnpm', async () => {
      const packageSpec: DlxPackageSpec = {
        name: '@coana-tech/cli',
        version: '1.0.0',
      }

      await spawnDlx(packageSpec, ['run', '/some/path'], { agent: 'pnpm' })

      expect(mockShadowPnpmBin).toHaveBeenCalledTimes(1)
      const [, options] = mockShadowPnpmBin.mock.calls[0]

      // The target project's `.pnpmfile.cjs` must be ignored so a broken hook
      // (e.g. a require of an unresolved Git LFS pointer) cannot crash the
      // `pnpm dlx` launcher before the tool starts.
      expect(options.env).toBeDefined()
      expect(options.env.npm_config_ignore_pnpmfile).toBe('true')
    })

    it('should not add --silent by default', async () => {
      const packageSpec: DlxPackageSpec = {
        name: '@coana-tech/cli',
        version: '1.0.0',
      }

      await spawnDlx(packageSpec, ['run', '/some/path'], { agent: 'pnpm' })

      expect(mockShadowPnpmBin).toHaveBeenCalledTimes(1)
      const [spawnArgs] = mockShadowPnpmBin.mock.calls[0]

      expect(spawnArgs[0]).toBe('dlx')
      expect(spawnArgs[1]).toBe('@coana-tech/cli@1.0.0')
    })

    it('preserves caller environment while disabling pnpm hooks', async () => {
      await spawnDlx({ name: 'tool', version: '2.0.0' }, ['--help'], {
        agent: 'pnpm',
        env: { CUSTOM_SETTING: 'kept' },
      })

      const [, options] = mockShadowPnpmBin.mock.calls[0]
      expect(options.env).toEqual({
        CUSTOM_SETTING: 'kept',
        npm_config_ignore_pnpmfile: 'true',
      })
    })

    it('uses Yarn Berry dlx with quiet mode and node-modules linker', async () => {
      vi.spyOn(
        await import('../../../../src/utils/yarn-version.mts'),
        'isYarnBerry',
      ).mockReturnValue(true)

      await spawnDlx({ name: 'tool', version: '2.0.0' }, ['--help'], {
        agent: 'yarn',
        silent: true,
        env: { CUSTOM_SETTING: 'kept' },
      })

      expect(mockShadowYarnBin).toHaveBeenCalledWith(
        ['dlx', '--quiet', 'tool@2.0.0', '--help'],
        {
          env: { CUSTOM_SETTING: 'kept', YARN_NODE_LINKER: 'node-modules' },
        },
        undefined,
      )
    })

    it('keeps Yarn Berry output visible when silent mode is disabled', async () => {
      vi.spyOn(
        await import('../../../../src/utils/yarn-version.mts'),
        'isYarnBerry',
      ).mockReturnValue(true)

      await spawnDlx({ name: 'tool', version: '2.0.0' }, ['--help'], {
        agent: 'yarn',
      })

      expect(mockShadowYarnBin.mock.calls[0]?.[0]).toEqual([
        'dlx',
        'tool@2.0.0',
        '--help',
      ])
    })

    it('uses npx for Yarn Classic and forwards spawn extras', async () => {
      vi.spyOn(
        await import('../../../../src/utils/yarn-version.mts'),
        'isYarnBerry',
      ).mockReturnValue(false)
      const spawnExtra = { stdio: 'inherit' as const }

      await spawnDlx(
        { name: 'tool', version: '2.0.0' },
        ['--help'],
        { agent: 'yarn' },
        spawnExtra,
      )

      expect(mockShadowNpxBin).toHaveBeenCalledWith(
        ['--yes', 'tool@2.0.0', '--help'],
        {},
        spawnExtra,
      )
    })

    it('detects pnpm, Yarn, and npm from the nearest available lockfile', async () => {
      findUpMock.mockImplementation(async (fileName: string) =>
        fileName === 'pnpm-lock.yaml' ? '/repo/pnpm-lock.yaml' : undefined,
      )
      await spawnDlx({ name: 'tool', version: '1' }, [])
      expect(mockShadowPnpmBin).toHaveBeenCalledOnce()

      findUpMock.mockReset()
      findUpMock.mockImplementation(async (fileName: string) =>
        fileName === 'yarn.lock' ? '/repo/yarn.lock' : undefined,
      )
      vi.spyOn(
        await import('../../../../src/utils/yarn-version.mts'),
        'isYarnBerry',
      ).mockReturnValue(false)
      await spawnDlx({ name: 'tool', version: '1' }, [])
      expect(mockShadowNpxBin).toHaveBeenCalledOnce()

      findUpMock.mockReset()
      findUpMock.mockImplementation(async (fileName: string) =>
        fileName === 'package-lock.json'
          ? '/repo/package-lock.json'
          : undefined,
      )
      await spawnDlx({ name: 'tool', version: '1' }, [])
      expect(mockShadowNpxBin).toHaveBeenCalledTimes(2)
    })

    it('uses npm when no lockfile exists', async () => {
      findUpMock.mockResolvedValue(undefined)

      await spawnDlx({ name: 'tool', version: '1' }, [])

      expect(mockShadowNpxBin).toHaveBeenCalledWith(
        ['--yes', 'tool@1'],
        {},
        undefined,
      )
    })

    it('rejects standalone runtime execution before checking lockfiles', async () => {
      const seaRuntime = await import('../../../../src/sea/runtime.mts')
      vi.spyOn(seaRuntime, 'isSea').mockReturnValue(true)
      await expect(
        spawnDlx({ name: 'tool', version: '1' }, []),
      ).rejects.toThrow('runtime package installation is disabled')
      expect(findUpMock).not.toHaveBeenCalled()
      expect(mockShadowNpxBin).not.toHaveBeenCalled()
    })

    it('pins cdxgen and synp helper versions and defaults both to silent mode', async () => {
      await spawnCdxgenDlx(['bom'], { agent: 'npm' })
      await spawnSynpDlx(['--help'], { agent: 'npm' })

      expect(mockShadowNpxBin.mock.calls[0][0]).toEqual([
        '--yes',
        '--silent',
        `@cyclonedx/cdxgen@${constants.ENV.INLINED_SOCKET_CLI_CYCLONEDX_CDXGEN_VERSION}`,
        'bom',
      ])
      expect(mockShadowNpxBin.mock.calls[1][0]).toEqual([
        '--yes',
        '--silent',
        `synp@${constants.ENV.INLINED_SOCKET_CLI_SYNP_VERSION}`,
        '--help',
      ])
    })
  })
})
