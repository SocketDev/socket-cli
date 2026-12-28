import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { extract } from 'tar'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { cmdCI } from '../../../../../src/commands/ci/cmd-ci.mts'
import {
  parseCiReportFlags,
  writeCiReports,
  writeFullReachSarif,
} from '../../../../../src/commands/ci/report-files.mts'
import { checkCiManifestChanges } from '../../../../../src/commands/ci/skip-unchanged-manifests.mts'
import { mapDiffScanToReport } from '../../../../../src/commands/scan/diff-report.mts'
import { fetchCreateOrgFullScan } from '../../../../../src/commands/scan/fetch-create-org-full-scan.mts'
import { fetchDiffScan } from '../../../../../src/commands/scan/fetch-diff-scan.mts'
import { fetchScanData } from '../../../../../src/commands/scan/fetch-report-data.mts'
import { createGitLabDependencyReport } from '../../../../../src/commands/scan/gitlab-dependency-report.mts'
import { handlePrDiffScan } from '../../../../../src/commands/scan/handle-diff-scan.mts'
import { queryApiSafeJson } from '../../../../../src/utils/api.mts'
import { setCiExitCodePolicy } from '../../../../../src/utils/ci-exit-code.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import { getPackageFilesForScan } from '../../../../../src/utils/path-resolve.mts'

vi.mock('../../../../../src/commands/scan/fetch-diff-scan.mts', () => ({
  fetchDiffScan: vi.fn(),
}))

vi.mock('../../../../../src/commands/ci/fetch-default-org-slug.mts', () => ({
  getDefaultOrgSlug: async () => ({ ok: true, data: 'team' }),
}))
vi.mock('../../../../../src/commands/ci/select-baseline-scan.mts', () => ({
  selectBaselineScan: async () => ({ ok: true, data: { id: 'base' } }),
}))
vi.mock('../../../../../src/commands/ci/skip-unchanged-manifests.mts', () => ({
  checkCiManifestChanges: vi.fn(async () => ({ decision: 'scan' })),
  hasTrackedManifestInputs: async () => true,
}))
vi.mock(
  '../../../../../src/commands/scan/fetch-create-org-full-scan.mts',
  () => ({
    fetchCreateOrgFullScan: vi.fn(async () => ({
      ok: true,
      data: { id: headId },
    })),
  }),
)
vi.mock('../../../../../src/commands/scan/fetch-report-data.mts', () => ({
  fetchScanData: vi.fn(async () => ({ ok: true, data: { scan: [] } })),
}))
vi.mock(
  '../../../../../src/commands/scan/fetch-supported-scan-file-names.mts',
  () => ({
    fetchSupportedScanFileNames: async () => ({ ok: true, data: {} }),
  }),
)
vi.mock('../../../../../src/utils/path-resolve.mts', () => ({
  getPackageFilesForScan: vi.fn(async () => ['package.json']),
}))
vi.mock('../../../../../src/utils/api.mts', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../../src/utils/api.mts')
  >()),
  queryApiSafeJson: vi.fn(async () => ({
    ok: true,
    data: { bomFormat: 'CycloneDX' },
  })),
  sendApiRequest: vi.fn(async () => ({ ok: true, data: '' })),
}))
vi.mock('../../../../../src/utils/git.mts', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../../src/utils/git.mts')
  >()),
  detectDefaultBranch: async () => 'main',
  gitBranch: async () => 'feature',
  getRepoName: async () => 'project',
}))

const headId = '11111111-1111-4111-8111-111111111111'
const originalExitCode = process.exitCode
let cwd: string
beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-ci-files-'))
  vi.stubEnv('GITHUB_REF', '')
  vi.stubEnv('CI_MERGE_REQUEST_IID', '42')
  vi.stubEnv('CI_MERGE_REQUEST_TARGET_BRANCH_NAME', 'main')
  vi.stubEnv('CI_COMMIT_SHA', 'a'.repeat(40))
  vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_MR_NOTES', '')
  vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_COMMIT_STATUS', '')
  process.exitCode = 0
  vi.spyOn(logger, 'log').mockImplementation(() => {})
})

afterEach(async () => {
  process.exitCode = originalExitCode
  setCiExitCodePolicy()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  await fs.rm(cwd, { recursive: true, force: true })
})

