import { setTimeout } from 'node:timers/promises'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { finalizeTier1Scan } from '../../../../../src/commands/scan/finalize-tier1-scan.mts'
import { sendApiRequest } from '../../../../../src/utils/api.mts'

vi.mock('node:timers/promises', () => ({
  setTimeout: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../../../../../src/utils/api.mts', () => ({
  sendApiRequest: vi.fn(),
}))

describe('finalizing a tier 1 reachability scan', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('posts the scan ids, including a null report id for standalone scans', async () => {
    vi.mocked(sendApiRequest).mockResolvedValue({ ok: true, data: {} })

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

  it.each([500, 503, 'ECONNRESET', 'ETIMEDOUT'])(
    'retries %s with the same scan IDs',
    async code => {
      const request = vi.mocked(sendApiRequest)
      request
        .mockResolvedValueOnce({
          ok: false,
          message: 'Socket API error',
          data: { code },
        })
        .mockResolvedValueOnce({ ok: true, data: {} })

      await expect(
        finalizeTier1Scan('reachability-id', 'report-id'),
      ).resolves.toEqual({ ok: true, data: {} })
      expect(request).toHaveBeenCalledTimes(2)
      expect(request.mock.calls[0]).toEqual(request.mock.calls[1])
      expect(setTimeout).toHaveBeenCalledExactlyOnceWith(250)
    },
  )

  it('stops after two retries if the service stays unavailable', async () => {
    const request = vi.mocked(sendApiRequest)
    const failure = {
      ok: false,
      message: 'Socket API error',
      data: { code: 503 },
    } as const
    request.mockResolvedValue(failure)

    await expect(
      finalizeTier1Scan('reachability-id', 'report-id'),
    ).resolves.toBe(failure)
    expect(request).toHaveBeenCalledTimes(3)
    expect(setTimeout).toHaveBeenCalledTimes(2)
    expect(setTimeout).toHaveBeenNthCalledWith(1, 250)
    expect(setTimeout).toHaveBeenNthCalledWith(2, 500)
  })

  it('passes through API failures', async () => {
    const failure = {
      ok: false,
      message: 'Socket API error',
      data: { code: 403 },
    } as const
    vi.mocked(sendApiRequest).mockResolvedValue(failure)

    await expect(
      finalizeTier1Scan('reachability-id', 'report-id'),
    ).resolves.toBe(failure)
    expect(sendApiRequest).toHaveBeenCalledOnce()
    expect(setTimeout).not.toHaveBeenCalled()
  })
})
