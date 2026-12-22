import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it, vi } from 'vitest'

const mockGetAlertsMapFromPurls = vi.hoisted(() => vi.fn())

vi.mock('../../../../src/utils/alerts-map.mts', () => ({
  getAlertsMapFromPurls: mockGetAlertsMapFromPurls,
}))

import { scanPackagesAndLogAlerts } from '../../../../src/shadow/common.mts'
import { logger } from '../../../../src/utils/logger.mts'

describe('scanPackagesAndLogAlerts', () => {
  it('scans only dlx package options before the argument terminator', async () => {
    mockGetAlertsMapFromPurls.mockResolvedValue(new Map())
    const result = await scanPackagesAndLogAlerts({
      acceptRisks: false,
      command: 'dlx',
      cwd: new URL('.', import.meta.url),
      dlxCommands: new Set(['dlx']),
      installCommands: new Set(),
      dlxFlags: { package: new Set(['--package']), withValue: new Set() },
      managerName: 'pnpm',
      rawArgs: ['dlx', '--package=example@1.0.0', '--', 'ignore-me'],
      viewAllRisks: false,
    })
    expect(result.shouldExit).toBe(false)
    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/example@1.0.0'],
      expect.any(Object),
    )
  })

  it('continues when the package scan service is unavailable', async () => {
    mockGetAlertsMapFromPurls.mockRejectedValueOnce(
      new Error('service unavailable'),
    )
    await expect(
      scanPackagesAndLogAlerts({
        acceptRisks: false,
        command: 'add',
        installCommands: new Set(['add']),
        managerName: 'npm',
        rawArgs: ['add', 'example'],
        viewAllRisks: false,
      }),
    ).resolves.toEqual({ shouldExit: false })
  })

  it('scans npm alias arguments using the target package PURL', async () => {
    mockGetAlertsMapFromPurls.mockResolvedValue(new Map())

    await scanPackagesAndLogAlerts({
      acceptRisks: false,
      command: 'add',
      installCommands: new Set(['add']),
      managerName: 'npm',
      rawArgs: ['npm', 'alias@npm:real-package@1.2.3'],
    })

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/real-package@1.2.3'],
      expect.any(Object),
    )
  })
})

describe('registry scan inputs', () => {
  it('does not send or log a dlx download URL', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => logger)
    mockGetAlertsMapFromPurls.mockClear()
    try {
      await scanPackagesAndLogAlerts({
        acceptRisks: false,
        command: 'dlx',
        dlxCommands: new Set(['dlx']),
        installCommands: new Set(),
        managerName: 'pnpm',
        rawArgs: ['dlx', 'https://example.test/file.tgz?token=private'],
        viewAllRisks: false,
      })
      expect(mockGetAlertsMapFromPurls).not.toHaveBeenCalled()
      expect(warn).toHaveBeenCalledOnce()
      expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('private'))
    } finally {
      warn.mockRestore()
    }
  })

  it.each([['apps/*'], [{ packages: ['apps/*'] }]])(
    'reads a named Yarn workspace from %j',
    async patterns => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-yarn-'))
      const member = path.join(root, 'apps', 'web')
      const write = async (dir: string, pkg: object) => {
        await fs.mkdir(dir, { recursive: true })
        await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify(pkg))
      }
      try {
        await write(root, {
          workspaces: typeof patterns === 'string' ? [patterns] : patterns,
          dependencies: { rootdep: '1' },
        })
        await write(member, {
          name: '@team/client',
          dependencies: {
            one: '1.2.3',
            local: 'file:../private',
            url: 'https://example.test/file?token=private',
          },
        })
        await write(path.join(root, 'apps', 'other'), {
          name: 'other',
          dependencies: { otherdep: '2' },
        })
        mockGetAlertsMapFromPurls.mockReset().mockResolvedValue(new Map())
        const options = {
          acceptRisks: false,
          command: 'install',
          installCommands: new Set(['install']),
          managerName: 'yarn',
          rawArgs: ['install'],
          viewAllRisks: false,
        }
        await scanPackagesAndLogAlerts({
          ...options,
          cwd: member,
          workspace: '@team/client',
        })
        expect(mockGetAlertsMapFromPurls).toHaveBeenCalledExactlyOnceWith(
          ['pkg:npm/one@1.2.3'],
          expect.any(Object),
        )
        mockGetAlertsMapFromPurls.mockClear()
        await scanPackagesAndLogAlerts({ ...options, cwd: root })
        expect(mockGetAlertsMapFromPurls.mock.calls[0]?.[0].sort()).toEqual([
          'pkg:npm/one@1.2.3',
          'pkg:npm/otherdep@2',
          'pkg:npm/rootdep@1',
        ])
      } finally {
        await fs.rm(root, { recursive: true, force: true })
      }
    },
  )
})
