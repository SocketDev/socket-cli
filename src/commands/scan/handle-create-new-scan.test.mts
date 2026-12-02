import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { finalizeTier1Scan } from './finalize-tier1-scan.mts'
import { handleCreateNewScan } from './handle-create-new-scan.mts'
import { outputCreateNewScan } from './output-create-new-scan.mts'
import {
  BUILD_TIMEOUT,
  makeDynamicSbomInference,
  makeReachabilityOptions,
} from '../../../test/reachability-options.mts'
import { logger } from '../../utils/logger.mts'

import type { HandleCreateNewScanConfig } from './handle-create-new-scan.mts'
import type { PURL_Type } from '../../utils/ecosystem.mts'

const {
  mockFetchCreateOrgFullScan,
  mockFetchSupportedScanFileNames,
  mockFindSocketYmlSync,
  mockGenerateAutoManifest,
  mockGenerateRecursiveManifests,
  mockGetPackageFilesForScan,
  mockPerformReachabilityAnalysis,
  mockReadOrDefaultSocketJson,
  mockRunBazelFacts,
} = vi.hoisted(() => ({
  mockFetchCreateOrgFullScan: vi.fn(),
  mockFetchSupportedScanFileNames: vi.fn(),
  mockFindSocketYmlSync: vi.fn(),
  mockGenerateAutoManifest: vi.fn(),
  mockGenerateRecursiveManifests: vi.fn(),
  mockGetPackageFilesForScan: vi.fn(),
  mockPerformReachabilityAnalysis: vi.fn(),
  mockReadOrDefaultSocketJson: vi.fn(),
  mockRunBazelFacts: vi.fn(),
}))

vi.mock('./fetch-create-org-full-scan.mts', () => ({
  fetchCreateOrgFullScan: mockFetchCreateOrgFullScan,
}))

vi.mock('./fetch-supported-scan-file-names.mts', () => ({
  fetchSupportedScanFileNames: mockFetchSupportedScanFileNames,
}))

vi.mock('./finalize-tier1-scan.mts', () => ({
  finalizeTier1Scan: vi.fn(),
}))

vi.mock('./handle-scan-report.mts', () => ({
  handleScanReport: vi.fn(),
}))

vi.mock('./output-create-new-scan.mts', () => ({
  outputCreateNewScan: vi.fn(),
}))

vi.mock('./perform-reachability-analysis.mts', () => ({
  performReachabilityAnalysis: mockPerformReachabilityAnalysis,
}))

vi.mock('../../utils/config.mts', () => ({
  findSocketYmlSync: mockFindSocketYmlSync,
}))

vi.mock('../../utils/path-resolve.mts', () => ({
  getPackageFilesForScan: mockGetPackageFilesForScan,
}))

vi.mock('../../utils/socket-json.mts', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/socket-json.mts')>()),
  readOrDefaultSocketJson: mockReadOrDefaultSocketJson,
}))

vi.mock('../manifest/detect-manifest-actions.mts', () => ({
  detectManifestActions: vi.fn(() => Promise.resolve({ count: 0 })),
}))

vi.mock(
  '../manifest/generate-recursive-manifests.mts',
  async importOriginal => ({
    ...(await importOriginal<
      typeof import('../manifest/generate-recursive-manifests.mts')
    >()),
    generateRecursiveManifests: mockGenerateRecursiveManifests,
  }),
)

vi.mock('../manifest/run-manifest-facts.mts', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../manifest/run-manifest-facts.mts')
  >()),
  runBazelFacts: mockRunBazelFacts,
}))

vi.mock('../manifest/generate_auto_manifest.mts', () => ({
  generateAutoManifest: mockGenerateAutoManifest,
}))

function createConfig(
  overrides: Partial<HandleCreateNewScanConfig> = {},
): HandleCreateNewScanConfig {
  return {
    autoManifest: false,
    branchName: 'main',
    commitHash: '',
    commitMessage: '',
    committers: '',
    cwd: '/repo',
    defaultBranch: false,
    interactive: false,
    orgSlug: 'fakeOrg',
    outputKind: 'text',
    pendingHead: false,
    pullRequest: 0,
    reach: {
      ...makeReachabilityOptions(),
      reachFallbackToRegularScan: false,
      runReachabilityAnalysis: false,
    },
    readOnly: false,
    repoName: 'repo',
    report: false,
    reportLevel: 'error',
    targets: ['/repo'],
    tmp: false,
    ...overrides,
  }
}