const file = (name: string) => path.join(cwd, name)
const read = (name: string) => fs.readFile(file(name), 'utf8')

function run(...flags: string[]) {
  return cmdCI.run(
    [
      '--disable-ignore',
      '--json-file',
      file('report.json'),
      '--summary-file',
      file('summary.txt'),
      '--sarif-file',
      file('report.sarif'),
      '--report-link-file',
      file('link.txt'),
      '--save-submitted-files-list',
      file('files.json'),
      ...flags,
    ],
    import.meta,
    { parentName: 'socket' },
  )
}

function mockDiff(blocked: boolean, incomplete = false) {
  const alerts = blocked
    ? [{ action: 'error', key: 'new', type: 'criticalCVE' }]
    : []
  vi.mocked(fetchDiffScan).mockResolvedValueOnce({
    ok: true,
    data: {
      diff_scan: {
        id: 'diff',
        incomplete,
        html_url: 'https://socket.dev/diff',
        before_full_scan: { id: 'base' },
        after_full_scan: { id: headId, html_url: 'https://socket.dev/head' },
        artifacts: {
          added: [
            { id: 'pkg', type: 'npm', name: 'foo', version: '1.0.0', alerts },
          ],
          updated: [],
          replaced: [],
          removed: [],
          unchanged: [],
        },
      },
    },
  } as never)
}

async function expectSavedSummary() {
  const saved = JSON.parse(await read('report.json'))
  const logs = vi.mocked(logger.log).mock.calls
  expect(logs).toHaveLength(1)
  const { data, ...summary } = JSON.parse(String(logs[0]?.[0]))
  expect(data.diff_scan).toBeDefined()
  expect(saved).toEqual(summary)
}

it.each([false, true])(
  'saves just the support file for a PR with blocking=%s',
  async blocked => {
    mockDiff(blocked)
    await cmdCI.run(
      ['--disable-ignore', '--support-file', file('support.json')],
      import.meta,
      { parentName: 'socket' },
    )
    expect(process.exitCode).toBe(blocked ? 1 : 0)
    expect(await fs.readdir(cwd)).toEqual(['support.json'])
    expect(JSON.parse(await read('support.json'))).toMatchObject({
      scanId: headId,
      result: blocked ? 'blocking' : 'complete',
    })
    expect(fetchScanData).not.toHaveBeenCalled()
  },
)

it.each([false, true])(
  'saves a summary of the diff it prints with blocking=%s',
  async blocked => {
    mockDiff(blocked)
    await run(
      '--legal',
      '--license-file',
      file('license.json'),
      '--sbom-file',
      file('sbom.json'),
      '--gitlab-security-file',
      file('gitlab.json'),
      '--save-manifest-tar',
      file('inputs.tar.gz'),
    )
    expect(fetchCreateOrgFullScan).toHaveBeenCalledOnce()
    expect(fetchScanData).toHaveBeenCalledOnce()
    expect(fetchScanData).toHaveBeenCalledWith('team', headId, {
      includeLicensePolicy: true,
    })
    expect(queryApiSafeJson).toHaveBeenCalledWith(
      `orgs/team/export/cdx/${headId}`,
      expect.any(String),
    )
    expect(JSON.parse(await read('license.json'))).toEqual({})
    expect(JSON.parse(await read('files.json'))).toEqual({
      files: ['package.json'],
    })
    await extract({ cwd, file: file('inputs.tar.gz') })
    expect(await read('package.json')).toBe(
      await fs.readFile('package.json', 'utf8'),
    )
    expect(JSON.parse(await read('sbom.json')).bomFormat).toBe('CycloneDX')
    expect(JSON.parse(await read('gitlab.json')).scan.type).toBe(
      'dependency_scanning',
    )
    expect(fetchDiffScan).toHaveBeenCalledOnce()
    expect(process.exitCode).toBe(blocked ? 1 : 0)
    await expectSavedSummary()
    expect(await read('summary.txt')).toContain(
      blocked ? 'Blocking' : 'No issues found',
    )
    expect(await read('link.txt')).toBe('https://socket.dev/head\n')
    expect(JSON.parse(await read('report.sarif')).runs[0].results).toHaveLength(
      blocked ? 1 : 0,
    )
  },
)

