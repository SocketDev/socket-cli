import { once } from 'node:events'
import { createServer } from 'node:http'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { detectCiPullRequestContext } from '../../../../../src/commands/ci/detect-ci-pull-request-context.mts'

const githubEnvironmentKeys = [
  'GITHUB_BASE_REF',
  'GITHUB_BASE_SHA',
  'GITHUB_EVENT_PATH',
  'GITHUB_REF',
  'GITHUB_REPOSITORY',
] as const

let originalGithubEnvironment: Map<string, string | undefined>

describe('detectCiPullRequestContext', () => {
  beforeEach(() => {
    originalGithubEnvironment = new Map(
      githubEnvironmentKeys.map(key => [key, process.env[key]]),
    )
    for (const key of githubEnvironmentKeys) {
      delete process.env[key]
    }
  })

  afterEach(() => {
    for (const [key, value] of originalGithubEnvironment) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })

  it('derives the number from a pull request merge ref', async () => {
    process.env['GITHUB_REF'] = 'refs/pull/482/merge'
    await expect(detectCiPullRequestContext()).resolves.toEqual({
      baseBranch: undefined,
      baseCommitHash: undefined,
      number: 482,
      provider: 'github',
    })
  })

  it('derives the number from a pull request head ref', async () => {
    process.env['GITHUB_REF'] = 'refs/pull/482/head'
    await expect(detectCiPullRequestContext()).resolves.toEqual({
      baseBranch: undefined,
      baseCommitHash: undefined,
      number: 482,
      provider: 'github',
    })
  })

  it('returns 0 for a branch push', async () => {
    process.env['GITHUB_REF'] = 'refs/heads/feature-branch'
    await expect(detectCiPullRequestContext()).resolves.toEqual({
      baseBranch: undefined,
      baseCommitHash: undefined,
      number: 0,
      provider: undefined,
    })
  })

  it('returns 0 for a tag push', async () => {
    process.env['GITHUB_REF'] = 'refs/tags/v1.2.3'
    await expect(detectCiPullRequestContext()).resolves.toEqual({
      baseBranch: undefined,
      baseCommitHash: undefined,
      number: 0,
      provider: undefined,
    })
  })

  it('returns 0 when GITHUB_REF is not a numbered pull ref', async () => {
    process.env['GITHUB_REF'] = 'refs/pull/not-a-number/merge'
    await expect(detectCiPullRequestContext()).resolves.toEqual({
      baseBranch: undefined,
      baseCommitHash: undefined,
      number: 0,
      provider: undefined,
    })
  })

  it('returns 0 outside GitHub Actions', async () => {
    await expect(detectCiPullRequestContext()).resolves.toEqual({
      baseBranch: undefined,
      baseCommitHash: undefined,
      number: 0,
      provider: undefined,
    })
  })
})

