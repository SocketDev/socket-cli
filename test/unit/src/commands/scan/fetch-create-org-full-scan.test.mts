import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  createFullScan: vi.fn(),
}))

vi.mock('../../../../../src/utils/api.mts', () => ({
  handleApiCall: async (request: Promise<unknown>) => await request,
}))

vi.mock('../../../../../src/utils/sdk.mts', () => ({
  setupSdk: async () => ({
    ok: true,
    data: { createFullScan: mocks.createFullScan },
  }),
}))

import { fetchCreateOrgFullScan } from '../../../../../src/commands/scan/fetch-create-org-full-scan.mts'

describe('fetchCreateOrgFullScan', () => {
  beforeEach(() => {
    mocks.createFullScan.mockReset().mockResolvedValue({ ok: true, data: {} })
  })

  it('uploads the SCM integration context with the full scan', async () => {
    await fetchCreateOrgFullScan(['package.json'], 'socket-org', {
      branchName: 'feature',
      commitHash: 'head-sha',
      commitMessage: '',
      committers: '',
      integrationType: 'azure',
      integrationOrgSlug: 'socket-org',
      pullRequest: 42,
      repoName: 'widgets',
      scanType: undefined,
    })

    expect(mocks.createFullScan).toHaveBeenCalledWith(
      'socket-org',
      ['package.json'],
      expect.objectContaining({
        integration_type: 'azure',
        integration_org_slug: 'socket-org',
        pull_request: 42,
      }),
    )
  })
})
