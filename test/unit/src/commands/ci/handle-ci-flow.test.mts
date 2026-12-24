import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  prepareBitbucketComments: vi.fn(),
  buildkiteCommentTarget: vi.fn(),
  detectCiPullRequestContext: vi.fn(),
  getGithubPullRequest: vi.fn(),
  getDefaultOrgSlug: vi.fn(),
  handleCreateNewScan: vi.fn(),
  publishPullRequestComments: vi.fn(),
  publishGitLabMergeRequestNotes: vi.fn(),
  gitLabApiRequest: vi.fn(),
  readPrIgnoreCommands: vi.fn(),
  selectBaselineScan: vi.fn(),
  selectRepoHeadBaselineScan: vi.fn(),
  setCiExitCode: vi.fn(),
  loggerLog: vi.fn(),
  debugDir: vi.fn(),
  debugFn: vi.fn(),
  gitBranch: vi.fn(),
  detectDefaultBranch: vi.fn(),
  getRepoName: vi.fn(),
  readOrDefaultSocketJsonUp: vi.fn(),
  serializeResultJson: vi.fn((value: unknown) => JSON.stringify(value)),
  constants: {
    ENV: {
      GITHUB_API_URL: 'https://api.github.com',
      SOCKET_CLI_GITHUB_TOKEN: '',
    },
    REPORT_LEVEL_ERROR: 'error',
  },
}))

vi.mock('../../../../../src/commands/ci/bitbucket-comments.mts', () => ({
  prepareBitbucketComments: mocks.prepareBitbucketComments,
}))
vi.mock(
  '../../../../../src/commands/ci/detect-ci-pull-request-context.mts',
  async importOriginal => ({
    ...(await importOriginal<
      typeof import('../../../../../src/commands/ci/detect-ci-pull-request-context.mts')
    >()),
    buildkiteCommentTarget: mocks.buildkiteCommentTarget,
    detectCiPullRequestContext: mocks.detectCiPullRequestContext,
  }),
)
vi.mock('../../../../../src/commands/ci/fetch-default-org-slug.mts', () => ({
  getDefaultOrgSlug: mocks.getDefaultOrgSlug,
}))
vi.mock('../../../../../src/commands/ci/publish-pr-comments.mts', () => ({
  publishPullRequestComments: mocks.publishPullRequestComments,
}))
vi.mock('../../../../../src/commands/ci/publish-gitlab-mr-notes.mts', () => ({
  publishGitLabMergeRequestNotes: mocks.publishGitLabMergeRequestNotes,
}))
vi.mock(
  '../../../../../src/commands/ci/pr-ignore-commands.mts',
  async importOriginal => ({
    ...(await importOriginal<
      typeof import('../../../../../src/commands/ci/pr-ignore-commands.mts')
    >()),
    readPrIgnoreCommands: mocks.readPrIgnoreCommands,
  }),
)
vi.mock('../../../../../src/commands/ci/select-baseline-scan.mts', () => ({
  selectBaselineScan: mocks.selectBaselineScan,
  selectRepoHeadBaselineScan: mocks.selectRepoHeadBaselineScan,
}))
vi.mock('../../../../../src/commands/scan/handle-create-new-scan.mts', () => ({
  handleCreateNewScan: mocks.handleCreateNewScan,
}))
vi.mock('../../../../../src/constants.mts', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../../../../../src/constants.mts')>()
  return {
    ...actual,
    ENV: mocks.constants.ENV,
    default: new Proxy(actual.default, {
      get(target, key) {
        return key === 'ENV' ? mocks.constants.ENV : Reflect.get(target, key)
      },
    }),
  }
})
vi.mock(
  '../../../../../src/commands/scan/fetch-supported-scan-file-names.mts',
  () => ({
    fetchSupportedScanFileNames: async () => ({
      ok: false,
      message: 'unavailable',
    }),
  }),
)
vi.mock('../../../../../src/utils/ci-exit-code.mts', () => ({
  setCiExitCode: mocks.setCiExitCode,
}))
vi.mock('../../../../../src/utils/debug.mts', () => ({
  debugDir: mocks.debugDir,
  debugFn: mocks.debugFn,
}))
vi.mock('../../../../../src/utils/git.mts', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../../src/utils/git.mts')
  >()),
  detectDefaultBranch: mocks.detectDefaultBranch,
  getRepoName: mocks.getRepoName,
  gitBranch: mocks.gitBranch,
}))
vi.mock('../../../../../src/utils/github.mts', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../../src/utils/github.mts')
  >()),
  getOctokit: () => ({ pulls: { get: mocks.getGithubPullRequest } }),
}))
vi.mock('../../../../../src/utils/socket-json.mts', () => ({
  readOrDefaultSocketJsonUp: mocks.readOrDefaultSocketJsonUp,
}))
vi.mock('../../../../../src/utils/logger.mts', () => ({
  logger: { log: mocks.loggerLog },
}))
vi.mock('../../../../../src/utils/serialize-result-json.mts', () => ({
  serializeResultJson: mocks.serializeResultJson,
}))
vi.mock('../../../../../src/utils/gitlab.mts', () => ({
  gitLabApiRequest: mocks.gitLabApiRequest,
}))