it('uses GH_TOKEN to publish the finished CI report and update comments on rerun', async () => {
  const comments: Array<{ id: number; body: string }> = []
  const writes: string[] = []
  let reportExitCode: number | undefined
  let baselineAvailable = true
  let symbolicBranch = 'feature-branch'
  const server = createServer(async (request, response) => {
    response.setHeader('content-type', 'application/json')
    const list = '/repos/example/project/issues/42/comments'
    if (request.url?.split('?')[0] === list && request.method === 'GET') {
      response.end(JSON.stringify(comments))
      return
    }
    const chunks: Buffer[] = []
    for await (const chunk of request) {
      chunks.push(chunk)
    }
    const { body } = JSON.parse(Buffer.concat(chunks).toString())
    if (request.method === 'POST' && request.url?.split('?')[0] === list) {
      comments.push({ id: comments.length + 1, body })
    } else if (request.method === 'PATCH') {
      const comment = comments.find(
        item =>
          request.url === `/repos/example/project/issues/comments/${item.id}`,
      )
      if (comment) {
        comment.body = body
      }
    }
    writes.push(request.method ?? '')
    response.end('{}')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected a TCP address')
    }
    vi.stubEnv('GITHUB_API_URL', `http://127.0.0.1:${address.port}`)
    vi.stubEnv('SOCKET_CLI_GITHUB_TOKEN', '')
    vi.stubEnv('SOCKET_SECURITY_GITHUB_PAT', '')
    vi.stubEnv('GITHUB_TOKEN', '')
    vi.stubEnv('GH_TOKEN', 'synthetic')
    vi.stubEnv('GITHUB_BASE_REF', 'main')
    vi.stubEnv('GITHUB_BASE_SHA', 'base-sha')
    vi.stubEnv('GITHUB_SHA', 'd'.repeat(40))
    vi.stubEnv('GITHUB_SERVER_URL', 'https://github.com')
    vi.stubEnv('GITHUB_REF', 'refs/pull/42/merge')
    vi.stubEnv('GITHUB_REPOSITORY', 'example/project')
    vi.stubEnv('SOCKET_CLI_DISABLE_OVERVIEW_COMMENT', '')
    vi.stubEnv('SOCKET_CLI_DISABLE_SECURITY_COMMENT', '')
    vi.resetModules()
    vi.doMock('../../../../../src/utils/spawn.mts', () => ({
      spawn: vi.fn(async (_command: string, args: string[]) => ({
        stdout:
          args?.[0] === 'symbolic-ref'
            ? symbolicBranch
            : 'git@github.com:example/project.git',
      })),
    }))
    vi.doMock(
      '../../../../../src/commands/ci/fetch-default-org-slug.mts',
      () => ({
        getDefaultOrgSlug: async () => ({ ok: true, data: 'example' }),
      }),
    )
    vi.doMock(
      '../../../../../src/commands/ci/select-baseline-scan.mts',
      () => ({
        selectBaselineScan: async () =>
          baselineAvailable
            ? { ok: true, data: { id: 'base' } }
            : {
                ok: false,
                message: 'No matching PR scan baseline found',
                cause: 'No scan exists for the target commit.',
              },
      }),
    )
    const fetchComments = vi.fn(async () => ({
      ok: true,
      data: {
        diff_scan: {
          comments: { overview: 'API overview', alerts: 'API alerts' },
        },
      },
    }))
    vi.doMock('../../../../../src/utils/api.mts', async importOriginal => ({
      ...(await importOriginal<
        typeof import('../../../../../src/utils/api.mts')
      >()),
      queryApiSafeJson: fetchComments,
    }))
    vi.doMock('../../../../../src/commands/scan/fetch-diff-scan.mts', () => ({
      fetchDiffScan: async () => ({
        ok: true,
        data: {
          diff_scan: {
            id: 'diff-id',
            before_full_scan: { id: 'base' },
            after_full_scan: { id: 'test-scan' },
            artifacts: {
              added: [],
              updated: [],
              removed: [],
              replaced: [],
              unchanged: [
                {
                  type: 'npm',
                  name: 'left-pad',
                  version: '1.0.0',
                  alerts: [
                    { action: 'error', type: 'test-alert', key: 'alert-1' },
                  ],
                },
              ],
            },
            html_url: null,
          },
        },
      }),
    }))
    vi.doMock(
      '../../../../../src/commands/scan/handle-scan-report.mts',
      () => ({
        handleScanReport: async () => {
          if (reportExitCode !== undefined) {
            process.exitCode = reportExitCode
          }
        },
      }),
    )
    vi.doMock(
      '../../../../../src/commands/scan/fetch-supported-scan-file-names.mts',
      () => ({
        fetchSupportedScanFileNames: async () => ({ ok: true, data: {} }),
      }),
    )
    const discover = vi.fn(async () => ['package.json'])
    vi.doMock('../../../../../src/utils/path-resolve.mts', () => ({
      getPackageFilesForScan: discover,
    }))
    const upload = vi.fn(async () => ({ ok: true, data: { id: 'test-scan' } }))
    vi.doMock(
      '../../../../../src/commands/scan/fetch-create-org-full-scan.mts',
      () => ({ fetchCreateOrgFullScan: upload }),
    )
    const { handleCi } = await import(
      '../../../../../src/commands/ci/handle-ci.mts'
    )
    process.exitCode = 0
    const manifestDiscovery = {
      includeDirs: ['coverage'],
      excludedEcosystems: ['pypi'],
    }
    await handleCi(false, false, false, { manifestDiscovery })
    expect(discover).toHaveBeenCalledWith(
      ['.'],
      expect.anything(),
      expect.objectContaining(manifestDiscovery),
    )
    expect(process.exitCode).toBe(0)
    await handleCi(false, false, true)
    expect(process.exitCode).toBe(1)
    process.exitCode = 0
    expect(comments.map(c => c.body)).toEqual([
      expect.stringContaining('API overview'),
      expect.stringContaining('API alerts'),
    ])
    await handleCi(false)
    vi.stubEnv('SOCKET_CLI_DISABLE_OVERVIEW_COMMENT', 'true')
    await handleCi(false)
    vi.stubEnv('GITHUB_REF', 'refs/heads/main')
    await handleCi(false)
    expect(upload).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ commitHash: 'd'.repeat(40), pullRequest: 0 }),
      expect.anything(),
    )
    expect(fetchComments).toHaveBeenCalledTimes(4)
    expect(writes).toEqual([
      'POST',
      'POST',
      'PATCH',
      'PATCH',
      'PATCH',
      'PATCH',
      'PATCH',
    ])
    baselineAvailable = false
    process.exitCode = 0
    vi.stubEnv('GITHUB_REF', '')
    vi.stubEnv('SYSTEM_PULLREQUEST_PULLREQUESTNUMBER', '42')
    vi.stubEnv('SYSTEM_PULLREQUEST_TARGETBRANCH', 'refs/heads/main')
    vi.stubEnv(
      'BUILD_REPOSITORY_URI',
      'https://dev.azure.com/acme/platform/_git/project',
    )
    await handleCi(false)
    expect(fetchComments).toHaveBeenCalledTimes(4)
    expect(process.exitCode).toBe(3)
    reportExitCode = 2
    symbolicBranch = ''
    await handleCi(false)
    expect(process.exitCode).toBe(2)
    process.exitCode = 0
    expect(writes).toEqual([
      'POST',
      'POST',
      'PATCH',
      'PATCH',
      'PATCH',
      'PATCH',
      'PATCH',
    ])
    expect(comments).toHaveLength(2)
  } finally {
    vi.unstubAllEnvs()
    vi.doUnmock('../../../../../src/commands/ci/fetch-default-org-slug.mts')
    vi.doUnmock('../../../../../src/commands/ci/select-baseline-scan.mts')
    vi.doUnmock('../../../../../src/utils/spawn.mts')
    vi.doUnmock('../../../../../src/utils/api.mts')
    vi.doUnmock('../../../../../src/commands/scan/fetch-diff-scan.mts')
    vi.doUnmock('../../../../../src/commands/scan/handle-scan-report.mts')
    vi.doUnmock(
      '../../../../../src/commands/scan/fetch-supported-scan-file-names.mts',
    )
    vi.doUnmock('../../../../../src/utils/path-resolve.mts')
    vi.doUnmock(
      '../../../../../src/commands/scan/fetch-create-org-full-scan.mts',
    )
    vi.resetModules()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})
