import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { prepareBitbucketComments as prepareComments } from '../../../../../src/commands/ci/bitbucket-comments.mts'
import { getScanCommentMarkers } from '../../../../../src/commands/ci/comment-markers.mts'
import { checkoutMatches } from '../../../../../src/commands/ci/detect-ci-pull-request-context.mts'
import { apiFetch } from '../../../../../src/utils/api.mts'

import type { DiffReport } from '../../../../../src/commands/scan/diff-report.mts'

vi.mock('../../../../../src/utils/api.mts', () => ({ apiFetch: vi.fn() }))
vi.mock(
  '../../../../../src/commands/ci/detect-ci-pull-request-context.mts',
  () => ({ checkoutMatches: vi.fn() }),
)

const repo = 'team/shop'
const commit = 'a'.repeat(40)
const environment = {
  BITBUCKET_REPO_FULL_NAME: repo,
  BITBUCKET_PR_ID: '12',
  BITBUCKET_COMMIT: commit,
  SOCKET_CLI_ENABLE_BITBUCKET_PR_COMMENTS: 'true',
}
const options = {
  environment,
  commit,
  pullRequest: 12,
  workspaceName: 'web',
  authorization: 'enforce',
  disableIgnore: true,
  disableOverview: false,
  disableSecurity: false,
} as const
const repository = { full_name: repo }
const pr = {
  id: 12,
  state: 'OPEN',
  source: { repository, commit: { hash: commit } },
  destination: { repository },
}
const api = 'https://api.bitbucket.org/2.0/'
const path = api + 'repositories/team/shop/pullrequests/12/comments'
const markers = getScanCommentMarkers('web')
const actor = { uuid: '{bot}' }
const report = (alerts = true) =>
  ({
    diff_url: 'https://socket.dev/report',
    new_packages: [{}],
    updated_packages: [],
    removed_packages: [],
    replaced_packages: [],
    new_alerts: alerts
      ? [{ error: true, purl: 'npm/widget@1.0.0', type: 'installScripts' }]
      : [],
  }) as DiffReport

function comment(id: number, raw: string, uuid = actor.uuid) {
  return { id, content: { raw }, user: { uuid } }
}

const fetch = vi.mocked(apiFetch)
function prepareBitbucketComments(
  config: Parameters<typeof prepareComments>[0],
) {
  return prepareComments({
    ...config,
    environment: { ...process.env, ...config.environment },
  })
}

function returns(...bodies: unknown[]) {
  for (const body of bodies) {
    fetch.mockResolvedValueOnce(Response.json(body))
  }
}
function writes() {
  return fetch.mock.calls.flatMap(([url, init]) =>
    init?.body
      ? [
          {
            url,
            method: init.method,
            data: JSON.parse(init.body),
          },
        ]
      : [],
  )
}

