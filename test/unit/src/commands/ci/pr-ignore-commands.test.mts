import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  githubComments: [] as unknown[],
  githubPermission: vi.fn(),
  githubPaginate: vi.fn(),
  githubListReactions: vi.fn(),
  githubCreateReaction: vi.fn(),
  getOctokit: vi.fn(),
  gitLabRequest: vi.fn(),
}))

vi.mock('../../../../../src/utils/github.mts', () => ({
  getOctokit: mocks.getOctokit,
}))

vi.mock('../../../../../src/utils/gitlab.mts', () => ({
  gitLabApiRequest: mocks.gitLabRequest,
}))

import {
  applyPrIgnoreCommands,
  filterPrAlertComment,
  markPrIgnoreCommandsProcessed,
  parsePrIgnoreCommand,
  readPrIgnoreCommands,
} from '../../../../../src/commands/ci/pr-ignore-commands.mts'

import type { CiPullRequestContext } from '../../../../../src/commands/ci/detect-ci-pull-request-context.mts'
import type { DiffScanData } from '../../../../../src/commands/scan/fetch-diff-scan.mts'
import type { CResult } from '../../../../../src/types.mts'

const githubContext = {
  provider: 'github',
  number: 42,
} as CiPullRequestContext

const gitLabContext = {
  provider: 'gitlab',
  number: 17,
} as CiPullRequestContext

function githubComment(
  body = '@SocketSecurity ignore npm/lodash@1.0.0',
  overrides: Record<string, unknown> = {},
) {
  return {
    id: 7,
    body,
    user: { id: 8, login: 'reviewer' },
    author_association: 'MEMBER',
    ...overrides,
  }
}

function gitLabNote(
  body = '@SocketSecurity ignore npm/lodash@1.0.0',
  overrides: Record<string, unknown> = {},
) {
  return {
    id: 7,
    body,
    author: { id: 8, username: 'reviewer' },
    ...overrides,
  }
}

function diffData(): CResult<DiffScanData> {
  return {
    ok: true,
    data: {
      diff_scan: {
        id: 'diff-id',
        before_full_scan: { id: 'before' },
        after_full_scan: { id: 'after' },
        html_url: null,
        artifacts: {
          added: [
            {
              type: 'npm',
              name: 'lodash',
              version: '1.0.0',
              alerts: [{ action: 'error' }, { action: 'warn' }],
            },
            {
              type: 'npm',
              name: 'left-pad',
              version: '1.0.0',
              alerts: [{ action: 'error' }],
            },
          ],
          removed: [],
          replaced: [],
          updated: [],
        },
      },
    },
  } as CResult<DiffScanData>
}

beforeEach(() => {
  vi.stubEnv('GITHUB_REPOSITORY', 'example/project')
  vi.stubEnv('CI_MERGE_REQUEST_PROJECT_ID', '12')
  mocks.githubComments = [githubComment()]
  mocks.githubPermission.mockReset().mockResolvedValue({
    data: { permission: 'write' },
  })
  mocks.githubPaginate
    .mockReset()
    .mockImplementation(async () => mocks.githubComments)
  mocks.githubListReactions.mockReset().mockResolvedValue({ data: [] })
  mocks.githubCreateReaction.mockReset().mockResolvedValue({})
  mocks.getOctokit.mockReset().mockImplementation(() => ({
    paginate: mocks.githubPaginate,
    issues: { listComments: vi.fn() },
    repos: { getCollaboratorPermissionLevel: mocks.githubPermission },
    reactions: {
      listForIssueComment: mocks.githubListReactions,
      createForIssueComment: mocks.githubCreateReaction,
    },
  }))
  mocks.gitLabRequest.mockReset().mockImplementation(async ({ path }) => {
    if (String(path).includes('/notes?')) {
      return { data: [gitLabNote()] }
    }
    if (String(path).includes('/members/all?')) {
      return { data: [{ id: 8, access_level: 40 }] }
    }
    if (String(path).includes('/award_emoji')) {
      return { data: [] }
    }
    return { data: undefined }
  })
})