describe('handleCreateNewScan excludePaths', () => {
  beforeEach(() => {
    vi.clearAllMocks()

    mockFetchCreateOrgFullScan.mockResolvedValue({
      data: { id: 'scan-id' },
      ok: true,
    })
    mockFetchSupportedScanFileNames.mockResolvedValue({
      data: { size: 1 },
      ok: true,
    })
    mockFindSocketYmlSync.mockReturnValue({
      data: { parsed: { projectIgnorePaths: ['fixtures/**'] } },
      ok: true,
    })
    mockGenerateAutoManifest.mockResolvedValue({ generatedFiles: [] })
    mockGenerateRecursiveManifests.mockResolvedValue([])
    mockGetPackageFilesForScan.mockResolvedValue(['package.json'])
    mockPerformReachabilityAnalysis.mockResolvedValue({
      data: {
        reachabilityReport: '.socket.facts.json',
        tier1ReachabilityScanId: 'tier1-id',
      },
      ok: true,
    })
    mockReadOrDefaultSocketJson.mockReturnValue({})
  })

  it('uploads only generated scan files and cleans them up after uploading', async () => {
    const cleanup = vi.fn()
    const files = [
      '/repo/packages/api/socket-uv-cdx.json',
      '/repo/packages/worker/socket-uv-cdx.json',
    ]
    mockFetchCreateOrgFullScan.mockImplementationOnce(async () => {
      expect(cleanup).not.toHaveBeenCalled()
      return { ok: true, data: { id: 'scan-id' } }
    })
    await handleCreateNewScan(
      createConfig({
        generateScanFiles: async () => ({ cleanup, files }),
        targets: ['packages/api', 'packages/worker'],
      }),
    )
    expect(mockGetPackageFilesForScan).not.toHaveBeenCalled()
    expect(mockFetchCreateOrgFullScan).toHaveBeenCalledWith(
      files,
      'fakeOrg',
      expect.anything(),
      expect.objectContaining({ cwd: '/repo' }),
    )
    expect(cleanup).toHaveBeenCalledOnce()
  })

  it('cleans up generated scan files in read-only mode without uploading', async () => {
    const cleanup = vi.fn()
    await handleCreateNewScan(
      createConfig({
        generateScanFiles: async () => ({ cleanup, files: ['/repo/a.json'] }),
        readOnly: true,
      }),
    )
    expect(mockFetchCreateOrgFullScan).not.toHaveBeenCalled()
    expect(cleanup).toHaveBeenCalledOnce()
  })

  it('cleans up generated scan files when the upload throws', async () => {
    const cleanup = vi.fn()
    mockFetchCreateOrgFullScan.mockRejectedValueOnce(new Error('upload failed'))
    await expect(
      handleCreateNewScan(
        createConfig({
          generateScanFiles: async () => ({ cleanup, files: ['/repo/a.json'] }),
        }),
      ),
    ).rejects.toThrow('upload failed')
    expect(cleanup).toHaveBeenCalledOnce()
  })

  it('stops before discovery and upload when generating scan files fails', async () => {
    await expect(
      handleCreateNewScan(
        createConfig({
          generateScanFiles: async () => {
            throw new Error('export failed')
          },
        }),
      ),
    ).rejects.toThrow('export failed')
    expect(mockFetchSupportedScanFileNames).not.toHaveBeenCalled()
    expect(mockGetPackageFilesForScan).not.toHaveBeenCalled()
    expect(mockFetchCreateOrgFullScan).not.toHaveBeenCalled()
  })

  it('analyzes generated scan files against the target with the default upload roots', async () => {
    const cleanup = vi.fn()
    const files = ['/repo/packages/api/socket-uv-cdx.json']
    const config = createConfig({
      generateScanFiles: async () => ({ cleanup, files }),
      targets: ['packages/api'],
    })
    config.reach.runReachabilityAnalysis = true
    mockPerformReachabilityAnalysis.mockResolvedValueOnce({
      data: {
        reachabilityReport: 'packages/api/.socket.facts.json',
        tier1ReachabilityScanId: 'tier1-id',
      },
      ok: true,
    })
    await handleCreateNewScan(config)
    expect(mockPerformReachabilityAnalysis).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: '/repo',
        packagePaths: files,
        target: 'packages/api',
      }),
    )
    expect(mockFetchCreateOrgFullScan).toHaveBeenCalledWith(
      [...files, 'packages/api/.socket.facts.json'],
      'fakeOrg',
      expect.anything(),
      expect.objectContaining({ cwd: '/repo' }),
    )
    expect(cleanup).toHaveBeenCalledOnce()
  })

  it('keeps build facts but not earlier reports next to the reachability report', async () => {
    const cleanup = vi.fn()
    const files = [
      '/repo/pom.xml.socket.facts.json',
      '/repo/gradle.socket.facts.json',
      '/repo/service/.socket.facts.json',
      '/repo/package-lock.json',
    ]
    const config = createConfig({
      generateScanFiles: async () => ({ cleanup, files }),
    })
    config.reach.runReachabilityAnalysis = true
    mockPerformReachabilityAnalysis.mockResolvedValueOnce({
      data: {
        reachabilityReport: '.socket.facts.json',
        tier1ReachabilityScanId: 'tier1-id',
      },
      ok: true,
    })
    await handleCreateNewScan(config)
    expect(mockFetchCreateOrgFullScan).toHaveBeenCalledWith(
      [
        '/repo/pom.xml.socket.facts.json',
        '/repo/gradle.socket.facts.json',
        '/repo/package-lock.json',
        '.socket.facts.json',
      ],
      'fakeOrg',
      expect.anything(),
      expect.anything(),
    )
  })

  it('keeps build facts but not earlier reports when using only pre-generated SBOMs', async () => {
    const cleanup = vi.fn()
    const files = [
      '/repo/pom.xml.socket.facts.json',
      '/repo/service/.socket.facts.json',
      '/repo/package-lock.json',
    ]
    const config = createConfig({
      generateScanFiles: async () => ({ cleanup, files }),
    })
    config.reach.runReachabilityAnalysis = true
    config.reach.reachUseOnlyPregeneratedSboms = true
    mockFetchSupportedScanFileNames.mockResolvedValueOnce({
      data: { socket: { facts: { pattern: '*.socket.facts.json' } } },
      ok: true,
    })
    mockPerformReachabilityAnalysis.mockResolvedValueOnce({
      data: {
        reachabilityReport: '.socket.facts.json',
        tier1ReachabilityScanId: 'tier1-id',
      },
      ok: true,
    })
    await handleCreateNewScan(config)
    expect(mockFetchCreateOrgFullScan).toHaveBeenCalledWith(
      ['/repo/pom.xml.socket.facts.json', '.socket.facts.json'],
      'fakeOrg',
      expect.anything(),
      expect.anything(),
    )
  })

  it('includes generated auto-manifest files in SCA discovery targets', async () => {
    mockGenerateAutoManifest.mockResolvedValueOnce({
      generatedFiles: ['/repo/.socket-auto-manifest/maven_install.json'],
    })

    await handleCreateNewScan(
      createConfig({
        autoManifest: true,
        targets: ['/repo/apps/api'],
      }),
    )

    expect(mockGetPackageFilesForScan).toHaveBeenCalledWith(
      ['/repo/apps/api', '/repo/.socket-auto-manifest/maven_install.json'],
      { size: 1 },
      {
        additionalIgnores: [],
        config: { projectIgnorePaths: ['fixtures/**'] },
        cwd: '/repo',
      },
    )
    expect(mockFetchCreateOrgFullScan).toHaveBeenCalled()
  })

  it('generates nothing beyond Gradle/sbt/Maven when --dynamic-sbom-inference is used without --auto-manifest', async () => {
    mockGenerateRecursiveManifests.mockResolvedValueOnce([
      {
        dir: '/repo/service-a',
        ecosystem: 'gradle',
        factsPath: '/repo/service-a/.socket.facts.json',
        status: 'generated',
      },
    ])

    const config = createConfig({ autoManifest: false, targets: ['/repo'] })
    config.reach.dynamicSbomInference = makeDynamicSbomInference()

    await handleCreateNewScan(config)

    expect(mockGenerateRecursiveManifests).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: '/repo' }),
    )
    // generateAutoManifest is what would pull in conda and bazel; the flag on
    // its own must never reach it.
    expect(mockGenerateAutoManifest).not.toHaveBeenCalled()
    expect(mockGetPackageFilesForScan).toHaveBeenCalledWith(
      ['/repo', '/repo/service-a/.socket.facts.json'],
      { size: 1 },
      {
        additionalIgnores: [],
        config: { projectIgnorePaths: ['fixtures/**'] },
        cwd: '/repo',
      },
    )
  })

  it('suppresses auto-manifest JVM branches and merges recursive facts into scan targets when --dynamic-sbom-inference is combined with --auto-manifest', async () => {
    mockGenerateRecursiveManifests.mockResolvedValueOnce([
      {
        dir: '/repo/service-a',
        ecosystem: 'maven',
        factsPath: '/repo/service-a/.socket.facts.json',
        status: 'generated',
      },
      {
        dir: '/repo/service-b',
        ecosystem: 'gradle',
        factsPath: '/repo/service-b/.socket.facts.json',
        status: 'generated',
      },
      { dir: '/repo/service-c', ecosystem: 'maven', status: 'empty' },
    ])

    const hints = {
      excludePathsFlag: '--exclude-paths',
      flags: new Set<never>(),
    }
    const config = {
      ...createConfig({ autoManifest: true, targets: ['/repo'] }),
      hints,
    }
    config.reach.dynamicSbomInference = makeDynamicSbomInference()

    await handleCreateNewScan(config)

    expect(mockGenerateRecursiveManifests).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({ workDir: undefined }),
        cwd: '/repo',
        hints,
      }),
    )
    expect(mockGenerateAutoManifest).toHaveBeenCalledWith(
      expect.objectContaining({
        hints,
        detected: expect.objectContaining({
          gradle: false,
          maven: false,
          sbt: false,
        }),
      }),
    )
    expect(mockGetPackageFilesForScan).toHaveBeenCalledWith(
      [
        '/repo',
        '/repo/service-a/.socket.facts.json',
        '/repo/service-b/.socket.facts.json',
      ],
      { size: 1 },
      {
        additionalIgnores: [],
        config: { projectIgnorePaths: ['fixtures/**'] },
        cwd: '/repo',
      },
    )
  })

  it('leaves auto-manifest the build tools --dynamic-sbom-inference-ecosystems does not select', async () => {
    mockGenerateRecursiveManifests.mockResolvedValueOnce([
      {
        dir: '/repo/app',
        ecosystem: 'dotnet',
        factsPath: '/repo/app/App.csproj.socket.facts.json',
        status: 'generated',
      },
    ])

    const config = createConfig({ autoManifest: true, targets: ['/repo'] })
    config.reach.dynamicSbomInference = makeDynamicSbomInference({
      buildTimeout: BUILD_TIMEOUT,
      purlTypes: ['nuget'],
    })

    await handleCreateNewScan(config)

    expect(mockGenerateRecursiveManifests).toHaveBeenCalledWith(
      expect.objectContaining({
        buildTimeout: BUILD_TIMEOUT,
        purlTypes: ['nuget'],
      }),
    )
    expect(mockGenerateAutoManifest).toHaveBeenCalledWith(
      expect.objectContaining({ detected: { count: 0, dotnet: false } }),
    )
  })

  it('aborts instead of silently uploading a partial scan when a recursive build root fails', async () => {
    mockGenerateRecursiveManifests.mockResolvedValueOnce([
      {
        dir: '/repo/service-a',
        ecosystem: 'maven',
        factsPath: '/repo/service-a/.socket.facts.json',
        status: 'generated',
      },
      { dir: '/repo/service-b', ecosystem: 'maven', status: 'failed' },
    ])

    const config = createConfig({ autoManifest: false, targets: ['/repo'] })
    config.reach.dynamicSbomInference = makeDynamicSbomInference()

    await expect(handleCreateNewScan(config)).rejects.toThrow(
      /one or more independent build roots failed/i,
    )
    expect(mockGetPackageFilesForScan).not.toHaveBeenCalled()
    expect(mockFetchCreateOrgFullScan).not.toHaveBeenCalled()
  })

  it.for([
    { name: 'no build root was found', outcomes: [] },
    {
      name: 'no build root generated facts (empty/skippedDisabled)',
      outcomes: [
        { dir: '/repo/service-a', ecosystem: 'maven', status: 'empty' },
        {
          dir: '/repo/service-b',
          ecosystem: 'maven',
          status: 'skippedDisabled',
        },
      ],
    },
  ])('scans with --dynamic-sbom-inference when $name', async ({ outcomes }) => {
    mockGenerateRecursiveManifests.mockResolvedValueOnce(outcomes)

    const config = createConfig({ autoManifest: false, targets: ['/repo'] })
    config.reach.dynamicSbomInference = makeDynamicSbomInference()

    await handleCreateNewScan(config)

    expect(mockGetPackageFilesForScan).toHaveBeenCalled()
    expect(mockFetchCreateOrgFullScan).toHaveBeenCalled()
  })

  it('collects what Coana kept of each build root and forwards it to reachability analysis', async () => {
    const entry = {
      factsFile: '/repo/service-a/.socket.facts.json',
      stateDir: '/work/a',
    }
    let workDirExisted = false
    mockGenerateRecursiveManifests.mockImplementationOnce(
      async ({ context }) => {
        workDirExisted = existsSync(context.workDir.dir)
        context.workDir.entries.set(entry.factsFile, entry)
        return [
          {
            dir: '/repo/service-a',
            ecosystem: 'maven',
            factsPath: '/repo/service-a/.socket.facts.json',
            status: 'generated',
          },
        ]
      },
    )

    const config = createConfig({ autoManifest: false, targets: ['/repo'] })
    config.reach.dynamicSbomInference = makeDynamicSbomInference()
    config.reach.runReachabilityAnalysis = true

    await handleCreateNewScan(config)

    expect(workDirExisted).toBe(true)
    expect(mockGenerateRecursiveManifests).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({
          orgSlug: config.orgSlug,
          workDir: expect.objectContaining({ purpose: 'reachability' }),
        }),
      }),
    )
    expect(mockPerformReachabilityAnalysis).toHaveBeenCalledWith(
      expect.objectContaining({ socketFactsSidecar: [entry] }),
    )
  })

  it('generates facts without downloads when a reachability scan disables them', async () => {
    mockGenerateRecursiveManifests.mockResolvedValueOnce([
      {
        dir: '/repo/service-a',
        ecosystem: 'maven',
        factsPath: '/repo/service-a/.socket.facts.json',
        status: 'generated',
      },
    ])
    const config = createConfig({ autoManifest: false, targets: ['/repo'] })
    config.reach.dynamicSbomInference = makeDynamicSbomInference({
      purlTypes: ['maven'],
    })
    config.reach.runReachabilityAnalysis = true
    config.reach.reachDisableDependencyDownloads = true

    await handleCreateNewScan(config)

    expect(mockGenerateRecursiveManifests).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({
          disableDependencyDownloads: true,
        }),
      }),
    )
  })

  it('aborts before scan creation when auto-manifest generation fails', async () => {
    mockGenerateAutoManifest.mockRejectedValueOnce(
      new Error('Bazel auto-manifest generation failed'),
    )

    await expect(
      handleCreateNewScan(createConfig({ autoManifest: true })),
    ).rejects.toThrow('Bazel auto-manifest generation failed')

    expect(mockFetchSupportedScanFileNames).not.toHaveBeenCalled()
    expect(mockFetchCreateOrgFullScan).not.toHaveBeenCalled()
  })

  it('adds excludePaths to manifest discovery and reachability excludes', async () => {
    await handleCreateNewScan({
      autoManifest: false,
      branchName: 'main',
      commitHash: '',
      commitMessage: '',
      committers: '',
      cwd: '/repo',
      defaultBranch: false,
      interactive: false,
      orgSlug: 'fakeOrg',
      outputKind: 'text',
      pendingHead: false,
      pullRequest: 0,
      reach: {
        ...makeReachabilityOptions(),
        excludePaths: ['tests', 'packages/*'],
        reachExcludePaths: ['dist'],
        reachFallbackToRegularScan: false,
        runReachabilityAnalysis: true,
      },
      readOnly: false,
      repoName: 'repo',
      report: false,
      reportLevel: 'error',
      targets: ['/repo'],
      tmp: false,
    })

    expect(mockGetPackageFilesForScan).toHaveBeenCalledWith(
      ['/repo'],
      { size: 1 },
      {
        additionalIgnores: ['tests', 'tests/**', 'packages/*', 'packages/*/**'],
        config: { projectIgnorePaths: ['fixtures/**'] },
        cwd: '/repo',
      },
    )
    expect(mockPerformReachabilityAnalysis).toHaveBeenCalledWith(
      expect.objectContaining({
        reachabilityOptions: expect.objectContaining({
          reachExcludePaths: ['dist', 'tests', 'packages/*'],
        }),
      }),
    )
  })

  it('translates excludePaths from the scan root for nested reachability targets', async () => {
    await handleCreateNewScan({
      autoManifest: false,
      branchName: 'main',
      commitHash: '',
      commitMessage: '',
      committers: '',
      cwd: '/repo',
      defaultBranch: false,
      interactive: false,
      orgSlug: 'fakeOrg',
      outputKind: 'text',
      pendingHead: false,
      pullRequest: 0,
      reach: {
        ...makeReachabilityOptions(),
        excludePaths: ['apps/api/tests', '**/dist'],
        reachExcludePaths: ['node_modules'],
        reachFallbackToRegularScan: false,
        runReachabilityAnalysis: true,
      },
      readOnly: false,
      repoName: 'repo',
      report: false,
      reportLevel: 'error',
      targets: ['/repo/apps/api'],
      tmp: false,
    })

    expect(mockGetPackageFilesForScan).toHaveBeenCalledWith(
      ['/repo/apps/api'],
      { size: 1 },
      {
        additionalIgnores: [
          'apps/api/tests',
          'apps/api/tests/**',
          '**/dist',
          '**/dist/**',
        ],
        config: { projectIgnorePaths: ['fixtures/**'] },
        cwd: '/repo',
      },
    )
    expect(mockPerformReachabilityAnalysis).toHaveBeenCalledWith(
      expect.objectContaining({
        target: '/repo/apps/api',
        reachabilityOptions: expect.objectContaining({
          reachExcludePaths: ['node_modules', 'tests', '**/dist'],
        }),
      }),
    )
  })

  it('applies excludePaths to SCA discovery even when reachability is disabled', async () => {
    await handleCreateNewScan({
      autoManifest: false,
      branchName: 'main',
      commitHash: '',
      commitMessage: '',
      committers: '',
      cwd: '/repo',
      defaultBranch: false,
      interactive: false,
      orgSlug: 'fakeOrg',
      outputKind: 'text',
      pendingHead: false,
      pullRequest: 0,
      reach: {
        ...makeReachabilityOptions(),
        excludePaths: ['tests'],
        reachFallbackToRegularScan: false,
        runReachabilityAnalysis: false,
      },
      readOnly: false,
      repoName: 'repo',
      report: false,
      reportLevel: 'error',
      targets: ['/repo'],
      tmp: false,
    })

    expect(mockGetPackageFilesForScan).toHaveBeenCalledWith(
      ['/repo'],
      { size: 1 },
      {
        additionalIgnores: ['tests', 'tests/**'],
        config: { projectIgnorePaths: ['fixtures/**'] },
        cwd: '/repo',
      },
    )
    expect(mockPerformReachabilityAnalysis).not.toHaveBeenCalled()
  })

  it('does not invoke Coana when excludePaths remove the whole target from manifest discovery', async () => {
    mockGetPackageFilesForScan.mockResolvedValueOnce([])

    await handleCreateNewScan({
      autoManifest: false,
      branchName: 'main',
      commitHash: '',
      commitMessage: '',
      committers: '',
      cwd: '/repo',
      defaultBranch: false,
      interactive: false,
      orgSlug: 'fakeOrg',
      outputKind: 'text',
      pendingHead: false,
      pullRequest: 0,
      reach: {
        ...makeReachabilityOptions(),
        excludePaths: ['apps/api'],
        reachExcludePaths: ['node_modules'],
        reachFallbackToRegularScan: false,
        runReachabilityAnalysis: true,
      },
      readOnly: false,
      repoName: 'repo',
      report: false,
      reportLevel: 'error',
      targets: ['/repo/apps/api'],
      tmp: false,
    })

    expect(mockGetPackageFilesForScan).toHaveBeenCalledWith(
      ['/repo/apps/api'],
      { size: 1 },
      {
        additionalIgnores: ['apps/api', 'apps/api/**'],
        config: { projectIgnorePaths: ['fixtures/**'] },
        cwd: '/repo',
      },
    )
    expect(mockPerformReachabilityAnalysis).not.toHaveBeenCalled()
  })

  it('passes config: undefined when socket.yml is absent', async () => {
    mockFindSocketYmlSync.mockReturnValueOnce({ ok: false })

    await handleCreateNewScan({
      autoManifest: false,
      branchName: 'main',
      commitHash: '',
      commitMessage: '',
      committers: '',
      cwd: '/repo',
      defaultBranch: false,
      interactive: false,
      orgSlug: 'fakeOrg',
      outputKind: 'text',
      pendingHead: false,
      pullRequest: 0,
      reach: {
        ...makeReachabilityOptions(),
        excludePaths: ['tests'],
        reachFallbackToRegularScan: false,
        runReachabilityAnalysis: false,
      },
      readOnly: false,
      repoName: 'repo',
      report: false,
      reportLevel: 'error',
      targets: ['/repo'],
      tmp: false,
    })

    expect(mockGetPackageFilesForScan).toHaveBeenCalledWith(
      ['/repo'],
      { size: 1 },
      {
        additionalIgnores: ['tests', 'tests/**'],
        config: undefined,
        cwd: '/repo',
      },
    )
  })
})

