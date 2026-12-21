import { beforeEach, describe, expect, it, vi } from 'vitest'

import { EXCLUDE_PATHS_HINTS } from '../../../../../src/commands/manifest/run-manifest-facts.mts'
import { handleScanReach } from '../../../../../src/commands/scan/handle-scan-reach.mts'
import {
  BUILD_TIMEOUT,
  makeDynamicSbomInference,
  makeReachabilityOptions,
} from '../../../../reachability-options.mts'

const {
  mockCheckCommandInput,
  mockFetchSupportedScanFileNames,
  mockFinalizeTier1Scan,
  mockFindSocketYmlSync,
  mockGetPackageFilesForScan,
  mockLoggerInfo,
  mockLoggerSuccess,
  mockLoggerWarn,
  mockOutputScanReach,
  mockPerformReachabilityAnalysis,
  mockRunDynamicSbomInference,
  mockSentryInternalsSymbol,
} = vi.hoisted(() => ({
  mockCheckCommandInput: vi.fn(),
  mockFetchSupportedScanFileNames: vi.fn(),
  mockFinalizeTier1Scan: vi.fn(),
  mockFindSocketYmlSync: vi.fn(),
  mockGetPackageFilesForScan: vi.fn(),
  mockLoggerInfo: vi.fn(),
  mockLoggerSuccess: vi.fn(),
  mockLoggerWarn: vi.fn(),
  mockOutputScanReach: vi.fn(),
  mockPerformReachabilityAnalysis: vi.fn(),
  mockRunDynamicSbomInference: vi.fn(),
  mockSentryInternalsSymbol: Symbol('kInternalsSymbol'),
}))

vi.mock(
  '../../../../../src/commands/scan/fetch-supported-scan-file-names.mts',
  () => ({
    fetchSupportedScanFileNames: mockFetchSupportedScanFileNames,
  }),
)

vi.mock('../../../../../src/commands/scan/finalize-tier1-scan.mts', () => ({
  finalizeTier1Scan: mockFinalizeTier1Scan,
}))

vi.mock('../../../../../src/commands/scan/output-scan-reach.mts', () => ({
  outputScanReach: mockOutputScanReach,
}))

vi.mock(
  '../../../../../src/commands/scan/perform-reachability-analysis.mts',
  () => ({
    performReachabilityAnalysis: mockPerformReachabilityAnalysis,
  }),
)

vi.mock(
  '../../../../../src/commands/scan/run-dynamic-sbom-inference.mts',
  () => ({
    runDynamicSbomInference: mockRunDynamicSbomInference,
    withoutDiscardedFacts: async (paths: string[], discarded?: string[]) =>
      paths.filter(p => !discarded?.includes(p)),
  }),
)

vi.mock('../../../../../src/constants.mts', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../../src/constants.mts')
  >()),
  default: {
    kInternalsSymbol: mockSentryInternalsSymbol,
    [mockSentryInternalsSymbol]: {
      getSentry: vi.fn(() => undefined),
    },
    spinner: {
      start: vi.fn(),
      stop: vi.fn(),
      successAndStop: vi.fn(),
    },
  },
}))

vi.mock('../../../../../src/utils/check-input.mts', () => ({
  checkCommandInput: mockCheckCommandInput,
}))

vi.mock('../../../../../src/utils/config.mts', () => ({
  findSocketYmlSync: mockFindSocketYmlSync,
}))

vi.mock('../../../../../src/utils/path-resolve.mts', () => ({
  getPackageFilesForScan: mockGetPackageFilesForScan,
}))

vi.mock('../../../../../src/utils/logger.mts', () => ({
  logger: {
    info: mockLoggerInfo,
    success: mockLoggerSuccess,
    warn: mockLoggerWarn,
  },
}))