it('applies PR ignores to GitLab and FOSSA findings while retaining dependency inventory and finding IDs', async () => {
  const alert = {
    action: 'error',
    type: 'criticalCVE',
    severity: 'critical',
  } as const
  const ignored = {
    id: 'ignore-id',
    type: 'npm',
    namespace: '@team',
    name: 'ignored',
    version: '1.0.0',
    direct: true,
    manifestFiles: [{ file: 'package-lock.json' }],
    alerts: [{ ...alert, key: 'removed', props: { id: 'removed' } }],
  } as const
  const downgraded = {
    id: 'downgrade-id',
    type: 'npm',
    name: 'downgraded',
    version: '1.0.0',
    direct: true,
    manifestFiles: [{ file: 'package-lock.json' }],
    alerts: [
      {
        ...alert,
        key: 'retained',
        actionAfterPullRequestIgnore: 'warn',
        props: { id: 'retained' },
      },
    ],
  } as const
  const scan = [
    ignored,
    {
      ...downgraded,
      alerts: [{ ...alert, key: 'retained', props: { id: 'retained' } }],
    },
  ] as never
  vi.mocked(fetchScanData).mockResolvedValueOnce({
    ok: true,
    data: { scan },
  })
  vi.mocked(fetchDiffScan).mockResolvedValueOnce({
    ok: true,
    data: {
      diff_scan: {
        id: 'diff',
        before_full_scan: { id: 'base' },
        after_full_scan: { id: 'head' },
        artifacts: {
          added: [downgraded],
          updated: [],
          replaced: [],
          removed: [],
          unchanged: [ignored],
        },
      },
    },
  } as never)

  await handlePrDiffScan({
    id1: 'base',
    id2: 'head',
    ignoreCommands: [
      {
        author: 'maintainer',
        commentId: 1,
        ignoreAll: false,
        packageName: 'npm/@team/ignored',
        version: '1.0.0',
      },
      {
        author: 'maintainer',
        commentId: 2,
        ignoreAll: false,
        packageName: 'npm/downgraded',
        version: '*',
      },
    ],
    orgSlug: 'team',
    outputKind: 'json',
    reportFiles: parseCiReportFlags({
      gitlabSecurityFile: file('gitlab.json'),
      legalFormat: 'fossa',
      jsonFile: file('fossa.json'),
      licenseFile: file('licenses.json'),
      reportLinkFile: file('link.txt'),
      summaryFile: file('summary.txt'),
    }),
  })

  const originalGitlab = createGitLabDependencyReport(scan, 'test')
  const gitlab = JSON.parse(await read('gitlab.json'))
  expect(gitlab.vulnerabilities).toEqual([
    (originalGitlab['vulnerabilities'] as unknown[])[1],
  ])
  expect(gitlab.dependency_files).toEqual(originalGitlab['dependency_files'])
  expect(JSON.parse(await read('fossa.json')).vulnerability).toEqual([
    expect.objectContaining({ id: 'retained' }),
  ])
  expect(JSON.parse(await read('licenses.json')).directDependencies).toEqual([
    expect.objectContaining({ package: 'ignored' }),
    expect.objectContaining({ package: 'downgraded' }),
  ])
  expect(await read('summary.txt')).toContain('Warning')
  expect(process.exitCode).toBe(0)
})

it.each([
  { path: 'report.sarif', blocked: false, code: 3 },
  { path: 'gitlab.json', blocked: true, code: 1 },
])(
  'keeps the diff files if $path is taken',
  async ({ blocked, code, path }) => {
    mockDiff(blocked)
    await fs.writeFile(file(path), 'prior run')
    await run('--gitlab-security-file', file('gitlab.json'))
    expect(process.exitCode).toBe(code)
    expect(await read(path)).toBe('prior run')
    await expectSavedSummary()
    expect(await read('summary.txt')).toContain(
      blocked ? 'Blocking' : 'No issues found',
    )
  },
)

it('preserves an existing GitLab report on branch builds too', async () => {
  vi.stubEnv('CI_MERGE_REQUEST_IID', '')
  vi.stubEnv('SYSTEM_PULLREQUEST_PULLREQUESTID', '')
  vi.stubEnv('SYSTEM_PULLREQUEST_PULLREQUESTNUMBER', '')
  await fs.writeFile(file('gitlab.json'), 'prior run')
  await cmdCI.run(
    ['--gitlab-security-file', file('gitlab.json')],
    import.meta,
    { parentName: 'socket' },
  )
  expect(await read('gitlab.json')).toBe('prior run')
  expect(fetchDiffScan).not.toHaveBeenCalled()
  expect(process.exitCode).toBe(3)
})

