import { beforeEach, describe, expect, it, vi } from 'vitest'

import { getDefaultOrgSlug } from '../../../../../src/commands/ci/fetch-default-org-slug.mts'
import { fetchOrganization } from '../../../../../src/commands/organization/fetch-organization-list.mts'
import constants from '../../../../../src/constants.mts'
import { getConfigValueOrUndef } from '../../../../../src/utils/config.mts'

vi.mock(
  '../../../../../src/commands/organization/fetch-organization-list.mts',
  () => ({
    fetchOrganization: vi.fn(),
  }),
)
vi.mock('../../../../../src/utils/config.mts', () => ({
  getConfigValueOrUndef: vi.fn(() => undefined),
}))
// Keep SOCKET_CLI_ORG_SLUG unset so the resolver falls through to the API path.
vi.mock('../../../../../src/constants.mts', () => ({
  default: {
    ENV: {
      get SOCKET_CLI_ORG_SLUG() {
        return ''
      },
    },
  },
}))

describe('getDefaultOrgSlug', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getConfigValueOrUndef).mockReturnValue(undefined)
  })

  it('resolves the org slug (not the display name) from the API', async () => {
    vi.mocked(fetchOrganization).mockResolvedValue({
      ok: true,
      data: {
        organizations: [
          {
            id: 'org-id',
            name: 'Display Name',
            image: null,
            plan: 'free',
            slug: 'my-org-slug',
          },
        ],
      },
    } as any)

    const result = await getDefaultOrgSlug()

    expect(result.ok).toBe(true)
    // Regression guard: must be the URL-safe slug, never the display name.
    expect(result.ok && result.data).toBe('my-org-slug')
  })

  it('resolves the slug even when the display name is null', async () => {
    vi.mocked(fetchOrganization).mockResolvedValue({
      ok: true,
      data: {
        organizations: [
          {
            id: 'org-id',
            name: null,
            image: null,
            plan: 'free',
            slug: 'slug-only',
          },
        ],
      },
    } as any)

    const result = await getDefaultOrgSlug()

    expect(result.ok).toBe(true)
    expect(result.ok && result.data).toBe('slug-only')
  })

  it('uses an explicit environment organization without contacting the API', async () => {
    const env = vi.spyOn(constants.ENV, 'SOCKET_CLI_ORG_SLUG', 'get')
    try {
      env.mockReturnValue('ci-org')
      await expect(getDefaultOrgSlug()).resolves.toEqual({
        ok: true,
        data: 'ci-org',
      })
      expect(fetchOrganization).not.toHaveBeenCalled()
    } finally {
      env.mockRestore()
    }
  })

  it('propagates an organization lookup failure', async () => {
    const error = { ok: false, message: 'Unavailable' } as const
    vi.mocked(fetchOrganization).mockResolvedValue(error)
    await expect(getDefaultOrgSlug()).resolves.toEqual(error)
  })

  it('prefers the defaultOrg config value without calling the API', async () => {
    vi.mocked(getConfigValueOrUndef).mockReturnValue('configured-org')

    const result = await getDefaultOrgSlug()

    expect(result.ok).toBe(true)
    expect(result.ok && result.data).toBe('configured-org')
    expect(fetchOrganization).not.toHaveBeenCalled()
  })

  it('fails when the API returns no organizations', async () => {
    vi.mocked(fetchOrganization).mockResolvedValue({
      ok: true,
      data: { organizations: [] },
    } as any)

    const result = await getDefaultOrgSlug()

    expect(result.ok).toBe(false)
  })

  it('reports an identity failure when the organization has no usable slug', async () => {
    vi.mocked(fetchOrganization).mockResolvedValue({
      ok: true,
      data: {
        organizations: [
          {
            id: 'org-id',
            name: 'Display Name',
            image: null,
            plan: 'free',
            slug: '',
          },
        ],
      },
    } as Awaited<ReturnType<typeof fetchOrganization>>)

    await expect(getDefaultOrgSlug()).resolves.toMatchObject({
      ok: false,
      message: 'Failed to establish identity',
      data: expect.stringContaining(
        'Cannot determine the default organization',
      ),
    })
  })
})
