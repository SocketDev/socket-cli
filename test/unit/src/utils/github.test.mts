import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { GraphqlResponseError } from '@octokit/graphql'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockGraphqlDefaults = vi.hoisted(() => vi.fn())
const mockGraphqlRequest = vi.hoisted(() => vi.fn())
const mockOctokitConstructor = vi.hoisted(() => vi.fn())
const mockOctokit = vi.hoisted(() => ({
  issues: {
    createComment: vi.fn(),
    listComments: vi.fn(),
    updateComment: vi.fn(),
  },
  paginate: vi.fn(),
  pulls: { list: vi.fn() },
}))
const mockSpawn = vi.hoisted(() => vi.fn())
const mockDebugFn = vi.hoisted(() => vi.fn())
const mockDebugDir = vi.hoisted(() => vi.fn())
const mockIsDebug = vi.hoisted(() => vi.fn(() => false))

vi.mock('@octokit/graphql', () => ({
  GraphqlResponseError: class GraphqlResponseError extends Error {
    errors: Array<{ message: string }>
    constructor(errors: Array<{ message: string }>) {
      super('GraphQL response failed')
      this.errors = errors
    }
  },
  graphql: { defaults: mockGraphqlDefaults },
}))
vi.mock('@octokit/rest', () => ({
  Octokit: class {
    constructor(options: unknown) {
      mockOctokitConstructor(options)
      return mockOctokit
    }
  },
}))
vi.mock('../../../../src/utils/spawn.mts', () => ({ spawn: mockSpawn }))
vi.mock('../../../../src/utils/errors.mts', () => ({
  formatErrorWithDetail: vi.fn(
    (label: string, error: Error) => `${label}: ${error.message}`,
  ),
}))
vi.mock('../../../../src/utils/debug.mts', () => ({
  debugDir: mockDebugDir,
  debugFn: mockDebugFn,
  isDebug: mockIsDebug,
}))
vi.mock('../../../../src/constants.mts', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../../../../src/constants.mts')>()
  return {
    ...actual,
    default: {
      ...actual.default,
      ENV: { ...actual.default.ENV },
      githubCachePath: '',
    },
  }
})

import constants from '../../../../src/constants.mts'
import {
  cacheFetch,
  enablePrAutoMerge,
  fetchGhsaDetails,
  getOctokit,
  getOctokitGraphql,
  prExistForBranch,
  setGitRemoteGithubRepoUrl,
  upsertPullRequestComment,
  writeCache,
} from '../../../../src/utils/github.mts'

let cacheDirectory = ''

beforeEach(async () => {
  vi.clearAllMocks()
  mockIsDebug.mockReturnValue(false)
  cacheDirectory = await mkdtemp(path.join(os.tmpdir(), 'socket-github-cache-'))
  constants.githubCachePath = cacheDirectory
  constants.ENV.DISABLE_GITHUB_CACHE = false
  constants.ENV.SOCKET_CLI_GITHUB_TOKEN = 'github-token'
  constants.ENV.GITHUB_API_URL = 'https://api.github.test'
  constants.ENV.GITHUB_SERVER_URL = 'https://github.test'
  mockGraphqlDefaults.mockReturnValue(mockGraphqlRequest)
  mockOctokitConstructor.mockImplementation(() => mockOctokit)
})

afterEach(async () => {
  await rm(cacheDirectory, { recursive: true, force: true })
})