it.each(['socket', 'fossa'])(
  'writes only the status files for a skipped check (%s)',
  async format => {
    vi.mocked(checkCiManifestChanges).mockResolvedValueOnce({
      decision: 'skip',
      changedFiles: ['src/index.ts'],
    })
    await run('--legal-format', format)
    expect(fetchCreateOrgFullScan).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(0)
    expect((await fs.readdir(cwd)).sort()).toEqual([
      'report.json',
      'summary.txt',
    ])
    expect(JSON.parse(await read('report.json')).comparison_status).toBe(
      'skipped',
    )
    expect(await read('summary.txt')).toContain('not-evaluated')
  },
)

it('runs the scan when manifest discovery cannot confirm a CI skip', async () => {
  vi.mocked(checkCiManifestChanges).mockResolvedValueOnce({
    decision: 'skip',
    changedFiles: ['src/index.ts'],
  })
  vi.mocked(getPackageFilesForScan).mockRejectedValueOnce(
    new Error('Manifest directory unavailable'),
  )
  mockDiff(false)

  await run()

  expect(fetchCreateOrgFullScan).toHaveBeenCalledOnce()
  expect(JSON.parse(await read('report.json')).comparison_status).toBe(
    'complete',
  )
})

it('does not fetch or export when a complete report lacks its head scan ID', async () => {
  mockDiff(false)
  const result = await fetchDiffScan({
    id1: 'base',
    id2: headId,
    orgSlug: 'team',
  })
  if (!result.ok) {
    throw new Error('Expected a completed fixture diff')
  }
  const report = mapDiffScanToReport(result)
  await writeCiReports(
    parseCiReportFlags({ gitlabSecurityFile: file('gitlab.json') }),
    { ...report, head_scan_id: null },
    'team',
    result.data.diff_scan,
  )

  expect(fetchScanData).not.toHaveBeenCalled()
  await expect(fs.stat(file('gitlab.json'))).rejects.toMatchObject({
    code: 'ENOENT',
  })
  expect(process.exitCode).toBe(1)
})

it('keeps the comparison report when GitLab export cannot fetch the head scan', async () => {
  mockDiff(false)
  vi.mocked(fetchScanData).mockResolvedValueOnce({
    ok: false,
    message: 'Head scan unavailable',
  })

  await run('--gitlab-security-file', file('gitlab.json'))

  expect(JSON.parse(await read('report.json'))).toMatchObject({
    comparison_status: 'complete',
  })
  await expect(fs.stat(file('gitlab.json'))).rejects.toMatchObject({
    code: 'ENOENT',
  })
  expect(process.exitCode).toBe(3)
})

it('leaves prior reports intact and fails when a path is taken', async () => {
  vi.mocked(checkCiManifestChanges).mockResolvedValueOnce({
    decision: 'skip',
    changedFiles: ['src/index.ts'],
  })
  await fs.writeFile(file('summary.txt'), 'prior run')
  await run()
  expect(process.exitCode).toBe(3)
  expect(fetchCreateOrgFullScan).not.toHaveBeenCalled()
  expect(await fs.readdir(cwd)).toEqual(['summary.txt'])
  expect(await read('summary.txt')).toBe('prior run')
})

it('saves the upload error and keeps the API exit code', async () => {
  vi.mocked(fetchCreateOrgFullScan).mockResolvedValueOnce({
    ok: false,
    message: 'Upload failed',
  })
  await run('--exit-code-on-api-error', '5')
  expect(fetchDiffScan).not.toHaveBeenCalled()
  expect(process.exitCode).toBe(5)
  expect((await fs.readdir(cwd)).sort()).toEqual(['report.json', 'summary.txt'])
  expect(JSON.parse(await read('report.json')).error.message).toBe(
    'Upload failed',
  )
  expect(await read('summary.txt')).toContain('incomplete')
})

it('rejects two outputs that point to the same file before upload', async () => {
  await expect(
    run('--save-manifest-tar', file('./report.json')),
  ).rejects.toThrow('different path')
  expect(fetchCreateOrgFullScan).not.toHaveBeenCalled()
})

