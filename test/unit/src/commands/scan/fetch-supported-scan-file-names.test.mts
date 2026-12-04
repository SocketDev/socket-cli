import { beforeEach, describe, expect, it, vi } from 'vitest'

import { getDefaultOrgSlug } from '../../../../../src/commands/ci/fetch-default-org-slug.mts'
import { fetchSupportedScanFileNames } from '../../../../../src/commands/scan/fetch-supported-scan-file-names.mts'
import { handleApiCall } from '../../../../../src/utils/api.mts'
import { setupSdk } from '../../../../../src/utils/sdk.mts'

vi.mock('../../../../../src/utils/api.mts', () => ({
  handleApiCall: vi.fn(),
}))
vi.mock('../../../../../src/utils/sdk.mts', () => ({
  setupSdk: vi.fn(),
}))
vi.mock('../../../../../src/commands/ci/fetch-default-org-slug.mts', () => ({
  getDefaultOrgSlug: vi.fn(),
}))

describe('fetching supported scan file names', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('uses an explicit org and returns the API result', async () => {
    const sdk = { getSupportedFiles: vi.fn().mockReturnValue('request') }
    const result = { ok: true, data: ['package.json'] }
    vi.mocked(setupSdk).mockResolvedValue({ ok: true, data: sdk } as any)
    vi.mocked(handleApiCall).mockResolvedValue(result as any)

    await expect(
      fetchSupportedScanFileNames({ orgSlug: 'team', silence: true }),
    ).resolves.toBe(result)
    expect(sdk.getSupportedFiles).toHaveBeenCalledWith('team')
    expect(handleApiCall).toHaveBeenCalledWith('request', {
      description: 'supported scan file types',
      spinner: undefined,
      silence: true,
    })
    expect(getDefaultOrgSlug).not.toHaveBeenCalled()
  })

  it('discovers the default org and returns setup or discovery failures', async () => {
    const sdk = { getSupportedFiles: vi.fn().mockReturnValue('request') }
    vi.mocked(setupSdk).mockResolvedValue({ ok: true, data: sdk } as any)
    vi.mocked(getDefaultOrgSlug).mockResolvedValue({
      ok: true,
      data: 'default',
    } as any)
    vi.mocked(handleApiCall).mockResolvedValue({ ok: true, data: [] } as any)

    await fetchSupportedScanFileNames()
    expect(sdk.getSupportedFiles).toHaveBeenCalledWith('default')

    const setupFailure = { ok: false, message: 'setup failed' }
    vi.mocked(setupSdk).mockResolvedValue(setupFailure as any)
    await expect(fetchSupportedScanFileNames()).resolves.toBe(setupFailure)

    vi.mocked(setupSdk).mockResolvedValue({ ok: true, data: sdk } as any)
    const orgFailure = { ok: false, message: 'org lookup failed' }
    vi.mocked(getDefaultOrgSlug).mockResolvedValue(orgFailure as any)
    await expect(fetchSupportedScanFileNames()).resolves.toBe(orgFailure)
  })
})