describe('PR ignore command grammar and filtering', () => {
  it('accepts only exact first-line ignore commands', () => {
    expect(
      parsePrIgnoreCommand(
        '@SocketSecurity ignore npm/lodash@1.0.0 npm/@types/node@*\nPlease keep this exception.',
      ),
    ).toEqual([
      { ignoreAll: false, packageName: 'npm/lodash', version: '1.0.0' },
      { ignoreAll: false, packageName: 'npm/@types/node', version: '*' },
    ])
    expect(parsePrIgnoreCommand('@SocketSecurity ignore-all')).toEqual([
      { ignoreAll: true },
    ])
    for (const body of [
      'Please @SocketSecurity ignore-all',
      '@SocketSecurity ignore-all extra',
      '@SocketSecurity ignore npm/lodash@1.0.0 extra',
      'reviewer: @SocketSecurity ignore npm/lodash@1.0.0',
    ]) {
      expect(parsePrIgnoreCommand(body)).toBeUndefined()
    }
  })

  it('filters the same exact package coordinates from reports and the gate', () => {
    const filtered = applyPrIgnoreCommands(diffData(), [
      {
        commentId: 7,
        author: 'reviewer',
        ignoreAll: false,
        packageName: 'npm/lodash',
        version: '*',
      },
    ])
    expect(filtered.ok).toBe(true)
    if (!filtered.ok) {
      return
    }
    const artifacts = filtered.data.diff_scan.artifacts
    expect(artifacts.added[0]?.alerts).toEqual([])
    expect(artifacts.added[1]?.alerts).toHaveLength(1)
    expect('unchanged' in artifacts).toBe(false)

    const comment = [
      'Security findings',
      '<!-- start-socket-alert-npm/lodash@1.0.0 -->',
      'lodash finding',
      '<!-- end-socket-alert-npm/lodash@1.0.0 -->',
      '<!-- start-socket-alert-npm/left-pad@1.0.0 -->',
      'left-pad finding',
      '<!-- end-socket-alert-npm/left-pad@1.0.0 -->',
    ].join('\n')
    expect(
      filterPrAlertComment(comment, [
        {
          commentId: 7,
          author: 'reviewer',
          ignoreAll: false,
          packageName: 'npm/lodash',
          version: '1.0.0',
        },
      ]),
    ).toContain('left-pad finding')
    expect(
      filterPrAlertComment(comment, [
        {
          commentId: 7,
          author: 'reviewer',
          ignoreAll: false,
          packageName: 'npm/left-pad/lodash',
          version: '1.0.0',
        },
      ]),
    ).toContain('lodash finding')
  })
})

describe('readPrIgnoreCommands authorization', () => {
  it('honors a GitHub commenter with verified write permission', async () => {
    const commands = await readPrIgnoreCommands({
      authorization: 'enforce',
      context: githubContext,
      disabled: false,
    })
    expect(commands).toMatchObject([
      { commentId: 7, author: 'reviewer', packageName: 'npm/lodash' },
    ])
  })

  it('rejects denied or unverifiable GitHub commenters, except verified repo owners in enforce mode', async () => {
    mocks.githubPermission.mockResolvedValueOnce({
      data: { permission: 'read' },
    })
    expect(
      await readPrIgnoreCommands({
        authorization: 'enforce',
        context: githubContext,
        disabled: false,
      }),
    ).toEqual([])

    mocks.githubPermission.mockRejectedValueOnce(
      Object.assign(new Error('provider response'), { status: 403 }),
    )
    expect(
      await readPrIgnoreCommands({
        authorization: 'strict',
        context: githubContext,
        disabled: false,
      }),
    ).toEqual([])

    mocks.githubComments = [
      githubComment(undefined, { author_association: 'OWNER' }),
    ]
    mocks.githubPermission.mockRejectedValueOnce(
      Object.assign(new Error('provider response'), { status: 403 }),
    )
    expect(
      await readPrIgnoreCommands({
        authorization: 'enforce',
        context: githubContext,
        disabled: false,
      }),
    ).toHaveLength(1)
  })

  it('requires GitLab Developer access and fails closed when membership is unavailable', async () => {
    mocks.gitLabRequest.mockImplementation(async ({ path }) => {
      if (String(path).includes('/notes?')) {
        return { data: [gitLabNote()] }
      }
      return { data: [{ id: 8, access_level: 30 }] }
    })
    expect(
      await readPrIgnoreCommands({
        authorization: 'enforce',
        context: gitLabContext,
        disabled: false,
      }),
    ).toHaveLength(1)

    mocks.gitLabRequest.mockImplementation(async ({ path }) => {
      if (String(path).includes('/notes?')) {
        return { data: [gitLabNote()] }
      }
      return { data: [{ id: 8, access_level: 20 }] }
    })
    expect(
      await readPrIgnoreCommands({
        authorization: 'strict',
        context: gitLabContext,
        disabled: false,
      }),
    ).toEqual([])

    mocks.gitLabRequest.mockImplementation(async ({ path }) => {
      if (String(path).includes('/notes?')) {
        return { data: [gitLabNote()] }
      }
      throw new Error('do not expose provider response')
    })
    expect(
      await readPrIgnoreCommands({
        authorization: 'enforce',
        context: gitLabContext,
        disabled: false,
      }),
    ).toEqual([])
  })

  it('disables reads and marks accepted commands as handled', async () => {
    expect(
      await readPrIgnoreCommands({
        authorization: 'off',
        context: githubContext,
        disabled: true,
      }),
    ).toEqual([])
    expect(mocks.getOctokit).not.toHaveBeenCalled()

    await markPrIgnoreCommandsProcessed({
      context: githubContext,
      commands: [
        {
          commentId: 7,
          author: 'reviewer',
          ignoreAll: false,
          packageName: 'npm/lodash',
          version: '1.0.0',
        },
      ],
    })
    expect(mocks.githubCreateReaction).toHaveBeenCalledWith(
      expect.objectContaining({ content: '+1', comment_id: 7 }),
    )

    await markPrIgnoreCommandsProcessed({
      context: gitLabContext,
      commands: [
        {
          commentId: 7,
          author: 'reviewer',
          ignoreAll: true,
        },
      ],
    })
    expect(mocks.gitLabRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        body: { name: 'thumbsup' },
      }),
    )
  })
})