describe('handleCreateNewScan full application reachability finalize', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.clearAllMocks()
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger)
    mockFetchSupportedScanFileNames.mockResolvedValue({
      data: { size: 1 },
      ok: true,
    })
    mockFindSocketYmlSync.mockReturnValue({ ok: false })
    mockGetPackageFilesForScan.mockResolvedValue(['package.json'])
    mockFetchCreateOrgFullScan.mockResolvedValue({
      data: { id: 'scan-id' },
      ok: true,
    })
  })

  afterEach(() => {
    warnSpy.mockRestore()
  })

  it('finalizes the full application reachability scan when a scan id and reachability scan id are present', async () => {
    mockPerformReachabilityAnalysis.mockResolvedValue({
      data: {
        reachabilityReport: '.socket.facts.json',
        tier1ReachabilityScanId: 'tier1-id',
      },
      ok: true,
    })

    const config = createConfig()
    config.reach.runReachabilityAnalysis = true

    await handleCreateNewScan(config)

    expect(finalizeTier1Scan).toHaveBeenCalledWith('tier1-id', 'scan-id')
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it('warns instead of silently skipping finalize when no full application reachability scan id was extracted', async () => {
    mockPerformReachabilityAnalysis.mockResolvedValue({
      data: {
        reachabilityReport: '.socket.facts.json',
        tier1ReachabilityScanId: undefined,
      },
      ok: true,
    })

    const config = createConfig()
    config.reach.runReachabilityAnalysis = true

    await handleCreateNewScan(config)

    expect(finalizeTier1Scan).not.toHaveBeenCalled()
    expect(warnSpy).toHaveBeenCalledTimes(1)
    expect(String(warnSpy.mock.calls[0]![0])).toMatch(
      /reachability finalize|reachability report was not linked/i,
    )
  })
})

