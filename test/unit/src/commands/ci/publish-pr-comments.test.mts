import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  PR_OVERVIEW_COMMENT_MARKER,
  PR_SECURITY_COMMENT_MARKER,
  publishPullRequestComments,
} from '../../../../../src/commands/ci/publish-pr-comments.mts'
import { queryApiSafeJson } from '../../../../../src/utils/api.mts'
import { upsertPullRequestComment } from '../../../../../src/utils/github.mts'

vi.mock('../../../../../src/utils/api.mts', () => ({
  queryApiSafeJson: vi.fn(),
}))

vi.mock('../../../../../src/utils/github.mts', () => ({
  upsertPullRequestComment: vi.fn(),
}))

const config = {
  disableOverview: false,
  disableSecurity: false,
  diffScanId: 'diff-id',
  orgSlug: 'example',
  owner: 'SocketDev',
  pullRequest: 42,
  repo: 'socket-cli',
  serverUrl: 'https://github.com',
}

describe('publishPullRequestComments', () => {
  const rendered = {
    overview: 'Dependency summary',
    alerts: 'Security findings',
  }

  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(queryApiSafeJson).mockResolvedValue({
      ok: true,
      data: { diff_scan: { comments: rendered } },
    })
  })

  it('keeps the prior Buildkite comment when only hidden findings exist', async () => {
    vi.mocked(queryApiSafeJson).mockResolvedValue({
      ok: true,
      data: { diff_scan: { comments: { overview: '', alerts: 'Finding' } } },
    })
    await publishPullRequestComments({
      ...config,
      buildkite: true,
      disableSecurity: true,
    })
    expect(upsertPullRequestComment).not.toHaveBeenCalled()
  })

  it('only updates an existing Buildkite comment when there are no findings', async () => {
    vi.mocked(queryApiSafeJson).mockResolvedValue({
      ok: true,
      data: { diff_scan: { comments: { overview: '', alerts: '' } } },
    })

    await publishPullRequestComments({ ...config, buildkite: true })

    const marker = '<!-- socket-buildkite-comment -->'
    expect(upsertPullRequestComment).toHaveBeenCalledExactlyOnceWith({
      body: `${marker}\nNo findings to show for this scan.`,
      marker,
      owner: 'SocketDev',
      pullRequest: 42,
      repo: 'socket-cli',
      updateOnly: true,
    })
  })

  it('uses the same Buildkite marker for a rerun', async () => {
    const job = { ...config, buildkite: true, disableIgnore: true }
    await publishPullRequestComments({ ...job, diffScanId: 'first' })
    await publishPullRequestComments({ ...job, diffScanId: 'second' })
    const calls = vi.mocked(upsertPullRequestComment).mock.calls
    expect(calls).toHaveLength(2)
    expect(calls[0]![0].marker).toBe(calls[1]![0].marker)
    expect(calls[0]![0].body).toContain('Dependency summary')
    expect(calls[0]![0].body).toContain('Security findings')
  })

  it('publishes separate marked overview and security comments', async () => {
    await publishPullRequestComments(config)
    const [route] = vi.mocked(queryApiSafeJson).mock.calls[0]!
    const url = new URL(route, 'https://api.socket.dev/v0/')
    expect(url.pathname).toBe('/v0/orgs/example/diff-scans/diff-id/comments')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      platform: 'github',
      pull_request_url: 'https://github.com/SocketDev/socket-cli/pull/42',
      bot_commands: 'true',
    })
    expect(upsertPullRequestComment).toHaveBeenNthCalledWith(1, {
      body: `${PR_OVERVIEW_COMMENT_MARKER}\nDependency summary`,
      marker: PR_OVERVIEW_COMMENT_MARKER,
      owner: 'SocketDev',
      pullRequest: 42,
      repo: 'socket-cli',
    })
    expect(upsertPullRequestComment).toHaveBeenNthCalledWith(2, {
      body: `${PR_SECURITY_COMMENT_MARKER}\nSecurity findings`,
      marker: PR_SECURITY_COMMENT_MARKER,
      owner: 'SocketDev',
      pullRequest: 42,
      repo: 'socket-cli',
    })
  })

  it.each([
    [{ ok: false, message: 'render failed' }, 'render failed'],
    [
      { ok: true, data: {} },
      'Socket did not return rendered pull request comments',
    ],
  ] as const)(
    'keeps the existing comments when rendering fails',
    async (response, message) => {
      vi.mocked(queryApiSafeJson).mockResolvedValue(response)
      await expect(publishPullRequestComments(config)).rejects.toThrow(message)
      expect(upsertPullRequestComment).not.toHaveBeenCalled()
    },
  )

  it('keeps stable, separate comments for each workspace and unscoped scans', async () => {
    const markers = async (workspaceName?: string) => {
      vi.mocked(upsertPullRequestComment).mockClear()
      await publishPullRequestComments({ ...config, workspaceName })
      return vi
        .mocked(upsertPullRequestComment)
        .mock.calls.map(([{ body, marker }]) => {
          expect(body.startsWith(marker)).toBe(true)
          return marker
        })
    }
    const root = await markers()
    expect(root).toEqual([
      '<!-- socket-overview-comment-actions -->',
      '<!-- socket-security-comment-actions -->',
    ])
    const api = await markers('api')
    const web = await markers('web')
    expect(new Set([...root, ...api, ...web]).size).toBe(6)
    expect(await markers('api')).toEqual(api)
  })

  it('suppresses each comment type independently', async () => {
    await publishPullRequestComments({
      ...config,
      disableOverview: true,
    })
    expect(upsertPullRequestComment).toHaveBeenCalledTimes(1)
    expect(upsertPullRequestComment).toHaveBeenCalledWith(
      expect.objectContaining({ marker: PR_SECURITY_COMMENT_MARKER }),
    )
  })

  it('clears an existing security comment when the API returns no alerts', async () => {
    vi.mocked(queryApiSafeJson).mockResolvedValue({
      ok: true,
      data: { diff_scan: { comments: { overview: '', alerts: '' } } },
    })
    await publishPullRequestComments(config)
    expect(upsertPullRequestComment).toHaveBeenCalledExactlyOnceWith({
      body: `${PR_SECURITY_COMMENT_MARKER}\nNo security findings to show for this scan.`,
      marker: PR_SECURITY_COMMENT_MARKER,
      owner: 'SocketDev',
      pullRequest: 42,
      repo: 'socket-cli',
      updateOnly: true,
    })
  })

  it('skips the API request when both comments are disabled', async () => {
    await publishPullRequestComments({
      ...config,
      disableOverview: true,
      disableSecurity: true,
    })
    expect(queryApiSafeJson).not.toHaveBeenCalled()
  })
})
