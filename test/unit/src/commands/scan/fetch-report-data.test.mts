import { beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchScanData } from '../../../../../src/commands/scan/fetch-report-data.mts'
import constants from '../../../../../src/constants.mts'
import { queryApiSafeText } from '../../../../../src/utils/api.mts'
import { debugDir, debugFn } from '../../../../../src/utils/debug.mts'
import { formatErrorWithDetail } from '../../../../../src/utils/errors.mts'
import { logger } from '../../../../../src/utils/logger.mts'

vi.mock('../../../../../src/utils/api.mts', () => ({
  queryApiSafeText: vi.fn(),
}))
vi.mock('../../../../../src/utils/debug.mts', () => ({
  debugDir: vi.fn(),
  debugFn: vi.fn(),
}))
vi.mock('../../../../../src/utils/errors.mts', () => ({
  formatErrorWithDetail: vi.fn(() => 'request detail'),
}))
vi.mock('../../../../../src/utils/logger.mts', () => ({
  logger: { info: vi.fn(), warn: vi.fn() },
}))
vi.mock('../../../../../src/constants.mts', () => ({
  default: { spinner: { start: vi.fn(), stop: vi.fn() } },
}))

describe('fetching scan report data', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('parses NDJSON and requests license details only when asked', async () => {
    vi.mocked(queryApiSafeText).mockResolvedValue({
      ok: true,
      data: '{"name":"pkg"}\n\n{"name":"other"}\n',
    } as any)

    await expect(
      fetchScanData('my-org', 'scan/id', { includeLicensePolicy: true }),
    ).resolves.toEqual({
      ok: true,
      data: { scan: [{ name: 'pkg' }, { name: 'other' }] },
    })
    expect(queryApiSafeText).toHaveBeenCalledWith(
      'orgs/my-org/full-scans/scan%2Fid?include_license_details=true',
    )
    expect(constants.spinner.start).toHaveBeenCalledWith(
      'Scan result: requested...',
    )
    expect(constants.spinner.stop).toHaveBeenCalledOnce()
  })

  it('warns once when the full scan has more than one invalid facts marker', async () => {
    const marker = '{"type":"generic","name":"invalid-socket-facts"}'
    vi.mocked(queryApiSafeText).mockResolvedValue({
      ok: true,
      data: `${marker}\n{"type":"npm","name":"demo"}\n${marker}\n`,
    } as any)

    await expect(fetchScanData('org', 'scan')).resolves.toEqual({
      ok: true,
      data: { scan: [{ type: 'npm', name: 'demo' }] },
    })
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('Run `socket scan reach`'),
    )
  })

  it('returns API failures and malformed line responses with diagnostics', async () => {
    const apiFailure = { ok: false, message: 'not found' }
    vi.mocked(queryApiSafeText).mockResolvedValue(apiFailure as any)
    await expect(fetchScanData('org', 'scan')).resolves.toBe(apiFailure)

    vi.mocked(queryApiSafeText).mockResolvedValue({
      ok: true,
      data: '{"valid":true}\ninvalid-json',
    } as any)
    await expect(fetchScanData('org', 'scan')).resolves.toMatchObject({
      ok: false,
      message: 'Invalid Socket API response',
    })
    expect(debugFn).toHaveBeenCalledWith(
      'error',
      'Failed to parse report data line as JSON',
    )
    expect(debugDir).toHaveBeenCalledWith('error', {
      error: expect.any(SyntaxError),
      line: 'invalid-json',
    })
    expect(constants.spinner.stop).toHaveBeenCalledTimes(2)
  })

  it('formats thrown API errors and uses a fallback when no detail is available', async () => {
    vi.mocked(queryApiSafeText).mockRejectedValue(new Error('offline'))

    await expect(fetchScanData('org', 'scan')).resolves.toMatchObject({
      ok: false,
      message: 'Socket API error',
      cause: 'request detail',
    })
    expect(formatErrorWithDetail).toHaveBeenCalledWith(
      'Error requesting scan',
      expect.any(Error),
    )

    vi.mocked(formatErrorWithDetail).mockReturnValue('')
    await expect(fetchScanData('org', 'scan')).resolves.toMatchObject({
      cause: 'Error requesting scan: (no error message found)',
    })
  })
})