beforeEach(() => {
  vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  vi.stubEnv('SOCKET_CLI_BITBUCKET_TOKEN', 'test-token')
  vi.stubEnv('BITBUCKET_TOKEN', undefined)
  vi.stubEnv('BITBUCKET_USERNAME', undefined)
  vi.stubEnv('BITBUCKET_API_TOKEN', undefined)
  vi.stubEnv('BITBUCKET_APP_PASSWORD', undefined)
  vi.mocked(checkoutMatches).mockResolvedValue(true)
  fetch.mockReset()
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('Bitbucket Cloud PR comments', () => {
  it.each([
    [12, 12, 12],
    [12, 40, 12],
    [12, 40, 40],
    [40, 12, 40],
    [40, 40, 12],
  ])(
    'checks pipeline, scan and PR hashes of lengths %i, %i and %i',
    async (pipelineLength, scanLength, headLength) => {
      const hash = commit.slice(0, headLength)
      const head = { ...pr, source: { repository, commit: { hash } } }
      const expansion = headLength === 40 ? [] : [{ hash: commit }]
      returns(
        head,
        ...expansion,
        actor,
        { values: [] },
        head,
        ...expansion,
        {},
        {},
      )
      const run = await prepareBitbucketComments({
        ...options,
        environment: {
          ...environment,
          BITBUCKET_COMMIT: commit.slice(0, pipelineLength),
        },
        commit: commit.slice(0, scanLength),
      })
      await run!.publish(report)
      expect(writes()).toHaveLength(2)
      if (headLength === 12) {
        expect(fetch.mock.calls[1]?.[0]).toBe(
          api + 'repositories/team/shop/commit/' + hash + '?fields=hash',
        )
      }
    },
  )

  it('rejects a short PR hash that resolves to a different full commit', async () => {
    const hash = commit.slice(0, 12)
    returns(
      { ...pr, source: { repository, commit: { hash } } },
      { hash: hash + 'b'.repeat(28) },
    )
    expect(await prepareBitbucketComments(options)).toBeUndefined()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('pins the full PR head even when the job only provides a short hash', async () => {
    const hash = commit.slice(0, 12)
    const head = { ...pr, source: { repository, commit: { hash } } }
    returns(head, { hash: commit }, actor, { values: [] }, head, {
      hash: hash + 'b'.repeat(28),
    })
    const run = await prepareBitbucketComments({
      ...options,
      commit: hash,
      environment: { ...environment, BITBUCKET_COMMIT: hash },
    })
    await run!.publish(report)
    expect(writes()).toEqual([])
  })

  it('reads approved commands with both comments off and makes no write requests', async () => {
    returns(
      pr,
      { values: [comment(1, '@SocketSecurity ignore-all', 'writer')] },
      { values: [{ user: { uuid: 'writer' }, permission: 'admin' }] },
    )
    const run = await prepareBitbucketComments({
      ...options,
      disableOverview: true,
      disableSecurity: true,
      disableIgnore: false,
    })
    expect(run?.ignoreCommands).toEqual([
      { commentId: 1, author: 'writer', ignoreAll: true },
    ])
    const getReport = vi.fn()
    await run!.publish(getReport)
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(getReport).not.toHaveBeenCalled()
  })

  it('creates two JSON comments with the workspace markers and scoped auth', async () => {
    vi.stubEnv('BITBUCKET_API_URL', 'https://example.org/')
    returns(pr, actor, { values: [] }, pr, {}, {})
    const run = await prepareBitbucketComments(options)
    await run!.publish(report)
    expect(checkoutMatches).toHaveBeenCalledWith('bitbucket.org', repo)
    for (const [url, init] of fetch.mock.calls) {
      expect(url.startsWith(api)).toBe(true)
      expect(init?.rejectRedirects).toBe(true)
      expect(init?.headers?.['authorization']).toBe('Bearer test-token')
      if (init?.body) {
        expect(init.headers?.['content-type']).toBe('application/json')
      }
    }
    expect(writes()).toEqual([
      {
        url: path,
        method: 'POST',
        data: { content: { raw: expect.stringContaining(markers.overview) } },
      },
      {
        url: path,
        method: 'POST',
        data: { content: { raw: expect.stringContaining(markers.security) } },
      },
    ])
    expect(writes()[1]?.data.content.raw).toContain(
      'Block `npm/widget@1.0.0 - installScripts`',
    )
  })

  it('updates only the bot’s own top-level comment and clears stale alerts', async () => {
    const body = markers.security + '\nold'
    returns(
      pr,
      actor,
      {
        values: [
          comment(1, body, 'other'),
          comment(2, getScanCommentMarkers().security + '\nother'),
          { ...comment(3, body), deleted: true },
          { ...comment(4, body), parent: { id: 3 } },
          { ...comment(5, body), inline: { path: 'src' } },
        ],
        next: path + '?page=2',
      },
      { values: [comment(6, body)] },
      pr,
      {},
    )
    const run = await prepareBitbucketComments({
      ...options,
      disableOverview: true,
    })
    await run!.publish(() => report(false))
    expect(writes()).toEqual([
      {
        url: path + '/6',
        method: 'PUT',
        data: {
          content: {
            raw:
              markers.security +
              '\nNo security findings to show for this scan.',
          },
        },
      },
    ])
  })

  it('does not post empty or unchanged comments', async () => {
    returns(pr, actor, { values: [] }, pr, {})
    const run = await prepareBitbucketComments(options)
    await run!.publish(() => report(false))
    expect(writes()).toHaveLength(1)
    returns(actor, { values: [comment(1, writes()[0]!.data.content.raw)] }, pr)
    await run!.publish(() => report(false))
    expect(writes()).toHaveLength(1)
  })

  it('accepts Basic auth and verifies ignore commands by UUID', async () => {
    vi.stubEnv('SOCKET_CLI_BITBUCKET_TOKEN', undefined)
    vi.stubEnv('BITBUCKET_USERNAME', 'test@example.org')
    vi.stubEnv('BITBUCKET_API_TOKEN', 'test')
    returns(
      pr,
      {
        values: [
          comment(1, '@SocketSecurity ignore npm/widget@1.0.0', 'writer'),
          comment(2, '@SocketSecurity ignore-all', 'reader'),
          {
            ...comment(3, '@SocketSecurity ignore-all', 'writer'),
            deleted: true,
          },
        ],
      },
      {
        values: [
          { user: { uuid: 'reader' }, permission: 'read' },
          { user: { uuid: 'writer' }, permission: 'write' },
        ],
      },
    )
    const run = await prepareBitbucketComments({
      ...options,
      disableIgnore: false,
    })
    expect(run?.ignoreCommands).toEqual([
      {
        commentId: 1,
        author: 'writer',
        ignoreAll: false,
        packageName: 'npm/widget',
        version: '1.0.0',
      },
    ])
    expect(fetch.mock.calls[0]?.[1]?.headers?.['authorization']).toBe(
      'Basic ' + Buffer.from('test@example.org:test').toString('base64'),
    )
    expect(fetch.mock.calls[2]?.[0]).toBe(
      api +
        'workspaces/team/permissions/repositories/shop?pagelen=100&q=' +
        encodeURIComponent('permission="write" OR permission="admin"'),
    )
  })

  it('ignores no findings when access cannot be checked', async () => {
    returns(pr, { values: [comment(1, '@SocketSecurity ignore-all')] })
    fetch.mockResolvedValueOnce(new Response('denied', { status: 403 }))
    const run = await prepareBitbucketComments({
      ...options,
      disableIgnore: false,
      authorization: 'strict',
    })
    expect(run?.ignoreCommands).toEqual([])
    expect(process.stderr.write).toHaveBeenCalled()
  })

  it.each([
    { SOCKET_CLI_ENABLE_BITBUCKET_PR_COMMENTS: '' },
    { BITBUCKET_PR_ID: '13' },
    { BITBUCKET_REPO_FULL_NAME: 'team/..' },
    { BITBUCKET_COMMIT: 'b'.repeat(40) },
    { BITBUCKET_COMMIT: 'a'.repeat(11) },
    { BITBUCKET_COMMIT: 'a'.repeat(41) },
    { BITBUCKET_COMMIT: 'a'.repeat(12) + '/..' },
  ])('skips jobs with missing or mismatched PR data %o', async env => {
    expect(
      await prepareBitbucketComments({
        ...options,
        environment: { ...environment, ...env },
      }),
    ).toBeUndefined()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('keeps credentials local when the checkout is wrong or comments are off', async () => {
    await prepareBitbucketComments({
      ...options,
      disableOverview: true,
      disableSecurity: true,
    })
    vi.mocked(checkoutMatches).mockResolvedValueOnce(false)
    await prepareBitbucketComments(options)
    vi.stubEnv('SOCKET_CLI_BITBUCKET_TOKEN', undefined)
    await prepareBitbucketComments(options)
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([
    { state: 'DECLINED' },
    { source: { ...pr.source, repository: { full_name: 'fork/shop' } } },
    { source: { repository, commit: { hash: 'bbbb' } } },
  ])('rejects forks, old commits and closed PRs %o', async change => {
    returns({ ...pr, ...change })
    expect(await prepareBitbucketComments(options)).toBeUndefined()
  })

  it('checks again before posting in case the PR has closed', async () => {
    returns(pr, actor, { values: [] }, { ...pr, state: 'MERGED' })
    const run = await prepareBitbucketComments(options)
    await run!.publish(report)
    expect(writes()).toEqual([])
  })

  it('keeps a failed comment write out of the verdict and logs no secrets', async () => {
    returns(pr, actor, { values: [] }, pr)
    fetch.mockRejectedValueOnce(new Error('test-token'))
    const run = await prepareBitbucketComments({
      ...options,
      disableSecurity: true,
    })
    await expect(run!.publish(report)).resolves.toBeUndefined()
    expect(writes()).toHaveLength(1)
    expect(process.stderr.write).toHaveBeenCalledWith(
      expect.stringContaining('could not post'),
      expect.any(Function),
    )
    expect(process.stderr.write).not.toHaveBeenCalledWith(
      expect.stringContaining('test-token'),
    )
  })

  it('shows the count if the list is cut short and drops unsafe links', async () => {
    returns(pr, actor, { values: [] }, pr, {})
    const run = await prepareBitbucketComments({
      ...options,
      disableOverview: true,
    })
    const row = report().new_alerts[0]!
    await run!.publish(() => ({
      ...report(),
      new_alerts: [...Array(20).fill({ ...row, error: false }), row],
      diff_url: 'https://example.org/spoof',
    }))
    const text = writes()[0]!.data.content.raw
    expect(text).toContain('1 block, 20 warn')
    expect(text).toContain('Block `npm/widget@1.0.0 - installScripts`')
    expect(text).toContain('And 1 more.')
    expect(text).not.toContain('example.org')
  })

  it('rejects repeated pagination cursors before writing comments', async () => {
    returns(
      pr,
      actor,
      { values: [], next: path + '?page=2' },
      { values: [], next: path + '?pagelen=100' },
    )
    const run = await prepareBitbucketComments(options)
    await run!.publish(report)
    expect(fetch).toHaveBeenCalledTimes(4)
    expect(writes()).toEqual([])
  })

  it('does not treat malformed comment pages as empty', async () => {
    returns(pr, actor, { values: '' }, pr, {}, {})
    const run = await prepareBitbucketComments(options)
    await run!.publish(report)
    expect(writes()).toEqual([])
  })

  it('ignores malformed authors and comments and accepts only explicit permission opt-out', async () => {
    returns(pr, {
      values: [
        comment(1, '@SocketSecurity ignore-all', ' '),
        comment(2, '@SocketSecurity ignore-all', 'reader'),
        comment(0, '@SocketSecurity ignore-all', 'reader'),
        comment(3, '@SocketSecurity ignore-all', ''),
      ],
    })
    const run = await prepareBitbucketComments({
      ...options,
      disableIgnore: false,
      authorization: 'off',
    })
    expect(run?.ignoreCommands).toEqual([
      { author: 'reader', commentId: 2, ignoreAll: true },
    ])
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('stops on unsafe pagination', async () => {
    returns(pr, actor, { values: [], next: 'https://example.org/?page=2' })
    const run = await prepareBitbucketComments(options)
    await run!.publish(report)
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(writes()).toEqual([])
    expect(process.stderr.write).toHaveBeenCalled()
  })
})
