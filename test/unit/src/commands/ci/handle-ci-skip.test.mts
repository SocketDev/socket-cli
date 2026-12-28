import { afterEach, expect, it, vi } from 'vitest'

const mockFetchSupportedScanFileNames = vi.fn()
const mockGetPackageFilesForScan = vi.fn()
const mockSelectBaselineScan = vi.fn()
const mockHandleCreateNewScan = vi.fn()
const mockLog = vi.fn()
const mockGitLabApiRequest = vi.fn()
const mockProvider = vi.fn(() => 'github')

vi.mock('../../../../../src/commands/ci/fetch-default-org-slug.mts', () => ({
  getDefaultOrgSlug: async () => ({ ok: true, data: 'org' }),
}))
vi.mock(
  '../../../../../src/commands/ci/detect-ci-pull-request-context.mts',
  () => ({
    detectCiPullRequestContext: async () => ({
      baseBranch: 'main',
      baseCommitHash: 'a'.repeat(40),
      number: 12,
      provider: mockProvider(),
    }),
  }),
)
vi.mock('../../../../../src/commands/ci/select-baseline-scan.mts', () => ({
  selectBaselineScan: mockSelectBaselineScan,
}))
vi.mock('../../../../../src/commands/ci/skip-unchanged-manifests.mts', () => ({
  hasTrackedManifestInputs: async (_cwd: string, files: string[]) =>
    files.length > 0,
  checkCiManifestChanges: async () => ({
    decision: 'skip',
    changedFiles: ['src/index.ts'],
  }),
}))
vi.mock('../../../../../src/utils/gitlab.mts', () => ({
  gitLabApiRequest: mockGitLabApiRequest,
}))
vi.mock('../../../../../src/utils/config.mts', () => ({
  findSocketYmlSync: () => ({ ok: false }),
}))
vi.mock('../../../../../src/utils/git.mts', () => ({
  detectDefaultBranch: vi.fn(),
  getRepoName: vi.fn(async () => 'project'),
  gitBranch: vi.fn(async () => 'feature'),
}))
vi.mock('../../../../../src/utils/logger.mts', () => ({
  logger: { log: mockLog },
}))
vi.mock('../../../../../src/utils/path-resolve.mts', () => ({
  getPackageFilesForScan: mockGetPackageFilesForScan,
}))
vi.mock(
  '../../../../../src/commands/scan/fetch-supported-scan-file-names.mts',
  () => ({
    fetchSupportedScanFileNames: mockFetchSupportedScanFileNames,
  }),
)
vi.mock('../../../../../src/commands/scan/handle-create-new-scan.mts', () => ({
  handleCreateNewScan: mockHandleCreateNewScan,
}))
vi.mock('../../../../../src/commands/ci/pr-ignore-commands.mts', () => ({
  readPrIgnoreCommands: async () => [],
  markPrIgnoreCommandsProcessed: vi.fn(),
}))
vi.mock('../../../../../src/commands/ci/publish-pr-comments.mts', () => ({
  publishPullRequestComments: vi.fn(),
}))

afterEach(() => {
  mockFetchSupportedScanFileNames.mockReset()
  mockGetPackageFilesForScan.mockReset()
  mockSelectBaselineScan.mockReset()
  mockHandleCreateNewScan.mockReset()
  mockLog.mockReset()
  mockGitLabApiRequest.mockReset()
  mockProvider.mockReset()
  vi.unstubAllEnvs()
  vi.resetModules()
  process.exitCode = undefined
})

it.each([undefined, {}])(
  'skips source-only PRs without discovery filters (%j)',
  async manifestDiscovery => {
    mockFetchSupportedScanFileNames.mockResolvedValue({
      ok: true,
      data: { npm: { manifest: { pattern: 'package.json' } } },
    })
    mockGetPackageFilesForScan.mockResolvedValue(['package.json'])

    const { handleCi } = await import(
      '../../../../../src/commands/ci/handle-ci.mts'
    )
    await handleCi(false, false, { manifestDiscovery })

    expect(mockSelectBaselineScan).not.toHaveBeenCalled()
    expect(mockHandleCreateNewScan).not.toHaveBeenCalled()
    expect(JSON.parse(mockLog.mock.calls.at(-1)![0])).toMatchObject({
      ok: true,
      skipped: true,
      reason: 'no-manifest-changes',
      comparison_status: 'skipped',
      decision: 'not-evaluated',
      old_scan_id: null,
      new_scan_id: null,
    })
  },
)

it('publishes one skipped GitLab status for a source-only merge request', async () => {
  mockProvider.mockReturnValue('gitlab')
  vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_COMMIT_STATUS', 'true')
  vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_MERGE_PIPELINE_CHECK', '')
  vi.stubEnv('CI_PROJECT_ID', 'pipeline-project')
  vi.stubEnv('CI_COMMIT_SHA', 'pipeline-sha')
  mockFetchSupportedScanFileNames.mockResolvedValue({
    ok: true,
    data: { npm: { manifest: { pattern: 'package.json' } } },
  })
  mockGetPackageFilesForScan.mockResolvedValue(['package.json'])

  const { handleCi } = await import(
    '../../../../../src/commands/ci/handle-ci.mts'
  )
  await handleCi(false)

  expect(mockSelectBaselineScan).not.toHaveBeenCalled()
  expect(mockHandleCreateNewScan).not.toHaveBeenCalled()
  expect(mockGitLabApiRequest).toHaveBeenCalledExactlyOnceWith({
    path: 'projects/pipeline-project/statuses/pipeline-sha',
    method: 'POST',
    body: expect.objectContaining({
      state: 'skipped',
      description: 'Scan skipped because dependency manifests did not change',
    }),
  })
})

