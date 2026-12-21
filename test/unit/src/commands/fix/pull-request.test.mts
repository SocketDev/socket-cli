import { RequestError } from '@octokit/request-error'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  mockCacheFetch,
  mockDebugDir,
  mockDebugFn,
  mockDeleteRemoteBranch,
  mockGetOctokit,
  mockGetOctokitGraphql,
  mockGraphql,
  mockOctokit,
  mockWriteCache,
} = vi.hoisted(() => {
  const graphql = vi.fn()
  const octokit = {
    pulls: { create: vi.fn() },
    repos: { merge: vi.fn() },
  }
  return {
    mockCacheFetch: vi.fn(async (_key: string, fetch: () => unknown) =>
      fetch(),
    ),
    mockDebugDir: vi.fn(),
    mockDebugFn: vi.fn(),
    mockDeleteRemoteBranch: vi.fn(),
    mockGetOctokit: vi.fn(() => octokit),
    mockGetOctokitGraphql: vi.fn(() => graphql),
    mockWriteCache: vi.fn(),
    mockOctokit: octokit,
    mockGraphql: graphql,
  }
})

vi.mock('../../../../../src/commands/fix/git.mts', () => ({
  getSocketFixBranchName: (id: string) => `socket/fix/${id}`,
  getSocketFixBranchPattern: (ghsaId?: string) =>
    new RegExp(`^socket/fix/(${ghsaId ?? '.+'})$`),
  getSocketFixPullRequestBody: (ids: string[]) => `fixes ${ids.join(', ')}`,
  getSocketFixPullRequestTitle: (ids: string[]) => `Fixes: ${ids.join(', ')}`,
}))
vi.mock('../../../../../src/utils/debug.mts', () => ({
  debugDir: mockDebugDir,
  debugFn: mockDebugFn,
}))
vi.mock('../../../../../src/utils/errors.mts', () => ({
  formatErrorWithDetail: (label: string, error: Error) =>
    `${label}: ${error.message}`,
}))
vi.mock('../../../../../src/utils/git.mts', () => ({
  gitDeleteRemoteBranch: mockDeleteRemoteBranch,
}))
vi.mock('../../../../../src/utils/github.mts', () => ({
  cacheFetch: mockCacheFetch,
  getOctokit: mockGetOctokit,
  getOctokitGraphql: mockGetOctokitGraphql,
  writeCache: mockWriteCache,
}))
vi.mock('../../../../../src/utils/strings.mts', () => ({
  isNonEmptyString: (value: unknown) =>
    typeof value === 'string' && value.length > 0,
}))

import {
  cleanupSocketFixPrs,
  getSocketFixPrs,
  openSocketFixPr,
} from '../../../../../src/commands/fix/pull-request.mts'

function createRequestError(
  status: number,
  errors?: Array<{
    message?: string
    resource?: string
    field?: string
    code?: string
  }>,
): RequestError {
  return new RequestError('request failed', status, {
    request: {
      method: 'POST',
      url: 'https://api.github.test/pulls',
      headers: {},
    },
    response: {
      url: 'https://api.github.test/pulls',
      status,
      headers: {},
      data: errors ? { errors } : {},
    },
  })
}

function graphqlPage(
  nodes: unknown[],
  pageInfo: { hasNextPage: boolean; endCursor: string | null } = {
    hasNextPage: false,
    endCursor: null,
  },
) {
  return { repository: { pullRequests: { nodes, pageInfo } } }
}

const matchingPr = {
  author: { login: 'socket-bot' },
  baseRefName: 'main',
  headRefName: 'socket/fix/GHSA-1234-5678',
  isCrossRepository: false,
  mergeStateStatus: 'CLEAN',
  number: 41,
  state: 'OPEN',
  title: 'Fix vulnerability',
}

beforeEach(() => {
  vi.clearAllMocks()
  mockGetOctokit.mockReturnValue(mockOctokit)
  mockGetOctokitGraphql.mockReturnValue(mockGraphql)
  mockCacheFetch.mockImplementation(async (_key, fetch) => fetch())
})