import {
  getCiEnv,
  handleCi,
} from '../../../../../src/commands/ci/handle-ci.mts'
import { parseCiReportFlags } from '../../../../../src/commands/ci/report-files.mts'

const cleanOutcome = { blocking: false, incomplete: false, reportUrl: null }

beforeEach(() => {
  vi.clearAllMocks()
  process.exitCode = 0
  for (const key of [
    'BITBUCKET_BRANCH',
    'BITBUCKET_COMMIT',
    'BITBUCKET_PR_ID',
    'BUILDKITE',
    'BUILDKITE_BRANCH',
    'BUILDKITE_COMMIT',
    'BUILDKITE_PULL_REQUEST',
    'BUILD_REASON',
    'CI_COMMIT_BRANCH',
    'CI_DEFAULT_BRANCH',
    'CI_MERGE_REQUEST_IID',
    'CI_MERGE_REQUEST_SOURCE_BRANCH_NAME',
    'CI_PIPELINE_SOURCE',
    'DEFAULT_BRANCH',
    'GITHUB_EVENT_NAME',
    'GITHUB_HEAD_REF',
    'GITHUB_REF',
    'SYSTEM_PULLREQUEST_PULLREQUESTID',
  ]) {
    vi.stubEnv(key, undefined)
  }
  vi.stubEnv('GITHUB_REPOSITORY', 'SocketDev/socket-cli')
  vi.stubEnv('GITHUB_SERVER_URL', 'https://github.com')
  mocks.constants.ENV.SOCKET_CLI_GITHUB_TOKEN = ''
  mocks.getDefaultOrgSlug.mockResolvedValue({ ok: true, data: 'socket' })
  mocks.detectCiPullRequestContext.mockResolvedValue({ number: 0 })
  mocks.readPrIgnoreCommands.mockResolvedValue([])
  mocks.gitBranch.mockResolvedValue('feature/test')
  mocks.getRepoName.mockResolvedValue('socket-cli')
  mocks.readOrDefaultSocketJsonUp.mockResolvedValue({})
  mocks.selectBaselineScan.mockResolvedValue({ ok: true, data: { id: 'base' } })
  mocks.selectRepoHeadBaselineScan.mockResolvedValue({
    ok: true,
    data: { id: 'repository-head' },
  })
  mocks.handleCreateNewScan.mockResolvedValue(undefined)
  mocks.publishPullRequestComments.mockResolvedValue(undefined)
})

afterEach(() => vi.unstubAllEnvs())

const emptyIgnoreEffects = {
  effectiveCommands: [],
  removedPackages: [],
  retainedPackages: [],
  downgradedPackages: [],
}

async function reportDiff() {
  await handleCi(true)
  await mocks.handleCreateNewScan.mock.calls[0]![0].onDiffReport(
    'diff-17',
    cleanOutcome,
    emptyIgnoreEffects,
  )
}

