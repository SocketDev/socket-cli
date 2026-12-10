import fs from 'node:fs'
import path from 'node:path'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchCreateOrgFullScan } from '../../../../../src/commands/scan/fetch-create-org-full-scan.mts'
import { logger } from '../../../../../src/utils/logger.mts'

const mocks = vi.hoisted(() => ({
  createFullScan: vi.fn(),
  setupSdk: vi.fn(),
  env: { SOCKET_CLI_DEBUG: false },
}))

vi.mock('../../../../../src/utils/api.mts', () => ({
  handleApiCall: async (request: Promise<unknown>) => await request,
}))

vi.mock('../../../../../src/utils/sdk.mts', () => ({
  setupSdk: mocks.setupSdk,
}))

vi.mock('../../../../../src/constants.mts', () => ({
  default: { ENV: mocks.env },
}))
vi.mock('../../../../../src/utils/logger.mts', () => ({
  logger: { info: vi.fn() },
}))

const config = {
  branchName: 'feature',
  commitHash: 'head-sha',
  commitMessage: '',
  committers: '',
  integrationType: 'azure',
  integrationOrgSlug: 'socket-org',
  pullRequest: 42,
  repoName: 'widgets',
  scanType: undefined,
} as const

describe('fetchCreateOrgFullScan', () => {
  beforeEach(() => {
    mocks.setupSdk.mockReset().mockResolvedValue({
      ok: true,
      data: { createFullScan: mocks.createFullScan },
    })
    mocks.createFullScan.mockReset().mockResolvedValue({ ok: true, data: {} })
  })

  it('returns the SDK setup failure before uploading', async () => {
    const error = { ok: false, message: 'Missing API token' }
    mocks.setupSdk.mockResolvedValueOnce(error)
    expect(
      await fetchCreateOrgFullScan(['package.json'], 'socket-org', config),
    ).toEqual(error)
    expect(mocks.createFullScan).not.toHaveBeenCalled()
  })

  it('logs the resolved path and byte size of each manifest in debug mode', async () => {
    const original = mocks.env.SOCKET_CLI_DEBUG
    try {
      mocks.env.SOCKET_CLI_DEBUG = true
      const file = path.resolve('package.json')
      const size = (await fs.promises.stat(file)).size
      await fetchCreateOrgFullScan(['package.json'], 'socket-org', config)
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining(JSON.stringify([{ path: file, size }])),
      )
    } finally {
      mocks.env.SOCKET_CLI_DEBUG = original
    }
  })

  it('uploads the SCM integration context with the full scan', async () => {
    await fetchCreateOrgFullScan(['package.json'], 'socket-org', config)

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