describe('Socket fix pull request creation', () => {
  it('creates a pull request with the selected base branch and generated summary', async () => {
    const response = { data: { number: 41 }, status: 201 } as never
    mockOctokit.pulls.create.mockResolvedValue(response)

    await expect(
      openSocketFixPr(
        'SocketDev',
        'socket-cli',
        'socket/fix/GHSA-1',
        ['GHSA-1'],
        {
          baseBranch: 'v1.x',
        },
      ),
    ).resolves.toEqual({ ok: true, pr: response })
    expect(mockOctokit.pulls.create).toHaveBeenCalledWith({
      owner: 'SocketDev',
      repo: 'socket-cli',
      title: 'Fixes: GHSA-1',
      head: 'socket/fix/GHSA-1',
      base: 'v1.x',
      body: 'fixes GHSA-1',
    })
  })

  it('classifies duplicate, validation, permission, and server failures', async () => {
    const duplicate = createRequestError(422, [
      { message: 'A pull request already exists for this branch' },
    ])
    const validation = createRequestError(422, [
      { resource: 'PullRequest', field: 'head', code: 'invalid' },
    ])
    const denied = createRequestError(403)
    const server = createRequestError(503)

    mockOctokit.pulls.create
      .mockRejectedValueOnce(duplicate)
      .mockRejectedValueOnce(validation)
      .mockRejectedValueOnce(denied)
      .mockRejectedValueOnce(server)

    await expect(
      openSocketFixPr('o', 'r', 'b', ['GHSA-1']),
    ).resolves.toMatchObject({
      ok: false,
      reason: 'already_exists',
      error: duplicate,
    })
    await expect(
      openSocketFixPr('o', 'r', 'b', ['GHSA-1']),
    ).resolves.toMatchObject({
      ok: false,
      reason: 'validation_error',
      details: '- PullRequest.head (invalid)',
    })
    await expect(
      openSocketFixPr('o', 'r', 'b', ['GHSA-1']),
    ).resolves.toMatchObject({
      ok: false,
      reason: 'permission_denied',
    })
    await expect(
      openSocketFixPr('o', 'r', 'b', ['GHSA-1']),
    ).resolves.toMatchObject({
      ok: false,
      reason: 'network_error',
    })
  })

  it('returns unknown errors without misclassifying them as Octokit failures', async () => {
    const error = new Error('socket unavailable')
    mockOctokit.pulls.create.mockRejectedValue(error)

    await expect(openSocketFixPr('o', 'r', 'b', ['GHSA-1'])).resolves.toEqual({
      ok: false,
      reason: 'unknown',
      error,
    })
  })
})