it('does not skip an explicit scan ID based on the PR commit range', async () => {
  const { handleCi } = await import(
    '../../../../../src/commands/ci/handle-ci.mts'
  )
  await handleCi(false, false, { baseScanId: 'chosen' })
  expect(mockFetchSupportedScanFileNames).not.toHaveBeenCalled()
  expect(mockSelectBaselineScan).not.toHaveBeenCalled()
  expect(mockHandleCreateNewScan).toHaveBeenCalledWith(
    expect.objectContaining({ baselineScanId: 'chosen' }),
  )
})

it('compares a source-only PR with the scanned parent of an explicit base', async () => {
  mockFetchSupportedScanFileNames.mockResolvedValue({
    ok: true,
    data: { npm: { manifest: { pattern: 'package.json' } } },
  })
  mockGetPackageFilesForScan.mockResolvedValue(['package.json'])
  mockSelectBaselineScan.mockResolvedValue({ ok: true, data: { id: 'parent' } })

  const { handleCi } = await import(
    '../../../../../src/commands/ci/handle-ci.mts'
  )
  await handleCi(false, false, { baseCommitSha: 'b'.repeat(40) })

  expect(mockHandleCreateNewScan).toHaveBeenCalledWith(
    expect.objectContaining({ baselineScanId: 'parent' }),
  )
})

it('keeps normal baseline selection when no supported manifests are discoverable', async () => {
  mockFetchSupportedScanFileNames.mockResolvedValue({
    ok: true,
    data: { npm: { manifest: { pattern: 'package.json' } } },
  })
  mockGetPackageFilesForScan.mockResolvedValue([])
  mockSelectBaselineScan.mockResolvedValue({
    ok: false,
    message: 'baseline unavailable',
    cause: 'No baseline',
  })

  const { handleCi } = await import(
    '../../../../../src/commands/ci/handle-ci.mts'
  )
  await handleCi(false)
  expect(mockGetPackageFilesForScan).toHaveBeenCalledWith(
    ['.'],
    expect.anything(),
    expect.objectContaining({ cwd: process.cwd() }),
  )
  expect(mockSelectBaselineScan).toHaveBeenCalledWith(
    expect.objectContaining({ repo: 'project' }),
  )
  expect(mockHandleCreateNewScan).not.toHaveBeenCalled()
  expect(JSON.parse(mockLog.mock.calls[0]?.[0] ?? '{}')).toMatchObject({
    message: 'baseline unavailable',
  })
})

it('compares source-only PRs when discovery filters change the scan inputs', async () => {
  mockFetchSupportedScanFileNames.mockResolvedValue({
    ok: true,
    data: { npm: { manifest: { pattern: 'package.json' } } },
  })
  mockGetPackageFilesForScan.mockResolvedValue(['package.json'])
  mockSelectBaselineScan.mockResolvedValue({ ok: true, data: { id: 'base' } })
  const { handleCi } = await import(
    '../../../../../src/commands/ci/handle-ci.mts'
  )
  const manifestDiscovery = { includeDirs: ['coverage'] }
  await handleCi(false, false, { manifestDiscovery })
  expect(mockHandleCreateNewScan).toHaveBeenCalledWith(
    expect.objectContaining({ baselineScanId: 'base', manifestDiscovery }),
  )
  expect(mockLog).not.toHaveBeenCalled()
})

it('compares source-only workspace changes against the workspace baseline', async () => {
  mockFetchSupportedScanFileNames.mockResolvedValue({
    ok: true,
    data: { npm: { manifest: { pattern: 'package.json' } } },
  })
  mockGetPackageFilesForScan.mockResolvedValue(['api/package.json'])
  mockSelectBaselineScan.mockResolvedValue({
    ok: true,
    data: { id: 'baseline' },
  })
  const { handleCi } = await import(
    '../../../../../src/commands/ci/handle-ci.mts'
  )
  await handleCi(false, false, {
    workspaceScan: { name: 'api', targets: ['api'] },
  })
  expect(mockFetchSupportedScanFileNames).not.toHaveBeenCalled()
  expect(mockSelectBaselineScan).toHaveBeenCalledWith(
    expect.objectContaining({ repo: 'project-api' }),
  )
  expect(mockHandleCreateNewScan).toHaveBeenCalledWith(
    expect.objectContaining({ baselineScanId: 'baseline', targets: ['api'] }),
  )
})

it.each([true, false])(
  'checks source-only PRs with strict mode set to %s and a forced scan otherwise',
  async strictBlocking => {
    mockFetchSupportedScanFileNames.mockResolvedValue({
      ok: true,
      data: { npm: { manifest: { pattern: 'package.json' } } },
    })
    mockGetPackageFilesForScan.mockResolvedValue(['package.json'])
    mockSelectBaselineScan.mockResolvedValue({
      ok: true,
      data: { id: 'baseline' },
    })
    const { handleCi } = await import(
      '../../../../../src/commands/ci/handle-ci.mts'
    )
    await handleCi(false, strictBlocking, { forceScan: !strictBlocking })
    expect(mockHandleCreateNewScan).toHaveBeenCalledWith(
      expect.objectContaining({
        baselineScanId: 'baseline',
        strictBlocking,
      }),
    )
  },
)
