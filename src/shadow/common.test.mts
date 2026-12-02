import { describe, expect, it, vi } from 'vitest'

const mockGetAlertsMapFromPurls = vi.hoisted(() => vi.fn())

vi.mock('../utils/alerts-map.mts', () => ({
  getAlertsMapFromPurls: mockGetAlertsMapFromPurls,
}))

import { scanPackagesAndLogAlerts } from './common.mts'

describe('scanPackagesAndLogAlerts', () => {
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