describe('handleCreateNewScan reachability fallback', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.clearAllMocks()
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger)
    mockFetchSupportedScanFileNames.mockResolvedValue({
      data: { size: 1 },
      ok: true,
    })
    mockFindSocketYmlSync.mockReturnValue({ ok: false })
    mockGetPackageFilesForScan.mockResolvedValue(['package.json'])
    mockFetchCreateOrgFullScan.mockResolvedValue({
      data: { id: 'scan-id' },
      ok: true,
    })
  })

  afterEach(() => {
    warnSpy.mockRestore()
  })

  it('creates a regular scan when reachability fails and the fallback flag is set', async () => {
    mockPerformReachabilityAnalysis.mockResolvedValue({
      cause:
        'Socket compute-artifacts failed: upstream gateway disconnected (code=gateway_disconnect)',
      message: 'Failed to fetch artifacts from Socket API',
      ok: false,
    })

    const config = createConfig()
    config.reach.runReachabilityAnalysis = true
    config.reach.reachFallbackToRegularScan = true

    await handleCreateNewScan(config)

    expect(mockFetchCreateOrgFullScan).toHaveBeenCalledWith(
      ['package.json'],
      'fakeOrg',
      expect.objectContaining({ scanType: 'socket' }),
      expect.anything(),
    )
    expect(finalizeTier1Scan).not.toHaveBeenCalled()
    expect(outputCreateNewScan).not.toHaveBeenCalledWith(
      expect.objectContaining({ ok: false }),
      expect.anything(),
    )
    expect(warnSpy).toHaveBeenCalledTimes(1)
    expect(String(warnSpy.mock.calls[0]![0])).toMatch(
      /Reachability analysis failed: Failed to fetch artifacts from Socket API — Socket compute-artifacts failed.*Falling back to a regular SCA scan without reachability results\./,
    )
    expect(outputCreateNewScan).toHaveBeenCalledWith(
      expect.objectContaining({ ok: true }),
      expect.objectContaining({
        reachabilityFallback: {
          cause:
            'Socket compute-artifacts failed: upstream gateway disconnected (code=gateway_disconnect)',
          message: 'Failed to fetch artifacts from Socket API',
        },
      }),
    )
  })

  it('leaves the fallback marker unset when reachability succeeds', async () => {
    mockPerformReachabilityAnalysis.mockResolvedValue({
      data: {
        reachabilityReport: '.socket.facts.json',
        tier1ReachabilityScanId: 'tier1-id',
      },
      ok: true,
    })

    const config = createConfig()
    config.reach.runReachabilityAnalysis = true
    config.reach.reachFallbackToRegularScan = true

    await handleCreateNewScan(config)

    expect(mockFetchCreateOrgFullScan).toHaveBeenCalledWith(
      expect.anything(),
      'fakeOrg',
      expect.objectContaining({ scanType: 'socket_tier1' }),
      expect.anything(),
    )
    expect(finalizeTier1Scan).toHaveBeenCalledWith('tier1-id', 'scan-id')
    expect(outputCreateNewScan).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ reachabilityFallback: undefined }),
    )
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it('still halts when reachability fails without the fallback flag', async () => {
    mockPerformReachabilityAnalysis.mockResolvedValue({
      cause:
        'Socket compute-artifacts failed: upstream gateway disconnected (code=gateway_disconnect)',
      message: 'Failed to fetch artifacts from Socket API',
      ok: false,
    })

    const config = createConfig()
    config.reach.runReachabilityAnalysis = true

    await handleCreateNewScan(config)

    expect(mockFetchCreateOrgFullScan).not.toHaveBeenCalled()
    expect(outputCreateNewScan).toHaveBeenCalledTimes(1)
    expect(outputCreateNewScan).toHaveBeenCalledWith(
      expect.objectContaining({ ok: false }),
      expect.anything(),
    )
    expect(warnSpy).not.toHaveBeenCalled()
  })
})