describe('Socket fix pull request lookup and cleanup', () => {
  it('filters pull requests by advisory branch and author and fills missing authors', async () => {
    mockGraphql.mockResolvedValue(
      graphqlPage([
        matchingPr,
        { ...matchingPr, number: 42, author: { login: 'someone-else' } },
        { ...matchingPr, number: 43, author: null },
        { ...matchingPr, number: 44, headRefName: 'feature/other' },
        { ...matchingPr, number: 45, isCrossRepository: true },
      ]),
    )

    const matches = await getSocketFixPrs('SocketDev', 'socket-cli', {
      author: 'socket-bot',
      ghsaId: 'GHSA-1234-5678',
    })

    expect(matches).toHaveLength(1)
    expect(matches[0]).toMatchObject({
      number: 41,
      author: 'socket-bot',
      headRefName: 'socket/fix/GHSA-1234-5678',
    })
    expect(mockCacheFetch).toHaveBeenCalledWith(
      expect.stringMatching(/^fix-prs-[a-f0-9]{64}$/u),
      expect.any(Function),
    )
  })

  it('paginates all states and stops after a matching advisory pull request', async () => {
    mockGraphql
      .mockResolvedValueOnce(
        graphqlPage([], { hasNextPage: true, endCursor: 'cursor-1' }),
      )
      .mockResolvedValueOnce(graphqlPage([{ ...matchingPr, author: null }]))
      .mockResolvedValueOnce(
        graphqlPage([], { hasNextPage: true, endCursor: 'unneeded-page' }),
      )

    const matches = await getSocketFixPrs('SocketDev', 'socket-cli', {
      states: ['OPEN'],
    })

    expect(matches[0]?.author).toBe('<unknown>')
    expect(mockGraphql).toHaveBeenCalledTimes(2)
    expect(mockGraphql.mock.calls[0]?.[1]).toMatchObject({
      states: ['OPEN'],
      after: null,
    })
    expect(mockGraphql.mock.calls[1]?.[1]).toMatchObject({
      states: ['OPEN'],
      after: 'cursor-1',
    })
  })

  it('returns no matches and logs when GraphQL pagination fails', async () => {
    mockGraphql.mockRejectedValue(new Error('GraphQL offline'))

    await expect(getSocketFixPrs('SocketDev', 'socket-cli')).resolves.toEqual(
      [],
    )
    expect(mockDebugFn).toHaveBeenCalledWith(
      'error',
      'GraphQL pagination failed for SocketDev/socket-cli',
    )
    expect(mockDebugDir).toHaveBeenCalledWith('error', expect.any(Error))
  })

  it('bypasses cache and propagates a failed live lookup', async () => {
    mockGraphql.mockRejectedValue(new Error('GraphQL unavailable'))
    await expect(
      getSocketFixPrs('SocketDev', 'socket-cli', {
        fresh: true,
        ghsaId: 'GHSA-1234-5678',
      }),
    ).rejects.toHaveProperty('message', 'GraphQL unavailable')
    expect(mockCacheFetch).not.toHaveBeenCalled()
    expect(mockGraphql.mock.calls[0]?.[1]).toMatchObject({
      owner: 'SocketDev',
      repo: 'socket-cli',
      head: 'socket/fix/GHSA-1234-5678',
    })
  })

  it('does not interpret missing repository data as an empty live lookup', async () => {
    mockGraphql.mockResolvedValue({ repository: null })
    await expect(
      getSocketFixPrs('SocketDev', 'socket-cli', { fresh: true }),
    ).rejects.toHaveProperty(
      'message',
      'Could not read the repository pull requests.',
    )
  })

  it.each([
    { cursor: null, requests: 1 },
    { cursor: 'same-cursor', requests: 2 },
  ])(
    'rejects an incomplete live listing after $requests requests when the cursor is $cursor',
    async ({ cursor, requests }) => {
      mockGraphql.mockResolvedValue(
        graphqlPage([matchingPr], { hasNextPage: true, endCursor: cursor }),
      )

      await expect(
        getSocketFixPrs('SocketDev', 'socket-cli', { fresh: true }),
      ).rejects.toThrow(
        'Could not finish reading the repository pull requests.',
      )
      expect(mockGraphql).toHaveBeenCalledTimes(requests)
    },
  )

  it('rejects a live listing that reaches the pagination limit', async () => {
    let page = 0
    mockGraphql.mockImplementation(async () =>
      graphqlPage([], { hasNextPage: true, endCursor: String(++page) }),
    )

    await expect(
      getSocketFixPrs('SocketDev', 'socket-cli', { fresh: true }),
    ).rejects.toThrow(
      'Reached the limit while reading the repository pull requests.',
    )
    expect(mockGraphql).toHaveBeenCalledTimes(100)
  })

  it('stops pagination at the safety limit when every GraphQL page has more results', async () => {
    mockGraphql.mockImplementation(async () =>
      graphqlPage([], { hasNextPage: true, endCursor: 'next' }),
    )

    await expect(getSocketFixPrs('SocketDev', 'socket-cli')).resolves.toEqual(
      [],
    )

    expect(mockGraphql).toHaveBeenCalledTimes(100)
    expect(mockDebugFn).toHaveBeenCalledWith(
      'warn',
      'GraphQL pagination reached safety limit (100 pages) for SocketDev/socket-cli',
    )
  })

  it('returns early when no matching pull requests exist for cleanup', async () => {
    mockGraphql.mockResolvedValue(graphqlPage([]))

    await expect(
      cleanupSocketFixPrs('SocketDev', 'socket-cli', 'GHSA-1234-5678'),
    ).resolves.toEqual([])

    expect(mockGetOctokit).not.toHaveBeenCalled()
    expect(mockWriteCache).not.toHaveBeenCalled()
  })

  it('updates stale pull requests, saves their cache, and deletes merged branches', async () => {
    const stale = { ...matchingPr, mergeStateStatus: 'BEHIND' }
    const merged = {
      ...matchingPr,
      number: 42,
      state: 'MERGED',
      mergeStateStatus: 'CLEAN',
    }
    mockGraphql.mockResolvedValue(
      graphqlPage([
        stale,
        merged,
        { ...merged, number: 43, isCrossRepository: true },
      ]),
    )
    mockDeleteRemoteBranch.mockResolvedValue(true)
    mockOctokit.repos.merge.mockResolvedValue({})

    const matches = await cleanupSocketFixPrs(
      'SocketDev',
      'socket-cli',
      'GHSA-1234-5678',
    )

    expect(matches).toHaveLength(2)
    expect(mockOctokit.repos.merge).toHaveBeenCalledWith({
      owner: 'SocketDev',
      repo: 'socket-cli',
      base: matchingPr.headRefName,
      head: matchingPr.baseRefName,
    })
    expect(mockWriteCache).toHaveBeenCalledOnce()
    expect(mockDeleteRemoteBranch).toHaveBeenCalledExactlyOnceWith(
      merged.headRefName,
    )
  })

  it('keeps cleanup nonfatal when stale merges fail or merged branches are unavailable', async () => {
    const staleMerged = {
      ...matchingPr,
      mergeStateStatus: 'BEHIND',
      state: 'MERGED',
    }
    mockGraphql.mockResolvedValue(graphqlPage([staleMerged]))
    mockOctokit.repos.merge.mockRejectedValue(new Error('merge conflict'))
    mockDeleteRemoteBranch.mockResolvedValue(false)

    await expect(
      cleanupSocketFixPrs('SocketDev', 'socket-cli', 'GHSA-1234-5678'),
    ).resolves.toHaveLength(1)

    expect(mockDebugFn).toHaveBeenCalledWith(
      'error',
      'pr: failed to update PR #41: merge conflict',
    )
    expect(mockDebugFn).toHaveBeenCalledWith(
      'warn',
      'pr: failed to delete branch socket/fix/GHSA-1234-5678 for PR #41',
    )
    expect(mockWriteCache).not.toHaveBeenCalled()

    mockDebugFn.mockClear()
    mockDeleteRemoteBranch.mockRejectedValue(new Error('branch missing'))
    await cleanupSocketFixPrs('SocketDev', 'socket-cli', 'GHSA-1234-5678')
    expect(mockDebugFn).toHaveBeenCalledWith(
      'warn',
      'pr: failed to delete branch socket/fix/GHSA-1234-5678 for PR #41: branch missing',
    )
    expect(mockDebugDir).toHaveBeenCalledWith(
      'error',
      expect.objectContaining({ message: 'branch missing' }),
    )
  })
})
