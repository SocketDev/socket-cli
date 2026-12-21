import { promises as fs } from 'node:fs'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { withFixCheckout } from '../../../../../src/commands/fix/checkout.mts'
import { coanaFix } from '../../../../../src/commands/fix/coana-fix.mts'
import { checkCiEnvVars } from '../../../../../src/commands/fix/env-helpers.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import {
  BUILD_TIMEOUT,
  makeDynamicSbomInference,
} from '../../../../reachability-options.mts'

import type { FixConfig } from '../../../../../src/commands/fix/types.mts'

const openPr = vi.hoisted(() => vi.fn())
const autoMerge = vi.hoisted(() => vi.fn())
const mockSpawnCoana = vi.hoisted(() => vi.fn())
const mockSetupSdk = vi.hoisted(() => vi.fn())
const mockFetchSupportedScanFileNames = vi.hoisted(() => vi.fn())
const mockGetPackageFilesForScan = vi.hoisted(() => vi.fn())
const mockHandleApiCall = vi.hoisted(() => vi.fn())
const mockGetFixEnv = vi.hoisted(() => vi.fn())
const mockGetSocketFixPrs = vi.hoisted(() => vi.fn())
const mockFetchGhsaDetails = vi.hoisted(() => vi.fn())
const mockGitUnstagedModifiedFiles = vi.hoisted(() => vi.fn())
const mockGitUntrackedFiles = vi.hoisted(() =>
  vi.fn(async () => ({ ok: true, data: [] })),
)
const mockGitCommit = vi.hoisted(() => vi.fn())
const mockGenerateSocketFactsForFix = vi.hoisted(() => vi.fn())

const mockPushFixBranch = vi.hoisted(() => vi.fn())
const mockReadFixRemoteBranch = vi.hoisted(() => vi.fn())

vi.mock('../../../../../src/commands/fix/checkout.mts', () => ({
  createFixRemote: vi.fn(() => ({ env: {}, url: 'https://github.test/o/r' })),
  pushFixBranch: mockPushFixBranch,
  readFixRemoteBranch: mockReadFixRemoteBranch,
  resetFixCheckout: vi.fn(),
  withFixCheckout: vi.fn(
    async (
      cwd: string,
      run: (checkout: {
        cwd: string
        revision: string
        root: string
      }) => unknown,
    ) => await run({ cwd, revision: 'revision', root: cwd }),
  ),
}))

vi.mock('../../../../../src/utils/coana/release.mts', () => ({
  spawnCoana: mockSpawnCoana,
}))

vi.mock('../../../../../src/utils/sdk.mts', () => ({
  setupSdk: mockSetupSdk,
}))

vi.mock(
  '../../../../../src/commands/scan/fetch-supported-scan-file-names.mts',
  () => ({
    fetchSupportedScanFileNames: mockFetchSupportedScanFileNames,
  }),
)

vi.mock('../../../../../src/utils/path-resolve.mts', () => ({
  getPackageFilesForScan: mockGetPackageFilesForScan,
}))

vi.mock('../../../../../src/utils/api.mts', () => ({
  handleApiCall: mockHandleApiCall,
}))

vi.mock('../../../../../src/commands/fix/env-helpers.mts', () => ({
  checkCiEnvVars: vi.fn(() => ({ missing: [], present: [] })),
  getCiEnvInstructions: vi.fn(() => 'Set CI env vars'),
  getFixEnv: mockGetFixEnv,
}))

vi.mock('../../../../../src/commands/fix/pull-request.mts', () => ({
  getSocketFixPrs: mockGetSocketFixPrs,
  openSocketFixPr: openPr,
}))

vi.mock('../../../../../src/utils/github.mts', () => ({
  enablePrAutoMerge: autoMerge,
  fetchGhsaDetails: mockFetchGhsaDetails,
}))

vi.mock('../../../../../src/utils/git.mts', () => ({
  gitCommit: mockGitCommit,
  gitUnstagedModifiedFiles: mockGitUnstagedModifiedFiles,
  gitUntrackedFiles: mockGitUntrackedFiles,
}))

vi.mock('../../../../../src/commands/fix/generated-socket-facts.mts', () => ({
  generateSocketFactsForFix: mockGenerateSocketFactsForFix,
}))

const FACTS = '/test/cwd/app/gradle.socket.facts.json'

function coanaCalls(command: string): string[][] {
  return mockSpawnCoana.mock.calls
    .map(call => call[0] as string[])
    .filter(args => args[0] === command)
}

function applyGradleFix(modifiedFiles: string[]) {
  mockSpawnCoana.mockImplementation(async (args: string[]) => {
    await fs.writeFile(
      args[args.indexOf('--output-file') + 1]!,
      JSON.stringify({ type: 'applied-fixes', fixes: {}, modifiedFiles }),
    )
    return { ok: true, data: '' }
  })
  mockGitUnstagedModifiedFiles.mockResolvedValue({
    ok: true,
    data: modifiedFiles,
  })
}

