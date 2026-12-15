import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { cmdCI } from '../../../../../src/commands/ci/cmd-ci.mts'
import { setCiExitCodePolicy } from '../../../../../src/utils/ci-exit-code.mts'
import { logger } from '../../../../../src/utils/logger.mts'

const { analyze, compare, listFullScans, manifestChanges, upload } = vi.hoisted(
  () => ({
    analyze: vi.fn(),
    compare: vi.fn(),
    listFullScans: vi.fn(),
    manifestChanges: vi.fn(),
    upload: vi.fn(),
  }),
)
vi.mock('../../../../../src/utils/git.mts', () => ({
  getRepoName: async () => 'project',
  gitBranch: async () => 'topic',
  detectDefaultBranch: async () => 'main',
}))
vi.mock('../../../../../src/utils/spawn.mts', () => ({
  // git rev-parse and rev-list both return just the root commit.
  spawn: async () => ({ stdout: 'a'.repeat(40) }),
}))
vi.mock('../../../../../src/commands/ci/fetch-default-org-slug.mts', () => ({
  getDefaultOrgSlug: async () => ({ ok: true, data: 'team' }),
}))
vi.mock('../../../../../src/utils/sdk.mts', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../../src/utils/sdk.mts')
  >()),
  setupSdk: async () => ({ ok: true, data: { listFullScans } }),
}))
vi.mock('../../../../../src/commands/ci/skip-unchanged-manifests.mts', () => ({
  checkCiManifestChanges: manifestChanges,
  hasTrackedManifestInputs: async () => true,
}))
vi.mock(
  '../../../../../src/commands/scan/fetch-supported-scan-file-names.mts',
  () => ({
    fetchSupportedScanFileNames: async () => ({ ok: true, data: {} }),
  }),
)
vi.mock('../../../../../src/utils/path-resolve.mts', () => ({
  getPackageFilesForScan: async () => ['package.json', 'package-lock.json'],
}))
vi.mock(
  '../../../../../src/commands/scan/perform-reachability-analysis.mts',
  () => ({
    performReachabilityAnalysis: analyze,
  }),
)
vi.mock(
  '../../../../../src/commands/scan/fetch-create-org-full-scan.mts',
  () => ({
    fetchCreateOrgFullScan: upload,
  }),
)
vi.mock('../../../../../src/commands/scan/fetch-diff-scan.mts', () => ({
  fetchDiffScan: compare,
}))
vi.mock('../../../../../src/commands/ci/publish-pr-comments.mts', () => ({
  publishPullRequestComments: vi.fn(),
}))

const regularBase = {
  id: 'regular',
  commit_hash: 'a'.repeat(40),
  scan_type: 'socket',
}
const reachBase = { ...regularBase, id: 'base', scan_type: 'socket_tier1' }

let cwd: string
beforeEach(async () => {
  cwd = await mkdtemp(path.join(tmpdir(), 'socket-ci-reach-'))
  vi.spyOn(process, 'cwd').mockReturnValue(cwd)
  vi.stubEnv('GITHUB_REF', 'refs/pull/42/merge')
  vi.stubEnv('GITHUB_BASE_REF', 'main')
  vi.stubEnv('GITHUB_BASE_SHA', 'a'.repeat(40))
  vi.stubEnv('GITHUB_EVENT_PATH', '')
  vi.stubEnv('GITHUB_SHA', 'b'.repeat(40))
  vi.stubEnv('GITHUB_REPOSITORY', 'example/project')
  listFullScans.mockResolvedValue({
    success: true,
    data: { results: [regularBase, reachBase] },
  })
  process.exitCode = 0
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllEnvs()
  setCiExitCodePolicy()
  process.exitCode = undefined
  await rm(cwd, { force: true, recursive: true })
})

function mockReport(action: string) {
  upload.mockResolvedValue({ ok: true, data: { id: 'head' } })
  const alert = {
    key: 'finding',
    action,
    type: 'criticalCVE',
    severity: 'low',
  }
  compare.mockResolvedValue({
    ok: true,
    data: {
      diff_scan: {
        id: 'diff',
        before_full_scan: { id: 'base' },
        after_full_scan: { id: 'head' },
        artifacts: {
          added: [
            {
              id: 'pkg',
              name: 'example',
              type: 'npm',
              version: '1.0.0',
              alerts: [alert],
            },
          ],
          updated: [],
          replaced: [],
          removed: [],
          unchanged: [],
        },
      },
    },
  })
  return alert
}

async function checkPullRequest(...extra: string[]) {
  const log = vi.spyOn(logger, 'log').mockImplementation(() => {})
  await cmdCI.run(
    [
      '--disable-ignore',
      '--json-format',
      'python-v1',
      '--reach',
      '--reach-min-severity',
      'high',
      '--reach-incomplete-analysis-as-error',
      ...extra,
    ],
    import.meta,
    { parentName: 'socket' },
  )
  return JSON.parse(String(log.mock.calls.at(-1)?.[0]))
}