describe('GitHub API response caching', () => {
  it('fetches once and reuses a cached response until it expires', async () => {
    const fetcher = vi.fn().mockResolvedValue({ count: 3 })

    await expect(cacheFetch('repos', fetcher)).resolves.toEqual({ count: 3 })
    await expect(cacheFetch('repos', fetcher)).resolves.toEqual({ count: 3 })

    expect(fetcher).toHaveBeenCalledOnce()

    const stalePath = path.join(cacheDirectory, 'stale.json')
    await writeCache('stale', { count: 1 })
    const { utimes } = await import('node:fs/promises')
    const expired = new Date(Date.now() - 10_000)
    await utimes(stalePath, expired, expired)
    const refresh = vi.fn().mockResolvedValue({ count: 2 })

    await expect(cacheFetch('stale', refresh, 1)).resolves.toEqual({ count: 2 })
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('refreshes a cache file whose JSON value is null', async () => {
    await writeFile(path.join(cacheDirectory, 'empty.json'), 'null')
    const fetcher = vi.fn().mockResolvedValue({ count: 1 })

    await expect(cacheFetch('empty', fetcher)).resolves.toEqual({ count: 1 })
    expect(fetcher).toHaveBeenCalledOnce()
  })

  it('creates a missing cache directory before writing the first response', async () => {
    constants.githubCachePath = path.join(cacheDirectory, 'nested', 'cache')

    await writeCache('first', { complete: true })

    await expect(
      access(path.join(constants.githubCachePath, 'first.json')),
    ).resolves.toBeUndefined()
  })

  it('bypasses disk cache when cache use is disabled', async () => {
    constants.ENV.DISABLE_GITHUB_CACHE = true
    const fetcher = vi.fn().mockResolvedValue('fresh')

    await expect(cacheFetch('disabled', fetcher)).resolves.toBe('fresh')
    expect(fetcher).toHaveBeenCalledOnce()
  })
})

describe('GitHub clients and advisory lookup', () => {
  it('caches an authenticated Octokit client configured for the GitHub API URL', () => {
    const first = getOctokit()
    const second = getOctokit()

    expect(first).toBe(second)
    expect(mockOctokitConstructor).toHaveBeenCalledOnce()
    expect(mockOctokitConstructor).toHaveBeenCalledWith({
      auth: 'github-token',
      baseUrl: 'https://api.github.test',
    })
  })

  it('logs missing credentials while creating REST and GraphQL clients', async () => {
    vi.resetModules()
    const freshConstants = await import('../../../../src/constants.mts')
    freshConstants.default.ENV.SOCKET_CLI_GITHUB_TOKEN = ''
    const freshGithub = await import('../../../../src/utils/github.mts')

    freshGithub.getOctokit()
    freshGithub.getOctokitGraphql()

    expect(mockDebugFn).toHaveBeenCalledTimes(2)
    expect(mockDebugFn).toHaveBeenCalledWith(
      'notice',
      'miss: SOCKET_CLI_GITHUB_TOKEN env var',
    )
  })

  it('returns no advisory results without creating a GraphQL client for an empty ID list', async () => {
    await expect(fetchGhsaDetails([])).resolves.toEqual(new Map())
    expect(mockGraphqlDefaults).not.toHaveBeenCalled()
  })

  it('maps returned advisories to their requested GHSA IDs and logs missing records', async () => {
    constants.ENV.DISABLE_GITHUB_CACHE = true
    mockGraphqlRequest.mockResolvedValue({
      advisory0: { ghsaId: 'GHSA-aaaa-bbbb-cccc', summary: 'First advisory' },
      advisory1: null,
    })

    const result = await fetchGhsaDetails([
      'GHSA-aaaa-bbbb-cccc',
      'GHSA-dddd-eeee-ffff',
    ])

    expect(result.get('GHSA-aaaa-bbbb-cccc')).toMatchObject({
      summary: 'First advisory',
    })
    expect(result.has('GHSA-dddd-eeee-ffff')).toBe(false)
    expect(mockDebugFn).toHaveBeenCalledWith(
      'notice',
      'miss: no advisory found for GHSA-dddd-eeee-ffff',
    )
  })

  it('returns an empty advisory map and logs when GraphQL lookup fails', async () => {
    constants.ENV.DISABLE_GITHUB_CACHE = true
    mockGraphqlRequest.mockRejectedValue(new Error('GitHub unavailable'))

    await expect(fetchGhsaDetails(['GHSA-aaaa-bbbb-cccc'])).resolves.toEqual(
      new Map(),
    )
    expect(mockDebugFn).toHaveBeenCalledWith(
      'error',
      expect.stringContaining('Failed to fetch GHSA details'),
    )
    expect(mockDebugDir).toHaveBeenCalledWith('error', expect.any(Error))
  })
})

describe('GitHub pull request operations', () => {
  it('enables squash auto-merge when GitHub returns the pull request', async () => {
    mockGraphqlRequest.mockResolvedValue({
      enablePullRequestAutoMerge: { pullRequest: { number: 42 } },
    })

    await expect(
      enablePrAutoMerge({ node_id: 'PR_node_42' } as never),
    ).resolves.toEqual({ enabled: true })
    expect(mockGraphqlRequest).toHaveBeenCalledWith(
      expect.stringContaining('mergeMethod: SQUASH'),
      { pullRequestId: 'PR_node_42' },
    )
  })

  it('returns a disabled state for unstructured auto-merge failures', async () => {
    mockGraphqlRequest.mockRejectedValue(new Error('mutation failed'))

    await expect(
      enablePrAutoMerge({ node_id: 'PR_node_42' } as never),
    ).resolves.toEqual({ enabled: false })
  })

  it('returns GraphQL auto-merge errors as readable details', async () => {
    mockGraphqlRequest.mockRejectedValue(
      new GraphqlResponseError([
        { message: '  branch protection blocks auto-merge  ' },
        { message: '  checks are pending  ' },
      ]),
    )

    await expect(
      enablePrAutoMerge({ node_id: 'PR_node_42' } as never),
    ).resolves.toEqual({
      enabled: false,
      details: ['branch protection blocks auto-merge', 'checks are pending'],
    })
  })

  it('checks for a branch pull request and treats API failures as absent', async () => {
    mockOctokit.pulls.list.mockResolvedValueOnce({ data: [{ number: 42 }] })
    mockOctokit.pulls.list.mockResolvedValueOnce({ data: [] })
    mockOctokit.pulls.list.mockRejectedValueOnce(new Error('API unavailable'))

    await expect(
      prExistForBranch('socketdev', 'socket-cli', 'feature'),
    ).resolves.toBe(true)
    await expect(
      prExistForBranch('socketdev', 'socket-cli', 'empty'),
    ).resolves.toBe(false)
    await expect(
      prExistForBranch('socketdev', 'socket-cli', 'offline'),
    ).resolves.toBe(false)
    expect(mockOctokit.pulls.list).toHaveBeenCalledWith({
      owner: 'socketdev',
      repo: 'socket-cli',
      head: 'socketdev:feature',
      state: 'all',
      per_page: 1,
    })
  })

  it('updates a matching marker comment rather than creating a duplicate', async () => {
    mockOctokit.paginate.mockResolvedValue([
      { id: 10, body: 'automated note <!-- managed -->' },
      { id: 11, body: 'unrelated comment' },
    ])

    await upsertPullRequestComment({
      body: 'refreshed note <!-- managed -->',
      marker: '<!-- managed -->',
      owner: 'socketdev',
      pullRequest: 42,
      repo: 'socket-cli',
      updateOnly: true,
    })

    expect(mockOctokit.issues.updateComment).toHaveBeenCalledWith({
      body: 'refreshed note <!-- managed -->',
      comment_id: 10,
      owner: 'socketdev',
      repo: 'socket-cli',
    })
    expect(mockOctokit.issues.createComment).not.toHaveBeenCalled()
  })

  it('does not create a findings comment for an empty first scan', async () => {
    mockOctokit.paginate.mockResolvedValue([{ id: 10, body: 'unrelated' }])

    await upsertPullRequestComment({
      body: 'No findings <!-- managed -->',
      marker: '<!-- managed -->',
      owner: 'socketdev',
      pullRequest: 42,
      repo: 'socket-cli',
      updateOnly: true,
    })

    expect(mockOctokit.issues.updateComment).not.toHaveBeenCalled()
    expect(mockOctokit.issues.createComment).not.toHaveBeenCalled()
  })

  it('creates a new comment when no existing comment contains the marker', async () => {
    mockOctokit.paginate.mockResolvedValue([{ id: 10, body: 'unrelated' }])

    await upsertPullRequestComment({
      body: 'automated report <!-- managed -->',
      marker: '<!-- managed -->',
      owner: 'socketdev',
      pullRequest: 42,
      repo: 'socket-cli',
    })

    expect(mockOctokit.issues.createComment).toHaveBeenCalledWith({
      body: 'automated report <!-- managed -->',
      issue_number: 42,
      owner: 'socketdev',
      repo: 'socket-cli',
    })
  })
})

describe('GitHub origin configuration', () => {
  it('sets the authenticated HTTPS origin with the provided repository and token', async () => {
    mockSpawn.mockResolvedValue({ stdout: '' })

    await expect(
      setGitRemoteGithubRepoUrl(
        'socketdev',
        'socket-cli',
        'token-123',
        '/repo',
      ),
    ).resolves.toBe(true)
    expect(mockSpawn).toHaveBeenCalledWith(
      'git',
      [
        'remote',
        'set-url',
        'origin',
        'https://x-access-token:token-123@github.test/socketdev/socket-cli',
      ],
      { cwd: '/repo', stdio: 'ignore' },
    )
  })

  it('inherits stdio for the remote update when debug logging is enabled', async () => {
    mockIsDebug.mockReturnValue(true)
    mockSpawn.mockResolvedValue({ stdout: '' })

    await expect(
      setGitRemoteGithubRepoUrl('socketdev', 'socket-cli', 'token'),
    ).resolves.toBe(true)
    expect(mockSpawn).toHaveBeenCalledWith(
      'git',
      expect.any(Array),
      expect.objectContaining({ stdio: 'inherit' }),
    )
  })

  it('returns false for an invalid server URL and for a failed git remote update', async () => {
    constants.ENV.GITHUB_SERVER_URL = 'not a URL'
    await expect(
      setGitRemoteGithubRepoUrl('socketdev', 'socket-cli', 'token'),
    ).resolves.toBe(false)
    expect(mockDebugFn).toHaveBeenCalledWith(
      'error',
      'invalid: GITHUB_SERVER_URL env var',
    )

    constants.ENV.GITHUB_SERVER_URL = 'https://github.test'
    mockSpawn.mockRejectedValue(new Error('git failed'))
    await expect(
      setGitRemoteGithubRepoUrl('socketdev', 'socket-cli', 'token'),
    ).resolves.toBe(false)
    expect(mockDebugFn).toHaveBeenCalledWith(
      'error',
      expect.stringContaining('Git command failed'),
    )
  })
})
