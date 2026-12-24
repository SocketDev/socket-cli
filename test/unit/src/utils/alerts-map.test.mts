import { beforeEach, describe, expect, it, vi } from 'vitest'

import { getAlertsMapFromPurls } from '../../../../src/utils/alerts-map.mts'
import { logger } from '../../../../src/utils/logger.mts'

// Mock all dependencies with vi.hoisted for better type safety.
const mockSetupPurlClient = vi.hoisted(() => vi.fn())
const mockSetupSdk = vi.hoisted(() => vi.fn())
const mockFindSocketYmlSync = vi.hoisted(() => vi.fn())
const mockAddArtifactToAlertsMap = vi.hoisted(() => vi.fn())
const mockBatchPackageStream = vi.hoisted(() => vi.fn())

vi.mock('../../../../src/utils/sdk.mts', () => ({
  setupPurlClient: mockSetupPurlClient,
  setupSdk: mockSetupSdk,
}))

vi.mock('../../../../src/utils/config.mts', () => ({
  findSocketYmlSync: mockFindSocketYmlSync,
}))

vi.mock('../../../../src/utils/socket-package-alert.mts', () => ({
  addArtifactToAlertsMap: mockAddArtifactToAlertsMap,
}))

vi.mock('../../../../src/utils/filter-config.mts', () => ({
  toFilterConfig: vi.fn(filter => filter || {}),
}))