describe('handleScanReach', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockCheckCommandInput.mockReturnValue(true)
    mockFetchSupportedScanFileNames.mockResolvedValue({
      ok: true,
      data: { npm: { packageJson: { pattern: 'package.json' } } },
    })
    mockFinalizeTier1Scan.mockResolvedValue({ data: undefined, ok: true })
    mockFindSocketYmlSync.mockReturnValue({
      ok: true,
      data: { parsed: { projectIgnorePaths: ['vendor/**'] } },
    })
    mockGetPackageFilesForScan.mockResolvedValue(['package.json'])
    mockPerformReachabilityAnalysis.mockResolvedValue({
      ok: true,
      data: {
        reachabilityReport: '.socket.facts.json',
        tier1ReachabilityScanId: undefined,
      },
    })
    mockRunDynamicSbomInference.mockResolvedValue({ factsPaths: [] })
  })

  it('reports manifest discovery failures before starting reachability analysis', async () => {
    const failure = { ok: false, message: 'Manifest list unavailable' } as const
    mockFetchSupportedScanFileNames.mockResolvedValueOnce(failure)

    await handleScanReach({
      cwd: '/repo',
      interactive: false,
      orgSlug: 'fixture-org',
      outputKind: 'json',
      outputPath: '',
      reachabilityOptions: makeReachabilityOptions(),
      targets: ['.'],
    })

    expect(mockOutputScanReach).toHaveBeenCalledWith(failure, {
      cwd: '/repo',
      outputKind: 'json',
      outputPath: '',
    })
    expect(mockGetPackageFilesForScan).not.toHaveBeenCalled()
    expect(mockPerformReachabilityAnalysis).not.toHaveBeenCalled()
  })

  it('applies excludePaths to manifest discovery and reachability analysis', async () => {
    const reachabilityOptions = {
      ...makeReachabilityOptions(),
      excludePaths: ['tests', 'packages/*'],
      reachExcludePaths: ['node_modules'],
    }

    await handleScanReach({
      cwd: '/repo',
      interactive: false,
      orgSlug: 'fakeOrg',
      outputKind: 'text',
      outputPath: '',
      reachabilityOptions,
      targets: ['.'],
    })

    expect(mockGetPackageFilesForScan).toHaveBeenCalledWith(
      ['.'],
      { npm: { packageJson: { pattern: 'package.json' } } },
      {
        additionalIgnores: ['tests', 'tests/**', 'packages/*', 'packages/*/**'],
        config: { projectIgnorePaths: ['vendor/**'] },
        cwd: '/repo',
      },
    )
    expect(mockPerformReachabilityAnalysis).toHaveBeenCalledWith(
      expect.objectContaining({
        reachabilityOptions: expect.objectContaining({
          reachExcludePaths: ['node_modules', 'tests', 'packages/*'],
        }),
      }),
    )
  })

  it('translates excludePaths from the scan root for nested targets', async () => {
    const reachabilityOptions = {
      ...makeReachabilityOptions(),
      excludePaths: ['apps/api/tests', '**/dist'],
      reachExcludePaths: ['node_modules'],
    }

    await handleScanReach({
      cwd: '/repo',
      interactive: false,
      orgSlug: 'fakeOrg',
      outputKind: 'text',
      outputPath: '',
      reachabilityOptions,
      targets: ['/repo/apps/api'],
    })

    expect(mockGetPackageFilesForScan).toHaveBeenCalledWith(
      ['/repo/apps/api'],
      { npm: { packageJson: { pattern: 'package.json' } } },
      {
        additionalIgnores: [
          'apps/api/tests',
          'apps/api/tests/**',
          '**/dist',
          '**/dist/**',
        ],
        config: { projectIgnorePaths: ['vendor/**'] },
        cwd: '/repo',
      },
    )
    expect(mockPerformReachabilityAnalysis).toHaveBeenCalledWith(
      expect.objectContaining({
        reachabilityOptions: expect.objectContaining({
          reachExcludePaths: ['node_modules', 'tests', '**/dist'],
        }),
      }),
    )
  })

  it('does not invoke Coana when excludePaths remove the whole target from manifest discovery', async () => {
    mockGetPackageFilesForScan.mockResolvedValueOnce([])
    mockCheckCommandInput.mockImplementation(
      (_outputKind: unknown, ...checks: Array<{ test: boolean }>) =>
        checks.every(check => check.test),
    )
    const reachabilityOptions = {
      ...makeReachabilityOptions(),
      excludePaths: ['apps/api'],
      reachExcludePaths: ['node_modules'],
    }

    await handleScanReach({
      cwd: '/repo',
      interactive: false,
      orgSlug: 'fakeOrg',
      outputKind: 'text',
      outputPath: '',
      reachabilityOptions,
      targets: ['/repo/apps/api'],
    })

    expect(mockGetPackageFilesForScan).toHaveBeenCalledWith(
      ['/repo/apps/api'],
      { npm: { packageJson: { pattern: 'package.json' } } },
      {
        additionalIgnores: ['apps/api', 'apps/api/**'],
        config: { projectIgnorePaths: ['vendor/**'] },
        cwd: '/repo',
      },
    )
    expect(mockPerformReachabilityAnalysis).not.toHaveBeenCalled()
  })

  it('passes config: undefined when socket.yml is absent', async () => {
    mockFindSocketYmlSync.mockReturnValueOnce({ ok: false })

    const reachabilityOptions = {
      ...makeReachabilityOptions(),
      excludePaths: ['tests'],
    }

    await handleScanReach({
      cwd: '/repo',
      interactive: false,
      orgSlug: 'fakeOrg',
      outputKind: 'text',
      outputPath: '',
      reachabilityOptions,
      targets: ['.'],
    })

    expect(mockGetPackageFilesForScan).toHaveBeenCalledWith(
      ['.'],
      { npm: { packageJson: { pattern: 'package.json' } } },
      {
        additionalIgnores: ['tests', 'tests/**'],
        config: undefined,
        cwd: '/repo',
      },
    )
  })

  it('finalizes the full application reachability scan with a null report_run_id when Coana returned a scan id', async () => {
    mockPerformReachabilityAnalysis.mockResolvedValueOnce({
      ok: true,
      data: {
        reachabilityReport: '.socket.facts.json',
        tier1ReachabilityScanId: 'tier1-id',
      },
    })
    const reachabilityOptions = {
      ...makeReachabilityOptions(),
    }

    await handleScanReach({
      cwd: '/repo',
      interactive: false,
      orgSlug: 'fakeOrg',
      outputKind: 'text',
      outputPath: '',
      reachabilityOptions,
      targets: ['.'],
    })

    expect(mockFinalizeTier1Scan).toHaveBeenCalledWith('tier1-id', null)
  })

  it('does not call finalize when Coana did not return a full application reachability scan id', async () => {
    const reachabilityOptions = {
      ...makeReachabilityOptions(),
    }

    await handleScanReach({
      cwd: '/repo',
      interactive: false,
      orgSlug: 'fakeOrg',
      outputKind: 'text',
      outputPath: '',
      reachabilityOptions,
      targets: ['.'],
    })

    expect(mockFinalizeTier1Scan).not.toHaveBeenCalled()
  })

  it('warns but still produces scan output when full application reachability finalize fails', async () => {
    mockPerformReachabilityAnalysis.mockResolvedValueOnce({
      ok: true,
      data: {
        reachabilityReport: '.socket.facts.json',
        tier1ReachabilityScanId: 'tier1-id',
      },
    })
    // Finalize fails with the CResult error shape; the command must not abort.
    mockFinalizeTier1Scan.mockResolvedValueOnce({
      ok: false,
      message: 'Finalize request failed',
      cause: 'Socket API server error (503)',
    })
    const reachabilityOptions = {
      ...makeReachabilityOptions(),
    }

    // The handler resolves normally (no throw, returns undefined) so the
    // command proceeds and exits 0 rather than being blocked by the failure.
    await expect(
      handleScanReach({
        cwd: '/repo',
        interactive: false,
        orgSlug: 'fakeOrg',
        outputKind: 'text',
        outputPath: '',
        reachabilityOptions,
        targets: ['.'],
      }),
    ).resolves.toBeUndefined()

    expect(mockFinalizeTier1Scan).toHaveBeenCalledWith('tier1-id', null)
    // The failure is surfaced as a single warning carrying message and cause.
    expect(mockLoggerWarn).toHaveBeenCalledTimes(1)
    const { 0: warnMessage } = mockLoggerWarn.mock.calls[0]
    expect(warnMessage).toContain(
      'Failed to finalize full application reachability scan',
    )
    expect(warnMessage).toContain('Finalize request failed')
    expect(warnMessage).toContain('Socket API server error (503)')
    // Normal scan output is still produced; the command is not blocked.
    expect(mockOutputScanReach).toHaveBeenCalledWith(
      expect.objectContaining({ ok: true }),
      { cwd: '/repo', outputKind: 'text', outputPath: '' },
    )
  })
  describe('dynamic SBOM inference', () => {
    const baseReachabilityOptions = {
      ...makeReachabilityOptions(),
      dynamicSbomInference: makeDynamicSbomInference({
        buildTimeout: BUILD_TIMEOUT,
      }),
      excludePaths: ['vendor/**'],
    }

    it('generates per-build-root facts, merges them into manifest discovery, and forwards what Coana kept of them', async () => {
      const entry = {
        factsFile: '/repo/service-a/.socket.facts.json',
        stateDir: '/work/a',
      }
      mockRunDynamicSbomInference.mockImplementationOnce(
        async ({ context }) => {
          context.workDir.entries.set(entry.factsFile, entry)
          return {
            factsOnlyTypes: ['maven'],
            factsPaths: [
              '/repo/service-a/.socket.facts.json',
              '/repo/service-b/.socket.facts.json',
            ],
          }
        },
      )

      await handleScanReach({
        cwd: '/repo',
        interactive: false,
        orgSlug: 'fakeOrg',
        outputKind: 'text',
        outputPath: '',
        reachabilityOptions: baseReachabilityOptions,
        targets: ['/repo'],
      })

      expect(mockRunDynamicSbomInference).toHaveBeenCalledWith({
        context: {
          coanaVersion: baseReachabilityOptions.reachVersion,
          disableDependencyDownloads: false,
          orgSlug: 'fakeOrg',
          // A caller-owned dir that outlives the analysis reading it.
          workDir: {
            dir: expect.any(String),
            entries: new Map([[entry.factsFile, entry]]),
            purpose: 'reachability',
          },
        },
        cwd: '/repo',
        directories: ['/repo'],
        excludePaths: ['vendor/**'],
        fallsBackToRegularScan: false,
        hints: EXCLUDE_PATHS_HINTS,
        ...makeDynamicSbomInference({ buildTimeout: BUILD_TIMEOUT }),
      })
      expect(mockGetPackageFilesForScan).toHaveBeenCalledWith(
        [
          '/repo',
          '/repo/service-a/.socket.facts.json',
          '/repo/service-b/.socket.facts.json',
        ],
        expect.anything(),
        expect.objectContaining({ cwd: '/repo' }),
      )
      expect(mockPerformReachabilityAnalysis).toHaveBeenCalledWith(
        expect.objectContaining({
          factsOnlyTypes: ['maven'],
          socketFactsSidecar: [entry],
          // The reachability target stays the user's own, never a facts file.
          target: '/repo',
        }),
      )
    })

    it('generates facts without downloads when the analysis disables them', async () => {
      await handleScanReach({
        cwd: '/repo',
        interactive: false,
        orgSlug: 'fakeOrg',
        outputKind: 'text',
        outputPath: '',
        reachabilityOptions: {
          ...baseReachabilityOptions,
          reachDisableDependencyDownloads: true,
        },
        targets: ['/repo'],
      })

      expect(mockRunDynamicSbomInference).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({
            disableDependencyDownloads: true,
          }),
        }),
      )
    })

    it('leaves the facts files of dropped runs out of the analysis', async () => {
      mockRunDynamicSbomInference.mockResolvedValueOnce({
        discardedFactsPaths: ['/repo/lib/pom.xml.socket.facts.json'],
        factsOnlyTypes: ['maven'],
        factsPaths: ['/repo/pom.xml.socket.facts.json'],
        resolvedPathsSidecar: undefined,
      })
      mockGetPackageFilesForScan.mockResolvedValueOnce([
        '/repo/lib/pom.xml.socket.facts.json',
        '/repo/pom.xml.socket.facts.json',
      ])

      await handleScanReach({
        cwd: '/repo',
        interactive: false,
        orgSlug: 'fakeOrg',
        outputKind: 'text',
        outputPath: '',
        reachabilityOptions: baseReachabilityOptions,
        targets: ['/repo'],
      })

      expect(mockPerformReachabilityAnalysis).toHaveBeenCalledWith(
        expect.objectContaining({
          packagePaths: ['/repo/pom.xml.socket.facts.json'],
        }),
      )
    })

    it('propagates a build-root failure instead of analyzing a partial set', async () => {
      mockRunDynamicSbomInference.mockRejectedValueOnce(
        new Error('One or more independent build roots failed'),
      )

      await expect(
        handleScanReach({
          cwd: '/repo',
          interactive: false,
          orgSlug: 'fakeOrg',
          outputKind: 'text',
          outputPath: '',
          reachabilityOptions: baseReachabilityOptions,
          targets: ['/repo'],
        }),
      ).rejects.toThrow(/build roots failed/)

      expect(mockPerformReachabilityAnalysis).not.toHaveBeenCalled()
    })

    it('does not run when the flag is off', async () => {
      await handleScanReach({
        cwd: '/repo',
        interactive: false,
        orgSlug: 'fakeOrg',
        outputKind: 'text',
        outputPath: '',
        reachabilityOptions: {
          ...baseReachabilityOptions,
          dynamicSbomInference: undefined,
        },
        targets: ['/repo'],
      })

      expect(mockRunDynamicSbomInference).not.toHaveBeenCalled()
      expect(mockPerformReachabilityAnalysis).toHaveBeenCalledWith(
        expect.objectContaining({ socketFactsSidecar: undefined }),
      )
    })
  })
})
