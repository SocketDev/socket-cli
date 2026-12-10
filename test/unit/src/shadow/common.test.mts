import { describe, expect, it, vi } from 'vitest'

const mockGetAlertsMapFromPurls = vi.hoisted(() => vi.fn())

vi.mock('../../../../src/utils/alerts-map.mts', () => ({
  getAlertsMapFromPurls: mockGetAlertsMapFromPurls,
}))

import { scanPackagesAndLogAlerts } from '../../../../src/shadow/common.mts'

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
