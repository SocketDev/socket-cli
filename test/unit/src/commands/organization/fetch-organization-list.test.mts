import { beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchOrganization } from '../../../../../src/commands/organization/fetch-organization-list.mts'
import { handleApiCall } from '../../../../../src/utils/api.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import { setupSdk } from '../../../../../src/utils/sdk.mts'

vi.mock('../../../../../src/utils/api.mts', () => ({
  handleApiCall: vi.fn(),
}))
vi.mock('../../../../../src/utils/logger.mts', () => ({
  logger: { fail: vi.fn() },
}))
vi.mock('../../../../../src/utils/sdk.mts', () => ({
  setupSdk: vi.fn(),
}))

describe('fetching organizations', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('converts the API organization map into the public list shape', async () => {
    const sdk = { listOrganizations: vi.fn().mockReturnValue('request') }
    const organizations = { team: { id: 'id', slug: 'team' } }
    vi.mocked(handleApiCall).mockResolvedValue({
      ok: true,
      data: { organizations },
    } as any)

    await expect(fetchOrganization({ sdk: sdk as any })).resolves.toEqual({
      ok: true,
      data: { organizations: [organizations.team] },
    })
    expect(sdk.listOrganizations).toHaveBeenCalledOnce()
    expect(handleApiCall).toHaveBeenCalledWith('request', {
      description: 'organization list',
      silence: false,
    })
    expect(setupSdk).not.toHaveBeenCalled()
  })

  it('uses caller supplied description and SDK options when creating the SDK', async () => {
    const sdk = { listOrganizations: vi.fn().mockReturnValue('request') }
    vi.mocked(setupSdk).mockResolvedValue({ ok: true, data: sdk } as any)
    vi.mocked(handleApiCall).mockResolvedValue({
      ok: true,
      data: { organizations: {} },
    } as any)

    await fetchOrganization({
      description: 'enterprise organizations',
      sdkOpts: { token: 'test-token' } as any,
      silence: true,
    })

    expect(setupSdk).toHaveBeenCalledWith({ token: 'test-token' })
    expect(handleApiCall).toHaveBeenCalledWith('request', {
      description: 'enterprise organizations',
      silence: true,
    })
  })

  it('returns SDK setup failures without making an API call', async () => {
    const failure = { ok: false, message: 'setup failed' }
    vi.mocked(setupSdk).mockResolvedValue(failure as any)

    await expect(fetchOrganization()).resolves.toBe(failure)
    expect(handleApiCall).not.toHaveBeenCalled()
  })

  it('logs API failures unless silence is enabled', async () => {
    const sdk = { listOrganizations: vi.fn().mockReturnValue('request') }
    const failure = { ok: false, message: 'request failed', cause: 'offline' }
    vi.mocked(handleApiCall).mockResolvedValue(failure as any)

    await expect(fetchOrganization({ sdk: sdk as any })).resolves.toBe(failure)
    expect(logger.fail).toHaveBeenCalledWith('request failed', 'offline')

    vi.mocked(logger.fail).mockClear()
    await expect(
      fetchOrganization({ sdk: sdk as any, silence: true }),
    ).resolves.toBe(failure)
    expect(logger.fail).not.toHaveBeenCalled()
  })
})