describe('socket fix --dynamic-sbom-inference', () => {
  const baseConfig: FixConfig = {
    all: false,
    allowOverrides: false,
    applyFixes: true,
    autopilot: false,
    coanaVersion: undefined,
    cwd: '/test/cwd',
    debug: false,
    disableExternalToolChecks: false,
    disableMajorUpdates: false,
    dynamicSbomInference: makeDynamicSbomInference({
      buildTimeout: BUILD_TIMEOUT,
      purlTypes: ['maven'],
    }),
    ecosystems: [],
    exclude: [],
    excludePaths: [],
    ghsas: ['GHSA-1111-1111-1111', 'GHSA-2222-2222-2222'],
    include: [],
    minSatisfying: false,
    minimumReleaseAge: '',
    orgSlug: 'test-org',
    outputFile: '',
    packageManagers: [],
    prCheck: true,
    prLimit: 10,
    rangeStyle: 'preserve',
    showAffectedDirectDependencies: false,
    silence: true,
    spinner: undefined,
    unknownFlags: [],
  }
  const uploadManifestFiles = vi.fn()
  const generated = {
    factsOnlyTypes: ['maven'],
    paths: [FACTS],
    sidecarFile: '/tmp/socket-fix-facts/sidecar.json',
    remove: vi.fn(),
    restore: vi.fn(),
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockSetupSdk.mockResolvedValue({ ok: true, data: { uploadManifestFiles } })
    mockFetchSupportedScanFileNames.mockResolvedValue({ ok: true, data: {} })
    mockGetPackageFilesForScan.mockResolvedValue(['/test/cwd/app/build.gradle'])
    mockHandleApiCall.mockResolvedValue({ ok: true, data: { tarHash: 'hash' } })
    mockGenerateSocketFactsForFix.mockResolvedValue(generated)
    mockGetFixEnv.mockResolvedValue({ isCi: false, repoInfo: null })
    mockGitUnstagedModifiedFiles.mockResolvedValue({ ok: true, data: [] })
    mockGitCommit.mockResolvedValue(true)
    mockSpawnCoana.mockResolvedValue({ ok: true, data: '' })
  })

  it('finds newly generated facts without uploading unrelated build files again', async () => {
    mockGenerateSocketFactsForFix.mockImplementationOnce(async options => {
      mockGetPackageFilesForScan.mockResolvedValueOnce([
        FACTS,
        '/test/cwd/app/build.gradle',
      ])
      await expect(options.findFactsPaths()).resolves.toEqual([FACTS])
      return generated
    })

    await expect(coanaFix(baseConfig)).resolves.toMatchObject({ ok: true })
    expect(uploadManifestFiles).toHaveBeenCalledExactlyOnceWith(
      'test-org',
      ['/test/cwd/app/build.gradle', FACTS],
      { pathsRelativeTo: '/test/cwd' },
    )
  })

  it('names missing PR environment settings when fixes run locally', async () => {
    vi.mocked(checkCiEnvVars).mockReturnValueOnce({
      present: ['CI'],
      missing: ['GITHUB_TOKEN'],
    })
    const info = vi.spyOn(logger, 'info').mockReturnValue(logger)
    try {
      await expect(
        coanaFix({ ...baseConfig, silence: false }),
      ).resolves.toMatchObject({
        ok: true,
      })
      expect(info).toHaveBeenCalledWith(
        expect.stringContaining(
          'Missing environment variables for PR creation: GITHUB_TOKEN',
        ),
      )
      expect(openPr).not.toHaveBeenCalled()
    } finally {
      info.mockRestore()
    }
  })

  it('uploads the generated facts, restricts Maven artifacts to them and removes them', async () => {
    const result = await coanaFix(baseConfig)

    expect(result.ok).toBe(true)
    expect(mockGenerateSocketFactsForFix).toHaveBeenCalledWith(
      expect.objectContaining({
        buildTimeout: BUILD_TIMEOUT,
        purlTypes: ['maven'],
      }),
    )
    expect(uploadManifestFiles).toHaveBeenCalledWith(
      'test-org',
      ['/test/cwd/app/build.gradle', FACTS],
      { pathsRelativeTo: '/test/cwd' },
    )
    const args = coanaCalls('compute-fixes-and-upgrade-purls')[0]!
    expect(args).toContain('--use-only-socket-facts-artifacts')
    expect(args).toContain('--socket-facts-sidecar')
    expect(args[args.indexOf('--socket-facts-sidecar') + 1]).toBe(
      generated.sidecarFile,
    )
    expect(generated.remove).toHaveBeenCalledTimes(1)
  })

  it.for(['ignoreUnresolved', 'skipTooling'] as const)(
    'passes %s on to facts generation',
    async option => {
      await coanaFix({
        ...baseConfig,
        dynamicSbomInference: makeDynamicSbomInference({
          [option]: true,
          purlTypes: ['maven'],
        }),
      })

      expect(mockGenerateSocketFactsForFix).toHaveBeenCalledWith(
        expect.objectContaining({ [option]: true, purlTypes: ['maven'] }),
      )
    },
  )

  it('runs Coana as without the flag when no build root was found', async () => {
    mockGenerateSocketFactsForFix.mockResolvedValue(undefined)

    const result = await coanaFix(baseConfig)

    expect(result.ok).toBe(true)
    const args = coanaCalls('compute-fixes-and-upgrade-purls')[0]!
    expect(args).not.toContain('--use-only-socket-facts-artifacts')
    expect(args).not.toContain('--socket-facts-sidecar')
    expect(uploadManifestFiles).toHaveBeenCalledWith(
      'test-org',
      ['/test/cwd/app/build.gradle'],
      { pathsRelativeTo: '/test/cwd' },
    )
  })

  it('discovers vulnerabilities only through the generated facts', async () => {
    mockSpawnCoana.mockImplementation(async (args: string[]) => {
      if (args[0] === 'find-vulnerabilities') {
        await fs.writeFile(
          args[args.indexOf('--output-file') + 1]!,
          JSON.stringify({ ghsaIds: [], artifactCount: 1 }),
        )
      }
      return { ok: true, data: '' }
    })

    await coanaFix({ ...baseConfig, all: true, ghsas: [] })

    const args = coanaCalls('find-vulnerabilities')[0]
    expect(args).toContain('--use-only-socket-facts-artifacts')
    expect(args).not.toContain('--socket-facts-sidecar')
  })

  it('regenerates facts files that were already present, uploading each once', async () => {
    mockGetPackageFilesForScan.mockResolvedValue([FACTS])

    const result = await coanaFix(baseConfig)

    expect(result.ok).toBe(true)
    expect(mockGenerateSocketFactsForFix).toHaveBeenCalledTimes(1)
    expect(uploadManifestFiles).toHaveBeenCalledWith('test-org', [FACTS], {
      pathsRelativeTo: '/test/cwd',
    })
  })

  it('uploads facts files that were already present without the flag', async () => {
    mockGetPackageFilesForScan.mockResolvedValue([FACTS])

    const result = await coanaFix({
      ...baseConfig,
      dynamicSbomInference: undefined,
    })

    expect(result.ok).toBe(true)
    expect(uploadManifestFiles).toHaveBeenCalledWith('test-org', [FACTS], {
      pathsRelativeTo: '/test/cwd',
    })
  })

  it('does not upload a leftover reachability report', async () => {
    mockGetPackageFilesForScan.mockResolvedValue([
      '/test/cwd/.socket.facts.json',
      FACTS,
    ])

    await coanaFix({ ...baseConfig, dynamicSbomInference: undefined })

    expect(uploadManifestFiles).toHaveBeenCalledWith('test-org', [FACTS], {
      pathsRelativeTo: '/test/cwd',
    })
  })

  it('does not pass the facts restriction without the flag', async () => {
    await coanaFix({ ...baseConfig, dynamicSbomInference: undefined })

    expect(mockGenerateSocketFactsForFix).not.toHaveBeenCalled()
    expect(coanaCalls('compute-fixes-and-upgrade-purls')[0]).not.toContain(
      '--use-only-socket-facts-artifacts',
    )
  })

  it.each([
    ['SDK setup', mockSetupSdk],
    ['supported files', mockFetchSupportedScanFileNames],
    ['manifest upload', mockHandleApiCall],
  ] as const)(
    'propagates the %s failure before computing fixes',
    async (_, dependency) => {
      const failure = { ok: false, message: 'access denied', code: 403 }
      dependency.mockResolvedValueOnce(failure)
      expect(await coanaFix(baseConfig)).toEqual(failure)
      expect(mockSpawnCoana).not.toHaveBeenCalled()
    },
  )
  it('reports an unusable upload response without a tar hash', async () => {
    mockHandleApiCall.mockResolvedValueOnce({ ok: true, data: {} })
    expect(await coanaFix({ ...baseConfig, silence: false })).toMatchObject({
      ok: false,
      message: expect.stringContaining('No tar hash'),
    })
    expect(generated.remove).toHaveBeenCalledOnce()
  })

  describe('in PR mode', () => {
    beforeEach(() => {
      mockGetFixEnv.mockResolvedValue({
        baseBranch: 'main',
        githubToken: 'test-token',
        gitEmail: 'test@example.com',
        gitUser: 'test-user',
        isCi: true,
        repoInfo: { defaultBranch: 'main', owner: 'o', repo: 'r' },
      })
      mockGetSocketFixPrs.mockResolvedValue([])
      mockFetchGhsaDetails.mockResolvedValue(new Map())
    })

    it('reports checkout preparation failures without starting the resolver', async () => {
      vi.mocked(withFixCheckout).mockRejectedValueOnce(
        new Error('checkout could not be created'),
      )
      await expect(coanaFix(baseConfig)).resolves.toEqual({
        ok: false,
        message: 'checkout could not be created',
      })
      expect(mockSpawnCoana).not.toHaveBeenCalled()
      expect(openPr).not.toHaveBeenCalled()
    })

    it('restores the facts after resetting between fixes', async () => {
      await coanaFix(baseConfig)

      expect(coanaCalls('compute-fixes-and-upgrade-purls')).toHaveLength(2)
      expect(generated.restore).toHaveBeenCalledOnce()
      expect(generated.remove).toHaveBeenCalledTimes(1)
    })

    it('continues after a failed fix and reports the error to CI', async () => {
      mockSpawnCoana.mockResolvedValueOnce({
        ok: false,
        message: 'resolver unavailable',
      })
      expect(await coanaFix(baseConfig)).toMatchObject({
        ok: false,
        cause: expect.stringContaining('resolver unavailable'),
      })
      expect(coanaCalls('compute-fixes-and-upgrade-purls')).toHaveLength(2)
      expect(generated.remove).toHaveBeenCalledOnce()
    })

    it.each([
      [true, 'Auto-merge enabled for PR #42.'],
      [false, 'Failed to enable auto-merge for PR #42:\n - required review'],
    ] as const)(
      'records the opened PR when auto-merge enabled is %s',
      async (enabled, message) => {
        applyGradleFix(['app/build.gradle'])
        const data = { number: 42, html_url: 'https://github.com/o/r/pull/42' }
        openPr.mockResolvedValueOnce({ ok: true, pr: { data } })
        autoMerge.mockResolvedValueOnce({
          enabled,
          details: ['required review'],
        })
        const output = vi
          .spyOn(logger, enabled ? 'info' : 'error')
          .mockReturnValue(logger)
        try {
          const result = await coanaFix({
            ...baseConfig,
            autopilot: true,
            silence: false,
            ghsas: [baseConfig.ghsas[0]!],
          })
          expect(result).toMatchObject({
            ok: true,
            data: {
              ghsaDetails: [
                expect.objectContaining({
                  pullRequestNumber: 42,
                  pullRequestLink: data.html_url,
                }),
              ],
            },
          })
          expect(autoMerge).toHaveBeenCalledWith(data)
          expect(output).toHaveBeenCalledWith(message)
        } finally {
          output.mockRestore()
        }
      },
    )

    it.each([
      'already_exists',
      'validation_error',
      'permission_denied',
      'network_error',
      'unknown',
    ])('handles PR creation result %s', async reason => {
      applyGradleFix(['app/build.gradle'])
      openPr.mockResolvedValueOnce({
        ok: false,
        reason,
        details: 'invalid base',
        error: new Error('remote failure'),
      })
      const result = await coanaFix({
        ...baseConfig,
        ghsas: [baseConfig.ghsas[0]!],
      })
      expect(result.ok).toBe(reason === 'already_exists')
      expect(mockPushFixBranch).toHaveBeenCalledOnce()
    })

    it('commits the files the fix reports writing', async () => {
      applyGradleFix(['app/build.gradle', 'gradle/versions.gradle'])

      await coanaFix({ ...baseConfig, ghsas: ['GHSA-1111-1111-1111'] })

      expect(mockGitCommit).toHaveBeenCalledWith(
        expect.any(String),
        ['app/build.gradle', 'gradle/versions.gradle'],
        expect.anything(),
      )
    })

    it('commits files the fix creates', async () => {
      mockSpawnCoana.mockImplementation(async (args: string[]) => {
        await fs.writeFile(
          args[args.indexOf('--output-file') + 1]!,
          JSON.stringify({
            type: 'applied-fixes',
            fixes: {},
            modifiedFiles: [
              'build.sbt',
              'project/SocketDependencyOverrides.scala',
            ],
          }),
        )
        return { ok: true, data: '' }
      })
      mockGitUnstagedModifiedFiles.mockResolvedValue({
        ok: true,
        data: ['build.sbt'],
      })
      mockGitUntrackedFiles.mockResolvedValue({
        ok: true,
        data: [
          'project/SocketDependencyOverrides.scala',
          'app/gradle.socket.facts.json',
        ],
      })

      await coanaFix({ ...baseConfig, ghsas: ['GHSA-1111-1111-1111'] })

      expect(mockGitCommit).toHaveBeenCalledWith(
        expect.any(String),
        ['build.sbt', 'project/SocketDependencyOverrides.scala'],
        expect.anything(),
      )
    })
  })
})