describe('Alerts Map', () => {
  beforeEach(() => {
    vi.clearAllMocks()

    // Setup default mock implementations.
    mockFindSocketYmlSync.mockReturnValue({ ok: false, data: undefined })
    mockAddArtifactToAlertsMap.mockResolvedValue(undefined)

    mockBatchPackageStream.mockImplementation(async function* () {
      yield {
        success: true,
        data: {
          alerts: [],
          name: 'lodash',
          purl: 'pkg:npm/lodash@4.17.21',
          version: '4.17.21',
        },
      }
    })

    mockSetupSdk.mockResolvedValue({
      ok: true,
      data: {
        batchPackageStream: mockBatchPackageStream,
      },
    })
  })

  describe('getAlertsMapFromPurls', () => {
    it('should pass undefined apiToken to setupSdk when not provided', async () => {
      const purls = ['pkg:npm/lodash@4.17.21']

      await getAlertsMapFromPurls(purls, {
        nothrow: true,
      })

      // setupSdk should be called with undefined apiToken to let it handle token resolution.
      expect(mockSetupSdk).toHaveBeenCalledWith({ apiToken: undefined })
    })

    it('should pass provided apiToken to setupSdk when explicitly set', async () => {
      const purls = ['pkg:npm/lodash@4.17.21']
      const customToken = 'sktsec_test_custom_token'

      await getAlertsMapFromPurls(purls, {
        apiToken: customToken,
        nothrow: true,
      })

      // setupSdk should be called with the custom token.
      expect(mockSetupSdk).toHaveBeenCalledWith({ apiToken: customToken })
    })

    it('opts into the public-capable client for npm scans', async () => {
      mockSetupPurlClient.mockResolvedValue({
        ok: true,
        data: { batchPackageStream: mockBatchPackageStream },
      })

      await getAlertsMapFromPurls(['pkg:npm/lodash@4.17.21'], {
        allowPublic: true,
        apiProxy: 'http://proxy.example.test:8080',
      })

      expect(mockSetupPurlClient).toHaveBeenCalledWith({
        apiProxy: 'http://proxy.example.test:8080',
        apiToken: undefined,
      })
      expect(mockSetupSdk).not.toHaveBeenCalled()
      expect(mockBatchPackageStream).toHaveBeenCalledOnce()
    })

    it('should return empty map when no purls provided', async () => {
      const alertsMap = await getAlertsMapFromPurls([], {
        nothrow: true,
      })

      expect(alertsMap).toBeInstanceOf(Map)
      expect(alertsMap.size).toBe(0)
      // setupSdk should not be called if there are no purls.
      expect(mockSetupSdk).not.toHaveBeenCalled()
    })

    it('should process purls and return alerts map', async () => {
      const purls = ['pkg:npm/lodash@4.17.21', 'pkg:npm/express@4.18.2']

      const alertsMap = await getAlertsMapFromPurls(purls, {
        nothrow: true,
      })

      expect(alertsMap).toBeInstanceOf(Map)
      expect(mockSetupSdk).toHaveBeenCalledWith({ apiToken: undefined })
      expect(mockBatchPackageStream).toHaveBeenCalled()
    })

    it('should handle filter options correctly', async () => {
      const purls = ['pkg:npm/lodash@4.17.21']

      await getAlertsMapFromPurls(purls, {
        filter: { actions: ['error', 'warn'] },
        nothrow: true,
      })

      expect(mockSetupSdk).toHaveBeenCalled()
      expect(mockBatchPackageStream).toHaveBeenCalled()
    })

    it('deduplicates package URLs and requests only fixable alerts for selected actions', async () => {
      const purl = 'pkg:npm/lodash@4.17.21'
      const spinner = { start: vi.fn(), stop: vi.fn() }

      await getAlertsMapFromPurls([purl, purl], {
        filter: { actions: ['error', 'warn'] },
        onlyFixable: true,
        spinner,
      })

      expect(mockBatchPackageStream).toHaveBeenCalledWith(
        { components: [{ purl }] },
        {
          queryParams: {
            alerts: true,
            compact: true,
            fixable: true,
            actions: 'error,warn',
          },
        },
      )
      expect(spinner.start).toHaveBeenCalledWith(
        'Looking up data for 1 packages',
      )
      expect(spinner.stop).toHaveBeenCalledOnce()
    })

    it('stops the spinner and reports an authentication error when SDK setup fails', async () => {
      const spinner = { start: vi.fn(), stop: vi.fn() }
      mockSetupSdk.mockResolvedValue({
        ok: false,
        message: 'unauthorized',
        cause: 'private-token',
      })

      await expect(
        getAlertsMapFromPurls(['pkg:npm/lodash@4.17.21'], { spinner }),
      ).rejects.toThrow('Auth error: Run `socket login` first.')
      expect(spinner.stop).toHaveBeenCalledOnce()
      expect(mockBatchPackageStream).not.toHaveBeenCalled()
    })

    it('throws a batch API error message unless nothrow mode is enabled', async () => {
      const spinner = { start: vi.fn(), stop: vi.fn() }
      mockBatchPackageStream.mockImplementation(async function* () {
        yield { success: false, status: 503, error: 'service unavailable' }
      })

      await expect(
        getAlertsMapFromPurls(['pkg:npm/lodash@4.17.21'], { spinner }),
      ).rejects.toThrow('service unavailable')
      expect(spinner.stop).toHaveBeenCalled()
    })

    it('reports a server failure without a status or message', async () => {
      mockBatchPackageStream.mockImplementation(async function* () {
        yield { success: false }
      })
      await expect(
        getAlertsMapFromPurls(['pkg:npm/lodash@4.17.21']),
      ).rejects.toThrow('Socket API server error (unknown): No status message')
    })

    it('returns partial results and logs permanent batch errors in nothrow mode', async () => {
      const spinner = { start: vi.fn(), stop: vi.fn() }
      const fail = vi.spyOn(logger, 'fail').mockImplementation(() => {})
      mockBatchPackageStream.mockImplementation(async function* () {
        yield { success: false, status: 429, cause: 'quota', error: '' }
      })

      try {
        await expect(
          getAlertsMapFromPurls(['pkg:npm/lodash@4.17.21'], {
            nothrow: true,
            spinner,
          }),
        ).resolves.toEqual(new Map())
        expect(fail).toHaveBeenCalledWith(
          expect.stringContaining('429 response'),
          '',
          '( quota )',
        )
        expect(spinner.stop).toHaveBeenCalled()
      } finally {
        fail.mockRestore()
      }
    })
  })
})