describe('handleCreateNewScan reachability fallback facts files', () => {
  let cwd: string
  let warnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.clearAllMocks()
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger)
    cwd = mkdtempSync(path.join(tmpdir(), 'socket-fallback-facts-'))
    writeFileSync(path.join(cwd, 'package.json'), '{}')
    mockFetchSupportedScanFileNames.mockResolvedValue({
      data: { size: 1 },
      ok: true,
    })
    mockFindSocketYmlSync.mockReturnValue({ ok: false })
  })

  afterEach(() => {
    warnSpy.mockRestore()
    rmSync(cwd, { recursive: true, force: true })
  })

  it('uploads the pre-analysis facts file the analysis overwrote', async () => {
    const factsPath = path.join(cwd, '.socket.facts.json')
    writeFileSync(factsPath, JSON.stringify({ producer: 'gradle' }))

    mockGetPackageFilesForScan.mockResolvedValue([
      'package.json',
      '.socket.facts.json',
    ])
    mockPerformReachabilityAnalysis.mockImplementation(async () => {
      writeFileSync(factsPath, '{"partial": true')
      return {
        cause: 'upstream gateway disconnected',
        message: 'Failed to fetch artifacts from Socket API',
        ok: false,
      }
    })

    let uploadedFacts: string | undefined
    mockFetchCreateOrgFullScan.mockImplementation(async () => {
      uploadedFacts = readFileSync(factsPath, 'utf8')
      return { data: { id: 'scan-id' }, ok: true }
    })

    const config = createConfig({ cwd, targets: [cwd] })
    config.reach.runReachabilityAnalysis = true
    config.reach.reachFallbackToRegularScan = true

    await handleCreateNewScan(config)

    expect(JSON.parse(uploadedFacts!)).toEqual({ producer: 'gradle' })
    expect(JSON.parse(readFileSync(factsPath, 'utf8'))).toEqual({
      producer: 'gradle',
    })
  })

  it('removes the report a failed analysis left behind', async () => {
    const factsPath = path.join(cwd, '.socket.facts.json')

    mockGetPackageFilesForScan.mockResolvedValue(['package.json'])
    mockPerformReachabilityAnalysis.mockImplementation(async () => {
      writeFileSync(factsPath, '{"partial": true')
      return {
        message: 'Failed to fetch artifacts from Socket API',
        ok: false,
      }
    })
    mockFetchCreateOrgFullScan.mockResolvedValue({
      data: { id: 'scan-id' },
      ok: true,
    })

    const config = createConfig({ cwd, targets: [cwd] })
    config.reach.runReachabilityAnalysis = true
    config.reach.reachFallbackToRegularScan = true

    await handleCreateNewScan(config)

    expect(existsSync(factsPath)).toBe(false)
  })
})

