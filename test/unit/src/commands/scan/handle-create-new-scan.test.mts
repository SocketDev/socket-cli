import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { extract } from 'tar'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { parseCiReportFlags } from '../../../../../src/commands/ci/report-files.mts'
import { detectManifestActions } from '../../../../../src/commands/manifest/detect-manifest-actions.mts'
import { finalizeTier1Scan } from '../../../../../src/commands/scan/finalize-tier1-scan.mts'
import { handleCreateNewScan } from '../../../../../src/commands/scan/handle-create-new-scan.mts'
import { outputCreateNewScan } from '../../../../../src/commands/scan/output-create-new-scan.mts'
import {
  ciExitCodeState,
  setCiExitCodePolicy,
} from '../../../../../src/utils/ci-exit-code.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import {
  BUILD_TIMEOUT,
  makeDynamicSbomInference,
  makeReachabilityOptions,
} from '../../../../reachability-options.mts'

import type { HandleCreateNewScanConfig } from '../../../../../src/commands/scan/handle-create-new-scan.mts'

const {
  mockFetchCreateOrgFullScan,
  mockFetchSupportedScanFileNames,
  mockFindSocketYmlSync,
  mockGenerateAutoManifest,
  mockGenerateRecursiveManifests,
  mockGetPackageFilesForScan,
  mockPerformReachabilityAnalysis,
  mockReadOrDefaultSocketJson,
} = vi.hoisted(() => ({
  mockFetchCreateOrgFullScan: vi.fn(),
  mockFetchSupportedScanFileNames: vi.fn(),
  mockFindSocketYmlSync: vi.fn(),
  mockGenerateAutoManifest: vi.fn(),
  mockGenerateRecursiveManifests: vi.fn(),
  mockGetPackageFilesForScan: vi.fn(),
  mockPerformReachabilityAnalysis: vi.fn(),
  mockReadOrDefaultSocketJson: vi.fn(),
}))

vi.mock(
  '../../../../../src/commands/scan/fetch-create-org-full-scan.mts',
  () => ({
    fetchCreateOrgFullScan: mockFetchCreateOrgFullScan,
  }),
)

vi.mock(
  '../../../../../src/commands/scan/fetch-supported-scan-file-names.mts',
  () => ({
    fetchSupportedScanFileNames: mockFetchSupportedScanFileNames,
  }),
)

vi.mock('../../../../../src/commands/scan/finalize-tier1-scan.mts', () => ({
  finalizeTier1Scan: vi.fn(async () => ({ data: undefined, ok: true })),
}))

vi.mock('../../../../../src/commands/scan/handle-scan-report.mts', () => ({
  handleScanReport: vi.fn(),
}))

vi.mock('../../../../../src/commands/scan/output-create-new-scan.mts', () => ({
  outputCreateNewScan: vi.fn(),
}))

vi.mock(
  '../../../../../src/commands/scan/perform-reachability-analysis.mts',
  () => ({
    performReachabilityAnalysis: mockPerformReachabilityAnalysis,
  }),
)

vi.mock('../../../../../src/utils/config.mts', () => ({
  findSocketYmlSync: mockFindSocketYmlSync,
}))

vi.mock('../../../../../src/utils/path-resolve.mts', () => ({
  getPackageFilesForScan: mockGetPackageFilesForScan,
}))

vi.mock('../../../../../src/utils/socket-json.mts', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../../src/utils/socket-json.mts')
  >()),
  readOrDefaultSocketJson: mockReadOrDefaultSocketJson,
}))

vi.mock(
  '../../../../../src/commands/manifest/detect-manifest-actions.mts',
  () => ({
    detectManifestActions: vi.fn(() => Promise.resolve({ count: 0 })),
  }),
)

vi.mock(
  '../../../../../src/commands/manifest/generate-recursive-manifests.mts',
  async importOriginal => ({
    ...(await importOriginal<
      typeof import('../../../../../src/commands/manifest/generate-recursive-manifests.mts')
    >()),
    generateRecursiveManifests: mockGenerateRecursiveManifests,
  }),
)

vi.mock(
  '../../../../../src/commands/manifest/generate_auto_manifest.mts',
  () => ({
    generateAutoManifest: mockGenerateAutoManifest,
  }),
)