it('uses the same default names as scan diff and scan report', () => {
  expect(
    parseCiReportFlags({ saveReport: true, enableGitlabSecurity: true }),
  ).toMatchObject({
    companionPaths: {
      jsonFile: 'socket-report.json',
      summaryFile: 'socket-summary.txt',
      reportLinkFile: 'socket-report-link.txt',
      sbomFile: 'socket-sbom.json',
    },
    gitlabSecurityFile: 'gl-dependency-scanning-report.json',
  })
})

it('keeps the status and file list when a diff is incomplete', async () => {
  mockDiff(false, true)
  await run()
  expect(process.exitCode).toBe(3)
  expect(JSON.parse(await read('report.json')).comparison_status).toBe(
    'incomplete',
  )
  expect((await fs.readdir(cwd)).sort()).toEqual([
    'files.json',
    'report.json',
    'summary.txt',
  ])
})

it('fails if it cannot save an incomplete diff with default output', async () => {
  mockDiff(false, true)
  await fs.writeFile(file('report.json'), 'prior run')
  await cmdCI.run(
    ['--disable-ignore', '--json-file', file('report.json')],
    import.meta,
    { parentName: 'socket' },
  )
  expect(fetchDiffScan).toHaveBeenCalledOnce()
  expect(process.exitCode).toBe(3)
  expect(await read('report.json')).toBe('prior run')
})

it('requires a reach scan and a report for reachable SARIF', () => {
  const flags = { sarifReachability: 'reachable' }
  expect(() => parseCiReportFlags({ ...flags, reach: true })).toThrow(
    '--sarif-file',
  )
  expect(() => parseCiReportFlags({ ...flags, sarifFile: 'a' })).toThrow(
    '--reach',
  )
  expect(() => parseCiReportFlags({ sarifReachability: 'unknown' })).toThrow(
    'all or reachable',
  )
})

it('refuses to export reachable SARIF when the comparison has no reach facts', async () => {
  mockDiff(false)
  const result = await fetchDiffScan({
    id1: 'base',
    id2: headId,
    orgSlug: 'team',
  })
  if (!result.ok) {
    throw new Error('Expected a completed fixture diff')
  }
  const fail = vi.spyOn(logger, 'fail').mockImplementation(() => {})
  await writeCiReports(
    parseCiReportFlags({
      sarifFile: file('alerts.sarif'),
      sarifReachability: 'reachable',
      reach: true,
    }),
    mapDiffScanToReport(result),
    'team',
    result.data.diff_scan,
  )
  expect(fail).toHaveBeenCalledWith(expect.stringContaining('No reach facts'))
  expect(process.exitCode).toBe(1)
  await expect(fs.stat(file('alerts.sarif'))).rejects.toMatchObject({
    code: 'ENOENT',
  })
})

it.each([
  [{ reachOutputFile: 'facts.json' }, '--reach-output-file with --reach'],
  [{ sarifScope: 'full' }, 'full needs --reach and --sarif-file'],
  [
    {
      reach: true,
      sarifFile: 'out.sarif',
      sarifScope: 'full',
      sarifGrouping: 'bad',
    },
    'must be instance or alert',
  ],
  [
    {
      reach: true,
      sarifFile: 'out.sarif',
      sarifScope: 'full',
      sarifReachability: 'bad',
    },
    'must be all, reachable, potentially',
  ],
  [{ sarifScope: 'bad' }, 'must be diff or full'],
  [{ sarifGrouping: 'alert' }, 'needs --sarif-scope full'],
])('rejects incompatible reach output options %j', (flags, message) => {
  expect(() => parseCiReportFlags(flags)).toThrow(message)
})

it('refuses to write a full SARIF file without reach facts', async () => {
  const sarif = file('full.sarif')
  const fail = vi.spyOn(logger, 'fail').mockImplementation(() => {})
  await writeFullReachSarif(
    { filter: 'all', grouping: 'instance', path: sarif },
    undefined,
  )
  expect(fail).toHaveBeenCalledWith(expect.stringContaining('No reach facts'))
  expect(process.exitCode).toBe(1)
  await expect(fs.stat(sarif)).rejects.toMatchObject({ code: 'ENOENT' })
})