it.each([
  { change: 'index.js', action: 'warn', code: 0, flags: [] },
  {
    change: 'package-lock.json',
    action: 'error',
    code: 1,
    flags: ['--reach-fallback-to-regular-scan'],
  },
])(
  'checks reach after a change to $change and follows policy',
  async ({ action, change, code, flags }) => {
    await writeFile(
      path.join(cwd, change),
      change === 'index.js' ? 'export default 1' : '{"lockfileVersion":3}',
    )
    const facts = path.join(cwd, '.socket.facts.json')
    analyze.mockImplementation(async () => {
      await writeFile(facts, '{}')
      return { ok: true, data: { reachabilityReport: facts } }
    })
    const alert = mockReport(action)
    const report = await checkPullRequest(...flags)
    expect(manifestChanges).not.toHaveBeenCalled()
    expect(listFullScans).toHaveBeenCalledExactlyOnceWith(
      'team',
      expect.objectContaining({
        commit_hash: 'a'.repeat(40),
        scan_type: 'socket_tier1',
      }),
    )
    expect(compare).toHaveBeenCalledWith(
      expect.objectContaining({ id1: 'base', id2: 'head' }),
    )
    expect(analyze).toHaveBeenCalledWith(
      expect.objectContaining({
        packagePaths: ['package.json', 'package-lock.json'],
        reachabilityOptions: expect.objectContaining({
          reachMinSeverity: 'high',
          reachIncompleteAnalysisAsError: true,
        }),
      }),
    )
    expect(upload).toHaveBeenCalledWith(
      ['package.json', 'package-lock.json', facts + '.br'],
      'team',
      expect.objectContaining({ scanType: 'socket_tier1' }),
      expect.anything(),
    )
    expect(report.new_alerts).toMatchObject([alert])
    expect(process.exitCode).toBe(code)
  },
)

it('stops before upload on a partial check', async () => {
  analyze.mockResolvedValue({ ok: false, message: 'Analysis incomplete' })
  const report = await checkPullRequest()
  expect(upload).not.toHaveBeenCalled()
  expect(report.error.message).toBe('Analysis incomplete')
  expect(process.exitCode).toBe(3)
})

it('still reports alerts if reach fails with blocking off', async () => {
  analyze.mockResolvedValue({ ok: false, message: 'Analysis incomplete' })
  const alert = mockReport('error')
  const report = await checkPullRequest('--disable-blocking')
  expect(upload).toHaveBeenCalledWith(
    ['package.json', 'package-lock.json'],
    'team',
    expect.objectContaining({ scanType: 'socket' }),
    expect.anything(),
  )
  expect(compare).toHaveBeenCalledWith(
    expect.objectContaining({ id1: 'regular', id2: 'head' }),
  )
  expect(report.new_alerts).toMatchObject([alert])
  expect(process.exitCode).toBe(0)
})

it('checks the reach base before analysis when fallback is off', async () => {
  listFullScans.mockResolvedValue({
    success: true,
    data: { results: [regularBase] },
  })
  const report = await checkPullRequest()
  expect(analyze).not.toHaveBeenCalled()
  expect(upload).not.toHaveBeenCalled()
  expect(report.error.message).toBe('No matching PR scan baseline found')
  expect(process.exitCode).toBe(3)
})

it('falls back when the base has only a regular scan', async () => {
  listFullScans.mockResolvedValue({
    success: true,
    data: { results: [regularBase] },
  })
  analyze.mockResolvedValue({ ok: false, message: 'Analysis incomplete' })
  mockReport('error')
  await checkPullRequest('--reach-fallback-to-regular-scan')
  expect(listFullScans).toHaveBeenCalledExactlyOnceWith(
    'team',
    expect.objectContaining({ scan_type: 'socket' }),
  )
  expect(compare).toHaveBeenCalledWith(
    expect.objectContaining({ id1: 'regular', id2: 'head' }),
  )
  expect(process.exitCode).toBe(1)
})

it('keeps an explicit scan ID when reach falls back to a regular scan', async () => {
  analyze.mockResolvedValue({ ok: false, message: 'Analysis incomplete' })
  mockReport('warn')

  await checkPullRequest(
    '--reach-fallback-to-regular-scan',
    '--base-scan-id',
    'pinned-scan',
  )

  expect(listFullScans).not.toHaveBeenCalled()
  expect(compare).toHaveBeenCalledWith(
    expect.objectContaining({ id1: 'pinned-scan', id2: 'head' }),
  )
})

it('stops before uploading a fallback scan without a regular base', async () => {
  listFullScans.mockResolvedValue({
    success: true,
    data: { results: [reachBase] },
  })
  analyze.mockResolvedValue({ ok: false, message: 'Analysis incomplete' })
  mockReport('error')
  const report = await checkPullRequest('--disable-blocking')
  expect(upload).not.toHaveBeenCalled()
  expect(compare).not.toHaveBeenCalled()
  expect(report.error.message).toBe('No matching PR scan baseline found')
  expect(process.exitCode).toBe(0)
})

it('rejects two workspace roots instead of checking only the first', async () => {
  await Promise.all(['src', 'test'].map(dir => mkdir(path.join(cwd, dir))))
  await expect(
    cmdCI.run(
      [
        '--reach',
        '--dry-run',
        '--workspace-name',
        'api',
        '--sub-path',
        'src',
        '--sub-path',
        'test',
      ],
      import.meta,
      { parentName: 'socket' },
    ),
  ).rejects.toThrow('Use only one --sub-path with --reach.')
})