vi.mock(
  '../../../../../src/commands/manifest/run-manifest-facts.mts',
  async importOriginal => ({
    ...(await importOriginal<
      typeof import('../../../../../src/commands/manifest/run-manifest-facts.mts')
    >()),
    runBazelFacts: vi.fn(),
  }),
)

async function useRealScanOutputOnce() {
  const { outputCreateNewScan: render } = await vi.importActual<
    typeof import('../../../../../src/commands/scan/output-create-new-scan.mts')
  >('../../../../../src/commands/scan/output-create-new-scan.mts')
  vi.mocked(outputCreateNewScan).mockImplementationOnce(render)
}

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

// A reachability scan going on past a build root that fails.
function dsiConfig(): HandleCreateNewScanConfig {
  const config = createConfig()
  config.reach.dynamicSbomInference = makeDynamicSbomInference({
    continueOnResolutionErrors: true,
    purlTypes: ['maven'],
  })
  config.reach.runReachabilityAnalysis = true
  return config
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

  it.each([false, true])(
    'records missing input as usage before scanning (JSON: %s)',
    async comparison => {
      setCiExitCodePolicy({ disableBlocking: true })
      mockGetPackageFilesForScan.mockResolvedValueOnce([])
      const previousCode = process.exitCode
      try {
        await handleCreateNewScan(
          createConfig({
            ...(comparison
              ? { fullScanArtifacts: false, diffReportContext: {} }
              : {}),
            outputKind: 'json',
          }),
        )
        expect(process.exitCode).toBe(2)
        expect(ciExitCodeState.kind).toBe('usage')
        if (comparison) {
          expect(outputCreateNewScan).toHaveBeenCalledWith(
            expect.objectContaining({ ok: false, message: 'Input error' }),
            expect.objectContaining({ fullScanArtifacts: false }),
          )
        }
        expect(mockFetchCreateOrgFullScan).not.toHaveBeenCalled()
      } finally {
        setCiExitCodePolicy()
        process.exitCode = previousCode
      }
    },
  )

  it('emits an incomplete comparison report when no input files qualify', async () => {
    const cwd = mkdtempSync(path.join(tmpdir(), 'socket-no-scan-input-'))
    const jsonFile = path.join(cwd, 'comparison.json')
    const previousCode = process.exitCode
    mockGetPackageFilesForScan.mockResolvedValueOnce([])
    try {
      await handleCreateNewScan(
        createConfig({
          cwd,
          targets: [cwd],
          outputKind: 'json',
          reportFiles: parseCiReportFlags({ jsonFile }),
        }),
      )

      expect(JSON.parse(readFileSync(jsonFile, 'utf8'))).toMatchObject({
        comparison_status: 'incomplete',
        error: { message: 'Input error' },
      })
      expect(process.exitCode).toBe(2)
      expect(mockFetchCreateOrgFullScan).not.toHaveBeenCalled()
    } finally {
      process.exitCode = previousCode
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('marks a comparison without a baseline as incomplete and explains strict blocking', async () => {
    const cwd = mkdtempSync(path.join(tmpdir(), 'socket-no-scan-baseline-'))
    const jsonFile = path.join(cwd, 'comparison.json')
    const warn = vi.spyOn(logger, 'warn').mockReturnValue(logger)
    try {
      writeFileSync(path.join(cwd, 'package.json'), '{}')
      await handleCreateNewScan(
        createConfig({
          cwd,
          targets: [cwd],
          report: true,
          reportOnlyFullScan: true,
          strictBlocking: true,
          reportFiles: parseCiReportFlags({ jsonFile }),
        }),
      )

      const { handleScanReport } = await import(
        '../../../../../src/commands/scan/handle-scan-report.mts'
      )
      expect(handleScanReport).toHaveBeenCalledWith(
        expect.objectContaining({
          companionPaths: expect.objectContaining({ jsonFile }),
          incompleteDiffContext: expect.objectContaining({
            newScan: expect.objectContaining({ id: expect.any(String) }),
          }),
        }),
      )
      expect(warn).toHaveBeenCalledWith(
        '--strict-blocking applies only when comparing two scans.',
      )
    } finally {
      warn.mockRestore()
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('reports output file failures after a successful upload and preserves existing files', async () => {
    const cwd = mkdtempSync(path.join(tmpdir(), 'socket-scan-output-'))
    const manifest = path.join(cwd, 'package.json')
    const archive = path.join(cwd, 'submitted.tar.gz')
    const list = path.join(cwd, 'files.json')
    const previousCode = process.exitCode
    const failure = vi.spyOn(logger, 'fail')
    try {
      writeFileSync(manifest, '{}')
      writeFileSync(list, 'old list')
      writeFileSync(archive, 'old archive')
      mockGetPackageFilesForScan.mockResolvedValueOnce([manifest])
      await handleCreateNewScan(
        createConfig({
          cwd,
          saveManifestTar: archive,
          saveSubmittedFilesList: list,
        }),
      )
      expect(mockFetchCreateOrgFullScan).toHaveBeenCalledOnce()
      expect(failure).toHaveBeenCalledWith(
        expect.stringContaining('Could not write submitted file list'),
      )
      expect(failure).toHaveBeenCalledWith(
        expect.stringContaining('Could not write submitted manifest archive'),
      )
      expect(readFileSync(list, 'utf8')).toBe('old list')
      expect(readFileSync(archive, 'utf8')).toBe('old archive')
    } finally {
      process.exitCode = previousCode
      failure.mockRestore()
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('aborts the scan when Bazel facts generation fails', async () => {
    const { runBazelFacts } = await import(
      '../../../../../src/commands/manifest/run-manifest-facts.mts'
    )
    vi.mocked(runBazelFacts).mockResolvedValueOnce(null)
    await expect(
      handleCreateNewScan(
        createConfig({ bazel: { root: '/repo', targets: ['//app:all'] } }),
      ),
    ).rejects.toThrow(
      'Socket facts generation failed for the Bazel targets //app:all',
    )
    expect(mockFetchCreateOrgFullScan).not.toHaveBeenCalled()
  })

  it.each([
    ['outside', false],
    ['inside', true],
  ])(
    'uploads a manifest link resolving %s the scan root: %s',
    async (_where, uploads) => {
      const cwd = mkdtempSync(path.join(tmpdir(), 'socket-link-scan-'))
      const outsideDir = mkdtempSync(path.join(tmpdir(), 'socket-link-out-'))
      if (!uploads) {
        await useRealScanOutputOnce()
      }
      const previousCode = process.exitCode
      const fail = vi.spyOn(logger, 'fail').mockReturnValue(logger)
      try {
        const target = uploads
          ? path.join(cwd, 'real-package.json')
          : path.join(outsideDir, 'secret.txt')
        writeFileSync(target, '{}')
        symlinkSync(target, path.join(cwd, 'package.json'))
        mockGetPackageFilesForScan.mockResolvedValueOnce([
          path.join(cwd, 'package.json'),
        ])
        await handleCreateNewScan(createConfig({ cwd, targets: [cwd] }))
        expect(mockFetchCreateOrgFullScan).toHaveBeenCalledTimes(
          uploads ? 1 : 0,
        )
        if (!uploads) {
          expect(fail).toHaveBeenCalledWith(
            expect.stringContaining('resolves outside the scan root'),
          )
          expect(process.exitCode).toBe(2)
        }
      } finally {
        process.exitCode = previousCode
        fail.mockRestore()
        rmSync(cwd, { force: true, recursive: true })
        rmSync(outsideDir, { force: true, recursive: true })
      }
    },
  )

  it.each([false, true])(
    'reports refused uploads in JSON and CI files (comparison: %s)',
    async comparison => {
      const cwd = mkdtempSync(path.join(tmpdir(), 'socket-scan-root-'))
      const project = path.join(cwd, 'project')
      const workDir = path.join(cwd, 'work')
      const target = path.join(cwd, 'outside.json')
      const jsonFile = path.join(cwd, 'comparison.json')
      const previousCode = process.exitCode
      const log = vi.spyOn(logger, 'log').mockReturnValue(logger)
      try {
        await useRealScanOutputOnce()
        mkdirSync(workDir)
        mkdirSync(project)
        writeFileSync(target, '{}')
        symlinkSync(target, path.join(project, 'package.json'))
        mockGetPackageFilesForScan.mockResolvedValueOnce([
          path.join(project, 'package.json'),
        ])
        setCiExitCodePolicy({ disableBlocking: true })
        await handleCreateNewScan(
          createConfig({
            cwd: workDir,
            targets: [project],
            outputKind: 'json',
            fullScanArtifacts: false,
            diffReportContext: comparison
              ? { requested: { oldId: 'base', newId: 'head' } }
              : undefined,
            reportFiles: parseCiReportFlags({ jsonFile }),
          }),
        )
        expect(mockFetchCreateOrgFullScan).not.toHaveBeenCalled()
        expect(process.exitCode).toBe(2)
        expect(ciExitCodeState.kind).toBe('usage')
        const error = {
          cause: expect.stringContaining('resolves outside the scan root'),
        }
        const report = {
          error,
          old_scan_id: comparison ? 'base' : null,
          new_scan_id: comparison ? 'head' : null,
        }
        expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toMatchObject(
          comparison ? report : { ok: false, ...error },
        )
        expect(JSON.parse(readFileSync(jsonFile, 'utf8'))).toMatchObject(report)
      } finally {
        setCiExitCodePolicy()
        process.exitCode = previousCode
        log.mockRestore()
        rmSync(cwd, { force: true, recursive: true })
      }
    },
  )

  it('treats a refused reachability upload as a usage error without falling back', async () => {
    const previousCode = process.exitCode
    const config = createConfig({ outputKind: 'json' })
    config.reach.runReachabilityAnalysis = true
    config.reach.reachFallbackToRegularScan = true
    setCiExitCodePolicy({ disableBlocking: true })
    mockPerformReachabilityAnalysis.mockResolvedValueOnce({
      ok: false,
      code: 2,
      message: 'Refusing to upload manifests',
      usageError: true,
    })
    try {
      await useRealScanOutputOnce()
      await handleCreateNewScan(config)

      expect(process.exitCode).toBe(2)
      expect(ciExitCodeState.kind).toBe('usage')
      expect(mockFetchCreateOrgFullScan).not.toHaveBeenCalled()
    } finally {
      setCiExitCodePolicy()
      process.exitCode = previousCode
    }
  })

  it('reports a missing submitted file while staging an archive', async () => {
    const cwd = mkdtempSync(path.join(tmpdir(), 'socket-stage-'))
    const previousCode = process.exitCode
    const fail = vi.spyOn(logger, 'fail')
    try {
      mockGetPackageFilesForScan.mockResolvedValueOnce([
        path.join(cwd, 'removed.json'),
      ])
      await handleCreateNewScan(
        createConfig({
          cwd,
          saveManifestTar: path.join(cwd, 'snapshot.tar.gz'),
        }),
      )
      expect(fail).toHaveBeenCalledWith(
        expect.stringContaining('Could not stage submitted manifest archive'),
      )
      expect(existsSync(path.join(cwd, 'snapshot.tar.gz'))).toBe(false)
      expect(process.exitCode).toBe(1)
    } finally {
      process.exitCode = previousCode
      fail.mockRestore()
      rmSync(cwd, { force: true, recursive: true })
    }
  })

  it.each([true, false])(
    'reports a missing requested facts file and preserves the upload state (staging=%s)',
    async staging => {
      const cwd = mkdtempSync(path.join(tmpdir(), 'socket-missing-ci-facts-'))
      const output = path.join(cwd, 'export.json')
      const fail = vi.spyOn(logger, 'fail').mockReturnValue(logger)
      const previousExitCode = process.exitCode
      try {
        writeFileSync(path.join(cwd, 'package.json'), '{}')
        mockPerformReachabilityAnalysis.mockResolvedValueOnce({
          ok: true,
          data: {
            reachabilityReport: staging
              ? path.join(cwd, 'missing.facts.json')
              : undefined,
            tier1ReachabilityScanId: 'tier1-id',
          },
        })
        await handleCreateNewScan(
          createConfig({
            cwd,
            reportFiles: parseCiReportFlags({
              reach: true,
              reachOutputFile: output,
            }),
            reach: {
              ...makeReachabilityOptions(),
              runReachabilityAnalysis: true,
              reachRetainFactsFile: false,
            },
          }),
        )
        expect(fail).toHaveBeenCalledWith(
          expect.stringContaining(
            staging
              ? 'Could not stage reach facts for upload'
              : 'No reach facts to save',
          ),
        )
        expect(mockFetchCreateOrgFullScan).toHaveBeenCalledTimes(
          staging ? 0 : 1,
        )
        expect(existsSync(output)).toBe(false)
      } finally {
        process.exitCode = previousExitCode
        fail.mockRestore()
        rmSync(cwd, { force: true, recursive: true })
      }
    },
  )

  it.each([true, false])(
    'reads reachability facts before cleanup for Slack reports (valid=%s)',
    async valid => {
      const { handleScanReport } = await import(
        '../../../../../src/commands/scan/handle-scan-report.mts'
      )
      const cwd = mkdtempSync(path.join(tmpdir(), 'socket-slack-facts-'))
      const factsFile = path.join(cwd, '.socket.facts.json')
      const facts = { components: [] }
      const warn = vi.spyOn(logger, 'warn')
      vi.stubEnv('SOCKET_SLACK_CONFIG_JSON', '{}')
      try {
        writeFileSync(factsFile, valid ? JSON.stringify(facts) : 'broken')
        mockPerformReachabilityAnalysis.mockResolvedValueOnce({
          ok: true,
          data: {
            reachabilityReport: factsFile,
            tier1ReachabilityScanId: 'tier1-id',
          },
        })
        await handleCreateNewScan(
          createConfig({
            cwd,
            report: true,
            reach: {
              ...makeReachabilityOptions(),
              runReachabilityAnalysis: true,
              reachRetainFactsFile: false,
            },
          }),
        )
        expect(handleScanReport).toHaveBeenCalledWith(
          expect.objectContaining({
            notificationContext: expect.objectContaining({
              reachabilityEnabled: true,
              reachabilityFacts: valid ? facts : undefined,
            }),
          }),
        )
        expect(existsSync(factsFile)).toBe(false)
        if (!valid) {
          expect(warn).toHaveBeenCalledWith(
            expect.stringContaining('could not be read'),
          )
        }
      } finally {
        vi.unstubAllEnvs()
        warn.mockRestore()
        rmSync(cwd, { force: true, recursive: true })
      }
    },
  )

  it.each([
    { name: 'no ecosystems', requested: [] },
    { name: 'some of their ecosystems', requested: ['cargo', 'maven', 'npm'] },
    { name: 'none of their ecosystems', requested: ['npm'] },
  ] as const)(
    'passes Coana the Bazel sidecar and the requested ecosystems as given when they name $name, leaving facts-only types to Coana',
    async ({ requested }) => {
      const { runBazelFacts } = await import(
        '../../../../../src/commands/manifest/run-manifest-facts.mts'
      )
      const cwd = mkdtempSync(path.join(tmpdir(), 'socket-bazel-scan-'))
      const targetPath = path.join(cwd, 'bazel.socket.facts.json')
      const entry = { factsFile: targetPath, stateDir: '/work/bazel' }
      try {
        writeFileSync(
          targetPath,
          JSON.stringify({
            projects: [
              { id: '//app:env', type: 'conda' },
              { id: '//app:lib', type: 'maven' },
            ],
          }),
        )
        vi.mocked(runBazelFacts).mockImplementationOnce(async ({ context }) => {
          context?.workDir?.entries.set(targetPath, entry)
          return { targetPath, factsPath: targetPath, projects: [] }
        })
        await handleCreateNewScan(
          createConfig({
            cwd,
            targets: [cwd],
            bazel: { root: cwd, targets: ['//app:all'] },
            reach: {
              ...makeReachabilityOptions(),
              runReachabilityAnalysis: true,
              reachEcosystems: [...requested],
            },
          }),
        )
        expect(mockPerformReachabilityAnalysis).toHaveBeenCalledWith(
          expect.objectContaining({
            factsOnlyTypes: undefined,
            reachabilityOptions: expect.objectContaining({
              reachEcosystems: requested,
            }),
            socketFactsSidecar: [entry],
          }),
        )
      } finally {
        rmSync(cwd, { force: true, recursive: true })
      }
    },
  )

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

  it('writes the submitted path list only after a successful upload', async () => {
    const cwd = mkdtempSync(path.join(tmpdir(), 'socket-submitted-list-'))
    const output = path.join(cwd, 'submitted.json')
    const archive = path.join(cwd, 'submitted.tar.gz')
    try {
      writeFileSync(path.join(cwd, 'generated.cdx.json'), 'sbom data')
      let uploadBytes: Buffer | undefined
      mockFetchCreateOrgFullScan.mockImplementationOnce(
        async (files: string[], _org, _metadata, options) => {
          expect(files.map(file => path.relative(options.cwd, file))).toEqual([
            'generated.cdx.json',
          ])
          writeFileSync(
            path.join(cwd, 'generated.cdx.json'),
            'changed before upload',
          )
          uploadBytes = readFileSync(files[0]!)
          return { data: { id: 'scan-id' }, ok: true }
        },
      )
      await handleCreateNewScan(
        createConfig({
          cwd,
          generateScanFiles: async () => ({
            cleanup: vi.fn(),
            files: [path.join(cwd, 'generated.cdx.json')],
          }),
          saveSubmittedFilesList: output,
          saveManifestTar: archive,
        }),
      )
      expect(JSON.parse(readFileSync(output, 'utf8'))).toEqual({
        files: ['generated.cdx.json'],
      })
      await extract({ cwd, file: archive })
      expect(uploadBytes?.toString()).toBe('sbom data')
      expect(readFileSync(path.join(cwd, 'generated.cdx.json'))).toEqual(
        uploadBytes,
      )

      rmSync(output)
      rmSync(archive)
      mockFetchCreateOrgFullScan.mockRejectedValueOnce(
        new Error('upload failed'),
      )
      await expect(
        handleCreateNewScan(
          createConfig({
            cwd,
            generateScanFiles: async () => ({
              cleanup: vi.fn(),
              files: [path.join(cwd, 'generated.cdx.json')],
            }),
            saveSubmittedFilesList: output,
            saveManifestTar: archive,
          }),
        ),
      ).rejects.toThrow('upload failed')
      expect(existsSync(output)).toBe(false)
      expect(existsSync(archive)).toBe(false)
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('omits inputs the SDK skipped from the submitted path list', async () => {
    const cwd = mkdtempSync(path.join(tmpdir(), 'socket-submitted-skipped-'))
    try {
      const output = path.join(cwd, 'submitted.json')
      const files = ['Pipfile.lock', 'package-lock.json'].map(name =>
        path.join(cwd, name),
      )
      mockFetchCreateOrgFullScan.mockImplementationOnce(
        async (_paths, _org, _config, options) => {
          expect(
            options.sdkOpts.onFileValidation(
              [files[0]!.replaceAll('\\', '/')],
              [files[1]],
              { operation: 'createFullScan' },
            ),
          ).toEqual({ shouldContinue: true })
          return { ok: true, data: { id: 'scan-id' } }
        },
      )
      await handleCreateNewScan(
        createConfig({
          cwd,
          generateScanFiles: async () => ({ cleanup: vi.fn(), files }),
          saveSubmittedFilesList: output,
        }),
      )
      expect(JSON.parse(readFileSync(output, 'utf8'))).toEqual({
        files: ['Pipfile.lock'],
      })
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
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

  it('generates inputs only at the selected workspace paths', async () => {
    const config = createConfig({
      autoManifest: true,
      targets: ['apps/api', 'libs/ui'],
      workspaceScan: true,
    })
    config.reach.dynamicSbomInference = makeDynamicSbomInference()
    mockGenerateRecursiveManifests.mockResolvedValueOnce([])
    mockGenerateAutoManifest.mockResolvedValue({ generatedFiles: [] })
    await handleCreateNewScan(config)
    expect(
      mockGenerateAutoManifest.mock.calls.map(([args]) => args.cwd),
    ).toEqual([
      path.resolve(config.cwd, 'apps/api'),
      path.resolve(config.cwd, 'libs/ui'),
    ])
    expect(mockGenerateRecursiveManifests).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: '/repo',
        directories: config.targets,
      }),
    )
    expect(mockGetPackageFilesForScan).toHaveBeenCalledWith(
      config.targets,
      expect.anything(),
      expect.objectContaining({
        cwd: '/repo',
        literalPaths: true,
      }),
    )
  })

  it('inherits manifest defaults within each selected workspace', async () => {
    const parent = mkdtempSync(path.join(tmpdir(), 'socket-workspace-config-'))
    const cwd = path.join(parent, 'repo')
    const targets = ['api', 'ui']
    try {
      for (const target of targets) {
        mkdirSync(path.join(cwd, target), { recursive: true })
      }
      for (const [dir, manifest] of [
        [parent, { conda: { disabled: true } }],
        [cwd, { gradle: { facts: false, disabled: true } }],
        [path.join(cwd, 'api'), { gradle: { disabled: false } }],
      ] as const) {
        writeFileSync(
          path.join(dir, 'socket.json'),
          JSON.stringify({ version: 1, defaults: { manifest } }),
        )
      }
      mockGenerateAutoManifest.mockResolvedValue({ generatedFiles: [] })
      await handleCreateNewScan(
        createConfig({ autoManifest: true, cwd, targets, workspaceScan: true }),
      )
      for (const [i, target] of targets.entries()) {
        const { sockJson } = mockGenerateAutoManifest.mock.calls[i]![0]
        expect(sockJson.defaults.manifest).toEqual({
          gradle: { disabled: target === 'ui', facts: false },
        })
        expect(detectManifestActions).toHaveBeenCalledWith(
          sockJson,
          path.join(cwd, target),
          undefined,
        )
      }
    } finally {
      rmSync(parent, { force: true, recursive: true })
    }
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

  it('passes exclusions to auto-manifest detection and runs recursive generation only for included ecosystems', async () => {
    const { detectManifestActions } = await import(
      '../../../../../src/commands/manifest/detect-manifest-actions.mts'
    )
    const config = createConfig({
      autoManifest: true,
      manifestDiscovery: { excludedEcosystems: ['maven'] },
    })
    config.reach.dynamicSbomInference = makeDynamicSbomInference()
    await handleCreateNewScan(config)
    expect(detectManifestActions).toHaveBeenCalledWith({}, '/repo', ['maven'])
    expect(mockGenerateRecursiveManifests).toHaveBeenCalledWith(
      expect.objectContaining({ purlTypes: ['nuget'] }),
    )
  })

  it('skips recursive generation when all selected ecosystems are excluded', async () => {
    const config = createConfig({
      manifestDiscovery: { excludedEcosystems: ['maven', 'nuget'] },
    })
    config.reach.dynamicSbomInference = makeDynamicSbomInference()
    await handleCreateNewScan(config)
    expect(mockGenerateRecursiveManifests).not.toHaveBeenCalled()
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

    const config = createConfig({
      autoManifest: false,
      targets: ['/repo/service-a'],
    })
    config.reach.dynamicSbomInference = makeDynamicSbomInference()

    await handleCreateNewScan(config)

    expect(mockGenerateRecursiveManifests).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: '/repo',
        directories: ['/repo/service-a'],
      }),
    )
    // generateAutoManifest is what would pull in conda and bazel; the flag on
    // its own must never reach it.
    expect(mockGenerateAutoManifest).not.toHaveBeenCalled()
    expect(mockGetPackageFilesForScan).toHaveBeenCalledWith(
      ['/repo/service-a', '/repo/service-a/.socket.facts.json'],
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

  it('keeps the reachability report when linking it to the scan fails', async () => {
    const cwd = mkdtempSync(path.join(tmpdir(), 'socket-reach-link-'))
    const report = path.join(cwd, '.socket.facts.json')
    writeFileSync(report, '{}')
    vi.mocked(finalizeTier1Scan).mockResolvedValueOnce({
      message: 'Link request failed',
      ok: false,
    })
    mockPerformReachabilityAnalysis.mockResolvedValue({
      data: {
        reachabilityReport: '.socket.facts.json',
        tier1ReachabilityScanId: 'tier1-id',
      },
      ok: true,
    })
    try {
      const config = createConfig({ cwd, targets: [cwd] })
      config.reach.runReachabilityAnalysis = true
      await handleCreateNewScan(config)
      expect(existsSync(report)).toBe(true)
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('Link request failed'),
      )
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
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

describe('handleCreateNewScan scan report failures', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFetchSupportedScanFileNames.mockResolvedValue({
      data: { size: 1 },
      ok: true,
    })
    mockFindSocketYmlSync.mockReturnValue({ ok: false })
    mockGetPackageFilesForScan.mockResolvedValue(['package.json'])
  })

  it('reports a missing scan ID instead of requesting a report without one', async () => {
    mockFetchCreateOrgFullScan.mockResolvedValue({
      data: {},
      ok: true,
    })

    await handleCreateNewScan(createConfig({ report: true }))

    expect(outputCreateNewScan).toHaveBeenCalledWith(
      expect.objectContaining({
        cause: 'Server did not respond with a scan ID',
        message: 'Missing Scan ID',
        ok: false,
      }),
      expect.objectContaining({ failureKind: 'api' }),
    )
  })

  it('surfaces supported-file lookup failures before scanning local files', async () => {
    const failure = { message: 'service unavailable', ok: false }
    mockFetchSupportedScanFileNames.mockResolvedValueOnce(failure)

    await handleCreateNewScan(createConfig())

    expect(outputCreateNewScan).toHaveBeenCalledWith(
      failure,
      expect.objectContaining({
        failureKind: 'api',
        interactive: false,
        outputKind: 'text',
      }),
    )
    expect(mockGetPackageFilesForScan).not.toHaveBeenCalled()
    expect(mockFetchCreateOrgFullScan).not.toHaveBeenCalled()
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
    config.fullScanArtifacts = true

    await handleCreateNewScan(config)

    expect(mockFetchCreateOrgFullScan).not.toHaveBeenCalled()
    expect(outputCreateNewScan).toHaveBeenCalledTimes(1)
    expect(outputCreateNewScan).toHaveBeenCalledWith(
      expect.objectContaining({ ok: false }),
      expect.objectContaining({ fullScanArtifacts: true }),
    )
    expect(warnSpy).not.toHaveBeenCalled()
  })

  describe('going on past a build root that failed', () => {
    const failed = {
      blame: 'project',
      dir: '/repo/app',
      ecosystem: 'maven',
      skipped: true,
      status: 'failed',
    }
    const generated = {
      dir: '/repo/lib',
      ecosystem: 'maven',
      factsPath: '/repo/lib/pom.xml.socket.facts.json',
      status: 'generated',
    }

    it('falls back to a regular scan of the POM when no build root produced facts', async () => {
      mockGenerateRecursiveManifests.mockResolvedValueOnce([failed])
      mockGetPackageFilesForScan.mockResolvedValueOnce(['/repo/app/pom.xml'])
      const config = dsiConfig()
      config.reach.reachFallbackToRegularScan = true

      await handleCreateNewScan(config)

      const message =
        'No build root produced Socket facts, which reachability analysis with --dynamic-sbom-inference needs'
      expect(mockPerformReachabilityAnalysis).not.toHaveBeenCalled()
      expect(mockFetchCreateOrgFullScan).toHaveBeenCalledWith(
        ['/repo/app/pom.xml'],
        'fakeOrg',
        expect.objectContaining({ scanType: 'socket' }),
        expect.anything(),
      )
      expect(outputCreateNewScan).toHaveBeenCalledWith(
        expect.objectContaining({ ok: true }),
        expect.objectContaining({
          reachabilityFallback: {
            cause: expect.stringMatching(/^- Fix the build roots/),
            message,
          },
        }),
      )
      expect(warnSpy.mock.calls.map(({ 0: m }) => m)).toEqual([
        expect.stringMatching(
          new RegExp(
            `^${message}\\. Falling back to a regular SCA scan without reachability results\\.\\n- Fix the build roots`,
          ),
        ),
        expect.stringMatching(/^The scan reads the manifest files/),
      ])
    })

    it('fails when no build root produced facts, without the fallback flag', async () => {
      mockGenerateRecursiveManifests.mockResolvedValueOnce([failed])

      await expect(handleCreateNewScan(dsiConfig())).rejects.toThrow(
        /No build root produced Socket facts/,
      )
      expect(mockFetchCreateOrgFullScan).not.toHaveBeenCalled()
    })

    it.for([
      {
        reachUseOnlyPregeneratedSboms: false,
        uploaded: [generated.factsPath, '/repo/app/pom.xml'],
        warning: /^The scan reads the manifest files/,
      },
      {
        reachUseOnlyPregeneratedSboms: true,
        uploaded: [generated.factsPath],
        warning: /^The scan leaves out the build roots that failed/,
      },
    ])(
      'says what the upload does with the manifests of the roots it left out (only SBOMs: $reachUseOnlyPregeneratedSboms)',
      async ({ reachUseOnlyPregeneratedSboms, uploaded, warning }) => {
        mockGenerateRecursiveManifests.mockResolvedValueOnce([
          generated,
          failed,
        ])
        mockGetPackageFilesForScan.mockResolvedValueOnce([
          generated.factsPath,
          '/repo/app/pom.xml',
        ])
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
        const config = dsiConfig()
        config.reach.reachUseOnlyPregeneratedSboms =
          reachUseOnlyPregeneratedSboms

        await handleCreateNewScan(config)

        expect(mockFetchCreateOrgFullScan).toHaveBeenCalledWith(
          [...uploaded, '.socket.facts.json'],
          'fakeOrg',
          expect.anything(),
          expect.anything(),
        )
        expect(warnSpy.mock.calls.map(({ 0: m }) => m)).toEqual([
          expect.stringMatching(/^The analysis leaves out/),
          expect.stringMatching(warning),
        ])
      },
    )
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
