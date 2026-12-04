import { beforeEach, describe, expect, it, vi } from 'vitest'

import { finalizeTier1Scan } from '../../../../../src/commands/scan/finalize-tier1-scan.mts'
import { sendApiRequest } from '../../../../../src/utils/api.mts'

vi.mock('../../../../../src/utils/api.mts', () => ({
  sendApiRequest: vi.fn(),
}))

describe('finalizing a tier 1 reachability scan', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('posts the scan ids, including a null report id for standalone scans', async () => {
    vi.mocked(sendApiRequest).mockResolvedValue({ ok: true, data: {} } as any)

    const result = await finalizeTier1Scan('reachability-id', null)

    expect(result).toEqual({ ok: true, data: {} })
    expect(sendApiRequest).toHaveBeenCalledWith(
      'tier1-reachability-scan/finalize',
      {
        method: 'POST',
        body: {
          tier1_reachability_scan_id: 'reachability-id',
          report_run_id: null,
        },
      },
    )
  })

  it('passes through API failures', async () => {
    const failure = { ok: false, message: 'request failed' }
    vi.mocked(sendApiRequest).mockResolvedValue(failure as any)

    await expect(
      finalizeTier1Scan('reachability-id', 'report-id'),
    ).resolves.toBe(failure)
  })
})