describe('handleCreateNewScan with --bazel', () => {
  let dir: string
  let factsPath: string

  beforeEach(() => {
    vi.clearAllMocks()
    dir = mkdtempSync(path.join(tmpdir(), 'socket-bazel-scan-'))
    factsPath = path.join(dir, 'bazel.socket.facts.json')
    writeFileSync(
      factsPath,
      JSON.stringify({
        projects: [
          { id: '//java:app', type: 'maven' },
          { id: '//go:app', type: 'golang' },
        ],
      }),
    )
    mockRunBazelFacts.mockResolvedValue({
      factsPath,
      projects: [],
      targetPath: factsPath,
    })
    mockFetchCreateOrgFullScan.mockResolvedValue({
      data: { id: 'scan-id' },
      ok: true,
    })
    mockFetchSupportedScanFileNames.mockResolvedValue({
      data: { size: 1 },
      ok: true,
    })
    mockFindSocketYmlSync.mockReturnValue({ ok: true })
    mockPerformReachabilityAnalysis.mockResolvedValue({
      data: { reachabilityReport: factsPath, tier1ReachabilityScanId: 't' },
      ok: true,
    })
  })

  afterEach(() => {
    rmSync(dir, { force: true, recursive: true })
  })

  const bazelConfig = (reachEcosystems: PURL_Type[] = []) => {
    const config = createConfig({
      bazel: { root: dir, targets: ['//...'] },
      cwd: dir,
      targets: [dir],
    })
    config.reach.runReachabilityAnalysis = true
    config.reach.reachEcosystems = reachEcosystems
    return config
  }

  it('analyses only the ecosystems Coana analyses Bazel targets of', async () => {
    await handleCreateNewScan(bazelConfig())
    expect(mockPerformReachabilityAnalysis).toHaveBeenCalledWith(
      expect.objectContaining({
        factsOnlyTypes: ['maven'],
        reachabilityOptions: expect.objectContaining({
          reachEcosystems: ['maven'],
        }),
      }),
    )
  })

  it('runs no analysis when --reach-ecosystems names none of them', async () => {
    await handleCreateNewScan(bazelConfig(['golang']))
    expect(mockPerformReachabilityAnalysis).not.toHaveBeenCalled()
    expect(mockFetchCreateOrgFullScan).toHaveBeenCalledWith(
      [factsPath],
      'fakeOrg',
      expect.anything(),
      expect.anything(),
    )
  })

  it('fails the scan when facts generation fails', async () => {
    mockRunBazelFacts.mockResolvedValueOnce(null)
    await expect(handleCreateNewScan(bazelConfig())).rejects.toThrow(
      'Socket facts generation failed for the Bazel targets //...',
    )
    expect(mockFetchCreateOrgFullScan).not.toHaveBeenCalled()
  })

  it('warns of targets reachability does not analyse only when it runs', async () => {
    const warn = vi.spyOn(logger, 'warn')
    const config = bazelConfig()
    config.reach.runReachabilityAnalysis = false
    await handleCreateNewScan(config)
    expect(warn).not.toHaveBeenCalledWith(
      expect.stringContaining('Reachability analysis does not support'),
    )
    await handleCreateNewScan(bazelConfig())
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('//go:app'))
  })
})