describe('CI scan orchestration', () => {
  it('sends the selected commit details and omits them when the revision is missing', async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), 'socket-ci-commit-'))
    try {
      const git = (...args: string[]) =>
        execFileSync(
          'git',
          [
            '-c',
            'user.name=Build Service',
            '-c',
            'user.email=build@example.invalid',
            '-c',
            'commit.gpgsign=false',
            '-c',
            'core.hooksPath=',
            ...args,
          ],
          { cwd, encoding: 'utf8' },
        ).trim()
      git('init', '-q')
      git('config', 'i18n.logOutputEncoding', 'ISO-8859-1')
      git(
        'commit',
        '--allow-empty',
        '--author=Example Autór <author@example.invalid>',
        '-qm',
        'Update dependencies',
        '-m',
        'Keep the lockfile in sync.',
      )
      const commitSha = git('rev-parse', 'HEAD')
      git('commit', '--allow-empty', '-qm', `${'a'.repeat(196)}😀 extra`)
      const unicode = git('rev-parse', 'HEAD')
      git('commit', '--allow-empty', '-qm', 'b'.repeat(201))
      const ascii = git('rev-parse', 'HEAD')
      git('replace', commitSha, ascii)
      const missing = 'a'.repeat(40)

      for (const sha of [commitSha, unicode, ascii, missing]) {
        // eslint-disable-next-line no-await-in-loop -- One CI invocation at a time.
        await handleCi(false, false, false, { cwd, ref: { commitSha: sha } })
      }

      expect(
        mocks.handleCreateNewScan.mock.calls.map(([config]) => [
          config.commitHash,
          config.commitMessage,
          config.committers,
        ]),
      ).toEqual([
        [
          commitSha,
          'Update dependencies\n\nKeep the lockfile in sync.',
          'Example Autór',
        ],
        [unicode, `${'a'.repeat(196)}...`, 'Build Service'],
        [ascii, `${'b'.repeat(197)}...`, 'Build Service'],
        [missing, '', ''],
      ])
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })

  it.each([
    ['GITHUB_EVENT_NAME', 'pull_request'],
    ['GITHUB_EVENT_NAME', 'pull_request_target'],
    ['CI_PIPELINE_SOURCE', 'merge_request_event'],
    ['BUILD_REASON', 'PullRequest'],
  ])('keeps the head on %s=%s without a PR number', async (key, value) => {
    vi.stubEnv(key, value)
    await handleCi(true)
    expect(mocks.handleCreateNewScan).toHaveBeenCalledWith(
      expect.objectContaining({ defaultBranch: false, pendingHead: false }),
    )
  })

  it('returns a Python-compatible usage error on a branch pipeline', async () => {
    await handleCi(true, true)
    expect(mocks.setCiExitCode).toHaveBeenCalledWith('usage')
    expect(JSON.parse(mocks.loggerLog.mock.calls[0]![0])).toMatchObject({
      comparison_status: 'unsupported',
      error: { message: expect.stringContaining('pull request comparison') },
    })
    expect(mocks.handleCreateNewScan).not.toHaveBeenCalled()
  })

  it('passes branch report paths to the full scan', async () => {
    const reportFiles = parseCiReportFlags({ saveReport: true })

    await handleCi(false, false, false, { reportFiles })

    expect(mocks.handleCreateNewScan).toHaveBeenCalledWith(
      expect.objectContaining({ fullScanArtifacts: true, reportFiles }),
    )
    expect(mocks.selectBaselineScan).not.toHaveBeenCalled()
  })

  it('saves the comparison error when a PR job has no usable PR ID', async () => {
    vi.stubEnv('GITHUB_EVENT_NAME', 'pull_request')
    const dir = await mkdtemp(path.join(os.tmpdir(), 'socket-ci-no-pr-'))
    const jsonFile = path.join(dir, 'report.json')
    const summaryFile = path.join(dir, 'summary.txt')
    const reportFiles = parseCiReportFlags({ jsonFile, summaryFile })
    try {
      await handleCi(false, false, false, { reportFiles })

      const output = JSON.parse(mocks.loggerLog.mock.calls[0]![0])
      expect(output.comparison_status).toBe('unsupported')
      expect(JSON.parse(await readFile(jsonFile, 'utf8'))).toEqual(output)
      expect(await readFile(summaryFile, 'utf8')).toBe(
        'Comparison unsupported. Decision: unknown.\n',
      )
      expect(mocks.handleCreateNewScan).not.toHaveBeenCalled()
      expect(mocks.setCiExitCode).toHaveBeenCalledWith('usage')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('posts a report-only full scan verdict to the GitLab branch commit', async () => {
    vi.stubEnv('CI_COMMIT_BRANCH', 'release-check')
    vi.stubEnv('CI_PROJECT_ID', 'pipeline-project')
    vi.stubEnv('CI_COMMIT_SHA', 'pipeline-sha')
    vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_COMMIT_STATUS', 'true')
    vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_MERGE_PIPELINE_CHECK', 'true')
    mocks.handleCreateNewScan.mockImplementation(async config => {
      config.onFullScanReport({
        blocking: true,
        reportUrl: 'https://dashboard.test/sbom/1',
      })
    })

    await handleCi(false, false, false, { reportOnlyFullScan: true })

    expect(mocks.selectBaselineScan).not.toHaveBeenCalled()
    expect(mocks.gitLabApiRequest).toHaveBeenCalledExactlyOnceWith({
      path: 'projects/pipeline-project/statuses/pipeline-sha',
      method: 'POST',
      body: expect.objectContaining({
        state: 'success',
        ref: 'release-check',
        description: 'Policy findings detected; this scan is non-blocking',
        target_url: 'https://dashboard.test/sbom/1',
      }),
    })
  })

  it('does not report an incomplete GitLab comparison as successful when blocking is disabled', async () => {
    vi.stubEnv('CI_PROJECT_ID', 'pipeline-project')
    vi.stubEnv('CI_COMMIT_SHA', 'pipeline-sha')
    vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_COMMIT_STATUS', 'true')
    vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_MERGE_PIPELINE_CHECK', '')
    mocks.detectCiPullRequestContext.mockResolvedValue({
      number: 42,
      provider: 'gitlab',
    })
    mocks.selectBaselineScan.mockResolvedValue({
      ok: false,
      message: 'No matching PR scan baseline found',
    })

    await handleCi(false, false, false, { disableBlocking: true })

    expect(mocks.handleCreateNewScan).not.toHaveBeenCalled()
    expect(mocks.gitLabApiRequest).toHaveBeenCalledExactlyOnceWith({
      path: 'projects/pipeline-project/statuses/pipeline-sha',
      method: 'POST',
      body: expect.objectContaining({
        state: 'failed',
        description: expect.stringContaining('Diff incomplete'),
      }),
    })
  })

  it('uses the explicit scan branch and commit in Python JSON', async () => {
    mocks.detectCiPullRequestContext.mockResolvedValue({
      number: 42,
      provider: 'github',
    })
    vi.stubEnv('GITHUB_HEAD_REF', 'side')
    vi.stubEnv('GITHUB_SHA', 'abc123')
    const commitSha = 'e'.repeat(40)
    await handleCi(true, true, false, {
      ref: { branch: 'refs/heads/release', commitSha },
    })
    expect(mocks.handleCreateNewScan.mock.calls[0]![0]).toMatchObject({
      branchName: 'release',
      commitHash: commitSha,
      pythonJsonContext: { branch: 'release', commitSha },
    })
  })

  it('reports an organization lookup failure and stops before scanning', async () => {
    const failure = {
      ok: false,
      code: 403,
      message: 'organization access denied',
    }
    mocks.getDefaultOrgSlug.mockResolvedValue(failure)

    await handleCi(true)

    expect(mocks.setCiExitCode).toHaveBeenCalledWith('api', 403)
    expect(mocks.loggerLog).toHaveBeenCalledWith(JSON.stringify(failure))
    expect(mocks.handleCreateNewScan).not.toHaveBeenCalled()
  })

  it('compares a branch build with an explicit scan ID without reading PR comments', async () => {
    await handleCi(false, true, false, { baseScanId: 'chosen' })

    expect(mocks.selectBaselineScan).not.toHaveBeenCalled()
    expect(mocks.readPrIgnoreCommands).not.toHaveBeenCalled()
    expect(mocks.handleCreateNewScan).toHaveBeenCalledWith(
      expect.objectContaining({
        baselineScanId: 'chosen',
        pythonJsonFormat: true,
      }),
    )
  })

  it.each([
    {
      GITHUB_REPOSITORY: 'example/project',
      GITHUB_REF_TYPE: 'branch',
      GITHUB_REF_NAME: 'release/test',
      GITHUB_SHA: 'head',
    },
    {
      CI_PROJECT_PATH: 'example/project',
      CI_COMMIT_BRANCH: 'release/test',
      CI_COMMIT_SHA: 'head',
    },
    {
      BUILD_REPOSITORY_NAME: 'example/project',
      BUILD_SOURCEBRANCH: 'refs/heads/release/test',
      BUILD_SOURCEVERSION: 'head',
    },
    {
      BUILDKITE: 'true',
      BUILDKITE_REPO: 'git@github.com:example/project.git',
      BUILDKITE_BRANCH: 'release/test',
      BUILDKITE_COMMIT: 'head',
    },
    {
      BITBUCKET_REPO_FULL_NAME: 'example/project',
      BITBUCKET_BRANCH: 'release/test',
      BITBUCKET_COMMIT: 'head',
    },
  ])('identifies a failed branch comparison in Python JSON (%j)', async env => {
    for (const key of Object.keys(getCiEnv())) {
      vi.stubEnv(key, undefined)
    }
    for (const [key, value] of Object.entries(env)) {
      vi.stubEnv(key, value)
    }
    mocks.selectBaselineScan.mockResolvedValue({
      ok: false,
      message: 'No matching PR scan baseline found',
    })

    await handleCi(false, true, false, { baseCommitSha: 'b'.repeat(40) })

    expect(JSON.parse(mocks.loggerLog.mock.calls[0]![0])).toMatchObject({
      comparison_status: 'incomplete',
      repo: 'example/project',
      branch: 'release/test',
      commit_sha: 'head',
    })
  })

  it('looks up an explicit commit across branches in the named workspace', async () => {
    mocks.detectCiPullRequestContext.mockResolvedValue({
      number: 42,
      baseBranch: 'main',
      baseCommitHash: 'a'.repeat(40),
      provider: 'github',
    })
    const baseCommitSha = 'b'.repeat(40)
    await handleCi(false, false, false, {
      baseCommitSha,
      baselineStrategy: 'repo-head',
      workspaceScan: { name: 'web', targets: ['apps/web'] },
    })

    expect(mocks.selectBaselineScan).toHaveBeenCalledWith({
      branch: '',
      commitHash: baseCommitSha,
      orgSlug: 'socket',
      repo: 'socket-cli-web',
      scanType: 'socket',
    })
    expect(mocks.handleCreateNewScan).toHaveBeenCalledWith(
      expect.objectContaining({ baselineScanId: 'base' }),
    )
    expect(mocks.selectRepoHeadBaselineScan).not.toHaveBeenCalled()
  })

  it('compares a PR with a moving repository head in the scan workspace', async () => {
    mocks.detectCiPullRequestContext.mockResolvedValue({
      number: 42,
      baseBranch: 'release',
      baseCommitHash: 'a'.repeat(40),
      provider: 'github',
    })

    await handleCi(false, false, false, {
      baselineStrategy: 'repo-head',
      workspace: 'my-workspace',
    })

    expect(mocks.selectRepoHeadBaselineScan).toHaveBeenCalledWith({
      orgSlug: 'socket',
      repo: 'socket-cli',
      scanType: 'socket',
      workspace: 'my-workspace',
    })
    expect(mocks.selectBaselineScan).not.toHaveBeenCalled()
    expect(mocks.handleCreateNewScan).toHaveBeenCalledWith(
      expect.objectContaining({ baselineScanId: 'repository-head' }),
    )
  })

  it('keeps an explicit scan ID ahead of repository-head lookup', async () => {
    mocks.detectCiPullRequestContext.mockResolvedValue({ number: 42 })

    await handleCi(false, false, false, {
      baseScanId: 'chosen',
      baselineStrategy: 'repo-head',
    })

    expect(mocks.selectRepoHeadBaselineScan).not.toHaveBeenCalled()
    expect(mocks.selectBaselineScan).not.toHaveBeenCalled()
    expect(mocks.handleCreateNewScan).toHaveBeenCalledWith(
      expect.objectContaining({ baselineScanId: 'chosen' }),
    )
  })

  it('reports an incomplete comparison when the repository has no matching head', async () => {
    mocks.detectCiPullRequestContext.mockResolvedValue({ number: 42 })
    mocks.selectRepoHeadBaselineScan.mockResolvedValue({
      ok: false,
      message: 'No matching repository head scan found',
    })

    await handleCi(false, true, false, { baselineStrategy: 'repo-head' })

    expect(mocks.setCiExitCode).toHaveBeenCalledWith('infrastructure', 3)
    expect(JSON.parse(mocks.loggerLog.mock.calls[0]![0])).toMatchObject({
      comparison_status: 'incomplete',
    })
    expect(mocks.handleCreateNewScan).not.toHaveBeenCalled()
  })

  it.each([false, true])(
    'uses imported routing or explicit overrides (overrides=%s)',
    async useOverrides => {
      mocks.detectCiPullRequestContext.mockResolvedValue({
        number: 42,
        baseBranch: 'main',
        baseCommitHash: 'a'.repeat(40),
        provider: 'github',
      })
      mocks.readOrDefaultSocketJsonUp.mockResolvedValue({
        defaults: {
          scan: {
            create: { repo: 'imported', branch: 'release', workspace: 'team' },
          },
        },
      })
      const baseCommitSha = 'b'.repeat(40)
      const repoName = useOverrides ? 'override-web' : 'imported-web'
      const branchName = useOverrides ? 'next' : 'release'
      const workspace = useOverrides ? 'another-team' : 'team'

      await handleCi(false, true, false, {
        baseCommitSha,
        workspaceScan: { name: 'web', targets: ['apps/web'] },
        ...(useOverrides
          ? {
              repo: 'override',
              ref: { branch: 'next' },
              workspace: 'another-team',
            }
          : {}),
      })

      expect(mocks.selectBaselineScan).toHaveBeenCalledWith({
        branch: '',
        commitHash: baseCommitSha,
        orgSlug: 'socket',
        repo: repoName,
        scanType: 'socket',
        workspace,
      })
      expect(mocks.handleCreateNewScan).toHaveBeenCalledWith(
        expect.objectContaining({
          branchName,
          repoName,
          workspace,
          targets: ['apps/web'],
          pythonJsonContext: expect.objectContaining({
            branch: branchName,
            repo: repoName,
          }),
        }),
      )
      expect(mocks.getRepoName).not.toHaveBeenCalled()
    },
  )

  it.each([
    { branchFlag: undefined, configuredBranch: 'refs/heads/release' },
    { branchFlag: 'feature', configuredBranch: undefined },
    { branchFlag: 'feature', configuredBranch: 'refs/heads/release' },
  ])(
    'uses the PR target and optional configured fallback for %j',
    async ({ branchFlag, configuredBranch }) => {
      const baseCommitHash = 'a'.repeat(40)
      mocks.detectCiPullRequestContext.mockResolvedValue({
        number: 42,
        baseBranch: 'main',
        baseCommitHash,
        provider: 'github',
      })
      if (configuredBranch) {
        mocks.readOrDefaultSocketJsonUp.mockResolvedValue({
          defaults: { scan: { create: { branch: configuredBranch } } },
        })
      }

      await handleCi(
        false,
        false,
        false,
        branchFlag ? { ref: { branch: branchFlag } } : {},
      )

      expect(mocks.selectBaselineScan).toHaveBeenCalledExactlyOnceWith({
        branch: 'main',
        commitHash: baseCommitHash,
        orgSlug: 'socket',
        repo: 'socket-cli',
        scanType: 'socket',
        ...(configuredBranch && { fallbackBranch: 'release' }),
      })
      expect(mocks.handleCreateNewScan).toHaveBeenCalledWith(
        expect.objectContaining({ branchName: branchFlag ?? 'release' }),
      )
    },
  )

  it('fails when an explicit base is missing, even on Azure', async () => {
    mocks.detectCiPullRequestContext.mockResolvedValue({
      number: 42,
      provider: 'azure',
    })
    mocks.selectBaselineScan.mockResolvedValue({
      ok: false,
      message: 'No matching PR scan baseline found',
    })

    await handleCi(false, false, false, { baseCommitSha: 'b'.repeat(40) })

    expect(mocks.setCiExitCode).toHaveBeenCalledWith('infrastructure', 3)
    expect(mocks.handleCreateNewScan).not.toHaveBeenCalled()
  })

  it('returns the baseline lookup failure without creating the PR scan', async () => {
    const failure = { ok: false, code: 404, message: 'baseline scan missing' }
    mocks.detectCiPullRequestContext.mockResolvedValue({
      number: 42,
      baseBranch: 'main',
      baseCommitHash: 'abc123',
      provider: 'github',
    })
    mocks.selectBaselineScan.mockResolvedValue(failure)

    await handleCi(false)

    expect(mocks.setCiExitCode).toHaveBeenCalledWith('api', 404)
    expect(mocks.loggerLog).toHaveBeenCalledWith(JSON.stringify(failure))
    expect(mocks.handleCreateNewScan).not.toHaveBeenCalled()
  })

  it('reports the workspace repository in Python JSON when its baseline is missing', async () => {
    mocks.detectCiPullRequestContext.mockResolvedValue({
      number: 42,
      provider: 'github',
    })
    mocks.selectBaselineScan.mockResolvedValue({
      ok: false,
      message: 'No matching PR scan baseline found',
    })

    await handleCi(false, true, false, {
      workspaceScan: { name: 'api', targets: ['apps/api'] },
    })

    expect(JSON.parse(mocks.loggerLog.mock.calls[0]![0])).toMatchObject({
      repo: 'socket-cli-api',
      error: { message: 'No matching PR scan baseline found' },
    })
  })

  it('selects a PR baseline and publishes comments only after a GitHub diff scan', async () => {
    mocks.detectCiPullRequestContext.mockResolvedValue({
      number: 42,
      baseBranch: 'main',
      baseCommitHash: 'abc123',
      provider: 'github',
    })
    mocks.constants.ENV.SOCKET_CLI_GITHUB_TOKEN = 'test-token'
    vi.stubEnv('SOCKET_CLI_DISABLE_OVERVIEW_COMMENT', 'true')
    await handleCi(false)
    const scanOptions = mocks.handleCreateNewScan.mock.calls[0]?.[0]

    expect(mocks.selectBaselineScan).toHaveBeenCalledWith({
      branch: 'main',
      commitHash: 'abc123',
      orgSlug: 'socket',
      repo: 'socket-cli',
      scanType: 'socket',
    })
    expect(scanOptions).toMatchObject({
      baselineScanId: 'base',
      branchName: 'feature/test',
      defaultBranch: false,
      pendingHead: false,
      prIgnoreCommands: [],
      pullRequest: 42,
    })
    vi.stubEnv('SOCKET_CLI_DISABLE_OVERVIEW_COMMENT', 'false')
    await scanOptions.onDiffReport('diff-123', cleanOutcome, emptyIgnoreEffects)
    expect(mocks.publishPullRequestComments).toHaveBeenCalledWith(
      expect.objectContaining({
        diffScanId: 'diff-123',
        disableOverview: true,
        orgSlug: 'socket',
        owner: 'SocketDev',
        pullRequest: 42,
        repo: 'socket-cli',
      }),
    )
  })

  it('compares and scans the named workspace while posting to the real repository', async () => {
    mocks.detectCiPullRequestContext.mockResolvedValue({
      number: 42,
      baseBranch: 'main',
      baseCommitHash: 'abc123',
      provider: 'github',
    })
    mocks.constants.ENV.SOCKET_CLI_GITHUB_TOKEN = 'test-token'
    const targets = ['apps/api', 'packages/core']
    const manifestDiscovery = { excludedEcosystems: ['pypi'] }
    await handleCi(false, false, false, {
      manifestDiscovery,
      workspaceScan: { name: 'api', targets },
    })
    expect(mocks.selectBaselineScan).toHaveBeenCalledWith(
      expect.objectContaining({ repo: 'socket-cli-api', branch: 'main' }),
    )
    const scan = mocks.handleCreateNewScan.mock.calls[0]![0]
    expect(scan).toMatchObject({
      repoName: 'socket-cli-api',
      manifestDiscovery,
      targets,
      workspaceScan: true,
      cwd: process.cwd(),
      baselineScanId: 'base',
    })
    await scan.onDiffReport('diff-123', cleanOutcome, emptyIgnoreEffects)
    expect(mocks.publishPullRequestComments).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: 'SocketDev',
        repo: 'socket-cli',
        workspaceName: 'api',
      }),
    )
  })

  it('continues the scan when publishing the GitHub comments fails', async () => {
    const stderr = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation((() => true) as typeof process.stderr.write)
    mocks.detectCiPullRequestContext.mockResolvedValue({
      number: 7,
      provider: 'github',
    })
    mocks.constants.ENV.SOCKET_CLI_GITHUB_TOKEN = 'test-token'
    mocks.publishPullRequestComments.mockRejectedValue(new Error('API denied'))

    try {
      await handleCi(false)
      const scanOptions = mocks.handleCreateNewScan.mock.calls[0]?.[0]
      await scanOptions.onDiffReport(
        'diff-456',
        cleanOutcome,
        emptyIgnoreEffects,
      )

      expect(stderr).toHaveBeenCalledWith(
        expect.stringContaining('Socket could not publish the scan comments'),
      )
    } finally {
      stderr.mockRestore()
    }
  })

  it('uses Bitbucket ignores and posts only a complete PR diff', async () => {
    const commit = 'b'.repeat(40)
    // GitHub Actions sets GITHUB_SHA, which takes precedence over Bitbucket.
    vi.stubEnv('GITHUB_SHA', undefined)
    vi.stubEnv('CI_COMMIT_SHA', undefined)
    vi.stubEnv('BUILDKITE_COMMIT', undefined)
    vi.stubEnv('BITBUCKET_COMMIT', commit)
    vi.stubEnv('SOCKET_CLI_ENABLE_BITBUCKET_PR_COMMENTS', 'true')
    mocks.detectCiPullRequestContext.mockResolvedValue({
      baseBranch: 'main',
      baseCommitHash: 'a'.repeat(40),
      number: 42,
      provider: 'bitbucket',
    })
    const publish = vi.fn()
    const ignoreCommands = [{ author: 'user', commentId: 1, ignoreAll: true }]
    mocks.prepareBitbucketComments.mockResolvedValueOnce({
      publish,
      ignoreCommands,
    })
    await handleCi(false)
    expect(mocks.prepareBitbucketComments).toHaveBeenCalledWith(
      expect.objectContaining({
        environment: expect.objectContaining({
          SOCKET_CLI_ENABLE_BITBUCKET_PR_COMMENTS: 'true',
        }),
        commit,
        pullRequest: 42,
        authorization: 'enforce',
      }),
    )
    const scan = mocks.handleCreateNewScan.mock.calls[0]![0]
    expect(scan.prIgnoreCommands).toEqual(ignoreCommands)
    const getReport = vi.fn()
    await scan.onDiffReport(
      'diff',
      { ...cleanOutcome, incomplete: true },
      emptyIgnoreEffects,
      getReport,
    )
    expect(publish).not.toHaveBeenCalled()
    await scan.onDiffReport('diff', cleanOutcome, emptyIgnoreEffects, getReport)
    expect(publish).toHaveBeenCalledWith(getReport)
    expect(mocks.publishPullRequestComments).not.toHaveBeenCalled()
  })

  describe('Buildkite PR comments', () => {
    const commit = 'a'.repeat(40)
    let stderr: ReturnType<typeof vi.spyOn<typeof process.stderr, 'write'>>

    beforeEach(() => {
      vi.stubEnv('BUILDKITE', 'true')
      vi.stubEnv('BUILDKITE_BRANCH', 'feature/test')
      vi.stubEnv('BUILDKITE_COMMIT', commit)
      vi.stubEnv('SOCKET_CLI_ENABLE_BUILDKITE_GITHUB_COMMENTS', 'true')
      mocks.detectCiPullRequestContext.mockResolvedValue({
        baseBranch: 'main',
        baseCommitHash: 'b'.repeat(40),
        number: 42,
        provider: 'buildkite',
      })
      mocks.constants.ENV.SOCKET_CLI_GITHUB_TOKEN = 'test-token'
      mocks.buildkiteCommentTarget.mockReset().mockResolvedValue({
        fullName: 'example/project',
        owner: 'example',
        repo: 'project',
      })
      mocks.getGithubPullRequest.mockReset()
      stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    })

    afterEach(() => {
      stderr.mockRestore()
      mocks.constants.ENV.GITHUB_API_URL = 'https://api.github.com'
    })

    it('stays quiet when comments are off', async () => {
      vi.stubEnv('SOCKET_CLI_ENABLE_BUILDKITE_GITHUB_COMMENTS', 'false')
      await reportDiff()
      expect(stderr).not.toHaveBeenCalled()
      expect(mocks.buildkiteCommentTarget).not.toHaveBeenCalled()
    })

    it.each([
      ['SOCKET_CLI_GITHUB_TOKEN', '', 'set SOCKET_CLI_GITHUB_TOKEN'],
      ['GITHUB_API_URL', 'https://git.example/api', 'GitHub API URL must be'],
    ] as const)(
      'reports an unusable %s before checking the target',
      async (key, value, reason) => {
        mocks.constants.ENV[key] = value
        await reportDiff()
        expect(stderr).toHaveBeenCalledWith(expect.stringContaining(reason))
        expect(mocks.buildkiteCommentTarget).not.toHaveBeenCalled()
      },
    )

    it('reports a checkout mismatch without contacting GitHub', async () => {
      mocks.buildkiteCommentTarget.mockResolvedValue(undefined)
      await reportDiff()
      expect(stderr).toHaveBeenCalledWith(
        expect.stringContaining('PR and checkout must match'),
      )
      expect(mocks.getGithubPullRequest).not.toHaveBeenCalled()
    })

    it('posts the report when the PR head matches the Buildkite checkout', async () => {
      const repo = { full_name: 'example/project' }
      mocks.getGithubPullRequest.mockResolvedValue({
        data: {
          state: 'open',
          number: 42,
          base: { repo },
          head: { repo, sha: commit },
        },
      })

      await reportDiff()

      expect(mocks.publishPullRequestComments).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          buildkite: true,
          diffScanId: 'diff-17',
          disableIgnore: true,
          owner: 'example',
          pullRequest: 42,
          repo: 'project',
        }),
      )
      expect(stderr).not.toHaveBeenCalled()
    })

    it('reports a stale PR head without posting a comment', async () => {
      const repo = { full_name: 'example/project' }
      mocks.getGithubPullRequest.mockResolvedValue({
        data: {
          state: 'open',
          number: 42,
          base: { repo },
          head: { repo, sha: 'c'.repeat(40) },
        },
      })
      await reportDiff()
      expect(stderr).toHaveBeenCalledWith(
        expect.stringContaining(
          'PR must be open and its repo and head must match',
        ),
      )
      expect(mocks.publishPullRequestComments).not.toHaveBeenCalled()
    })

    it('reports GitHub HTTP status without logging request details', async () => {
      mocks.getGithubPullRequest.mockRejectedValue(
        Object.assign(new Error('private request details'), { status: 403 }),
      )
      await reportDiff()
      expect(stderr).toHaveBeenCalledWith(
        expect.stringContaining(
          'could not post the Buildkite PR comment (HTTP 403)',
        ),
      )
      expect(stderr).not.toHaveBeenCalledWith(
        expect.stringContaining('private request details'),
      )
    })
  })

  describe('GitLab merge request notes', () => {
    beforeEach(() => {
      mocks.detectCiPullRequestContext.mockResolvedValue({
        provider: 'gitlab',
        number: 17,
      })
      vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_MR_NOTES', 'true')
      vi.stubEnv('CI_MERGE_REQUEST_PROJECT_ID', '123')
      vi.stubEnv(
        'CI_MERGE_REQUEST_PROJECT_URL',
        'https://gitlab.example/target/repo',
      )
      vi.stubEnv('CI_SERVER_URL', 'https://gitlab.example')
    })

    it('publishes the diff to the target project for a fork merge request', async () => {
      vi.stubEnv('CI_PROJECT_ID', '456')
      await reportDiff()
      expect(mocks.publishGitLabMergeRequestNotes).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: '123',
          projectUrl: 'https://gitlab.example/target/repo',
          serverUrl: 'https://gitlab.example',
          mergeRequestIid: 17,
          orgSlug: 'socket',
          diffScanId: 'diff-17',
        }),
      )
    })

    it.each(['missing metadata', 'publication error'])(
      'reports %s without failing the scan',
      async scenario => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {})
        try {
          if (scenario === 'missing metadata') {
            vi.stubEnv('CI_MERGE_REQUEST_PROJECT_ID', undefined)
          } else {
            mocks.publishGitLabMergeRequestNotes.mockRejectedValueOnce(
              new Error('not authorized'),
            )
          }
          await reportDiff()
          expect(error.mock.calls.flat().join(' ')).toContain(
            scenario === 'missing metadata'
              ? 'missing target project metadata'
              : 'not authorized',
          )
        } finally {
          error.mockRestore()
        }
      },
    )
  })
})

it('rejects manual PR details when CI already found a PR', async () => {
  mocks.detectCiPullRequestContext.mockResolvedValue({
    number: 12,
    provider: 'github',
  })
  await expect(
    handleCi(false, false, false, {
      manualPr: {
        number: 13,
        provider: undefined,
        baseBranch: undefined,
        baseCommitHash: undefined,
      },
    }),
  ).rejects.toThrow('already has PR details')
  expect(mocks.handleCreateNewScan).not.toHaveBeenCalled()
})
