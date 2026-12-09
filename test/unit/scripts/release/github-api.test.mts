import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  closeSupersededPullRequests,
  commitViaGithubApi,
  upsertPullRequest,
} from '../../../../scripts/release/github-api.mts'

import { PR_CONFIG, jsonResponse, pr } from '../../../utils/release-github.mts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('release commit', () => {
  it('includes the rendered SVG and manifest bytes in the same Git tree', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ sha: 'tree' }, 201))
      .mockResolvedValueOnce(jsonResponse({ sha: 'commit' }, 201))
      .mockResolvedValueOnce(jsonResponse({}))
    vi.stubGlobal('fetch', fetchMock)
    const files = [
      { path: 'package.json', content: '{"version":"1.19.0"}' },
      {
        path: 'test/snapshots/termless/cli.native.socket-version.svg',
        content: '<svg>2.1.1-rc.10</svg>',
      },
    ]
    await expect(
      commitViaGithubApi({
        baseTreeSha: 'base',
        branch: 'release',
        parentSha: 'parent',
        message: 'bump',
        files,
        repo: 'fixture/repo',
        token: 'placeholder',
      }),
    ).resolves.toBe('commit')
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      base_tree: 'base',
      tree: files.map(file => ({ ...file, mode: '100644', type: 'blob' })),
    })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })
})

describe('upsertPullRequest', () => {
  it('opens a PR when none is open for the branch pair', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse([]))
      .mockResolvedValueOnce(
        jsonResponse({ html_url: 'https://example.test/pr/7', number: 7 }, 201),
      )
    vi.stubGlobal('fetch', fetchMock)
    const pr = await upsertPullRequest(PR_CONFIG)
    expect(pr.number).toBe(7)
    expect(fetchMock.mock.calls[0]![0]).toBe(
      'https://api.example.test/repos/fixture/release-cli/pulls?base=v1.x&head=fixture%3Anpm-publish-v1.5.1&state=open',
    )
    const create = fetchMock.mock.calls[1]!
    expect(create[0]).toBe(
      'https://api.example.test/repos/fixture/release-cli/pulls',
    )
    expect(create[1].method).toBe('POST')
    expect(JSON.parse(create[1].body)).toEqual({
      base: 'v1.x',
      body: 'fixture body',
      head: 'npm-publish-v1.5.1',
      title: 'chore(release): 1.5.1',
    })
  })

  it('refreshes the open PR on a re-run', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse([{ html_url: 'https://example.test/pr/7', number: 7 }]),
      )
      .mockResolvedValueOnce(
        jsonResponse({ html_url: 'https://example.test/pr/7', number: 7 }),
      )
    vi.stubGlobal('fetch', fetchMock)
    const pr = await upsertPullRequest(PR_CONFIG)
    expect(pr.number).toBe(7)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const update = fetchMock.mock.calls[1]!
    expect(update[0]).toBe(
      'https://api.example.test/repos/fixture/release-cli/pulls/7',
    )
    expect(update[1].method).toBe('PATCH')
  })
})

describe('closeSupersededPullRequests', () => {
  const config = {
    apiUrl: 'https://api.example.test',
    base: 'v1.x',
    headPrefix: 'npm-publish-v',
    keepHead: 'npm-publish-v1.6.0',
    repo: 'fixture/release-cli',
    token: 'placeholder',
  }

  it('closes other release PRs and leaves everything else open', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse([
          pr(1, 'npm-publish-v1.5.1'),
          pr(2, 'npm-publish-v1.6.0'),
          pr(3, 'feature/unrelated'),
          pr(4, 'npm-publish-v1.5.2', 'someone/fork'),
        ]),
      )
      .mockImplementation(async () => jsonResponse({}))
    vi.stubGlobal('fetch', fetchMock)
    expect(await closeSupersededPullRequests(config)).toEqual([1])
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(fetchMock.mock.calls[1]![0]).toBe(
      'https://api.example.test/repos/fixture/release-cli/pulls/1',
    )
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).toEqual({
      state: 'closed',
    })
    expect(fetchMock.mock.calls[2]![0]).toBe(
      'https://api.example.test/repos/fixture/release-cli/git/refs/heads/npm-publish-v1.5.1',
    )
    expect(fetchMock.mock.calls[2]![1].method).toBe('DELETE')
  })
})
