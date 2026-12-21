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
  authorizeGithubIgnore,
  createPrExportAlertSelector,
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

  it('preserves a diff with unavailable artifacts', () => {
    const original = diffData()
    if (!original.ok) {
      throw new Error('Expected the diff fixture to contain a result')
    }
    Reflect.deleteProperty(original.data.diff_scan, 'artifacts')
    const command = { author: 'reviewer', commentId: 7, ignoreAll: true }

    const { effects, result } = applyPrIgnoreCommands(original, [command])

    expect(result).toBe(original)
    expect(effects.effectiveCommands).toEqual([])
  })

  it('filters the same exact package coordinates from reports and the gate', () => {
    const { effects, result: filtered } = applyPrIgnoreCommands(diffData(), [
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
    const filteredComment = filterPrAlertComment(comment, effects)
    expect(filteredComment).toContain('left-pad finding')
    expect(filteredComment).not.toContain('lodash finding')
  })

  it('leaves packages without findings unchanged', () => {
    const data = diffData()
    if (!data.ok) {
      throw new Error('Expected a successful test diff.')
    }
    const packageWithNoAlerts = data.data.diff_scan.artifacts.added[0]!
    packageWithNoAlerts.alerts = []
    const { effects, result } = applyPrIgnoreCommands(data, [
      { commentId: 1, author: 'reviewer', ignoreAll: true },
    ])
    expect(result.ok && result.data.diff_scan.artifacts.added[0]).toEqual(
      packageWithNoAlerts,
    )
    expect(effects.removedPackages).not.toContainEqual(
      expect.objectContaining({ name: packageWithNoAlerts.name }),
    )
  })

  it('keeps required policy actions and acknowledges only changed findings', () => {
    const data = diffData()
    if (!data.ok) {
      throw new Error('Expected a successful test diff.')
    }
    const artifacts = data.data.diff_scan.artifacts
    artifacts.added[0]!.alerts = [
      { action: 'error', actionAfterPullRequestIgnore: 'error' },
      { action: 'warn', actionAfterPullRequestIgnore: 'monitor' },
    ] as (typeof artifacts.added)[number]['alerts']
    artifacts.added[1]!.alerts = [
      { action: 'error', actionAfterPullRequestIgnore: 'warn' },
      { action: 'error' },
    ] as (typeof artifacts.added)[number]['alerts']
    artifacts.unchanged = [
      { ...artifacts.added[1]!, alerts: [{ action: 'error' }] },
    ] as typeof artifacts.unchanged
    artifacts.removed = [artifacts.added[0]!] as typeof artifacts.removed

    const commands = [
      {
        commentId: 10,
        author: 'reviewer',
        ignoreAll: false,
        packageName: 'npm/lodash',
        version: '*',
      },
      {
        commentId: 11,
        author: 'reviewer',
        ignoreAll: false,
        packageName: 'npm/left-pad',
        version: '*',
      },
      {
        commentId: 12,
        author: 'reviewer',
        ignoreAll: false,
        packageName: 'npm/no-matching-package',
        version: '*',
      },
    ]
    const { effects, result } = applyPrIgnoreCommands(data, commands)
    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    expect(
      result.data.diff_scan.artifacts.added.map(pkg =>
        pkg.alerts?.map(alert => alert.action),
      ),
    ).toEqual([['error'], ['warn']])
    expect(result.data.diff_scan.artifacts.unchanged?.[0]?.alerts).toEqual([])
    expect(result.data.diff_scan.artifacts.removed).toEqual(artifacts.removed)
    expect(effects.effectiveCommands.map(command => command.commentId)).toEqual(
      [10, 11],
    )

    const rendered = [
      '<!-- start-socket-alert-npm/lodash@1.0.0 -->',
      '<td><strong>Block</strong></td>',
      'lodash protected',
      '<!-- end-socket-alert-npm/lodash@1.0.0 -->',
      '<!-- start-socket-alert-npm/left-pad@1.0.0 -->',
      '<td><strong>Block</strong></td>',
      'left-pad downgraded',
      '<!-- end-socket-alert-npm/left-pad@1.0.0 -->',
      '<!-- start-socket-alert-kept-error -->',
      'protected marker',
      '<!-- end-socket-alert-kept-error -->',
    ].join('\n')
    expect(filterPrAlertComment(rendered, effects)).toEqual(
      rendered.replace(
        '<td><strong>Block</strong></td>\nleft-pad',
        '<td><strong>Warn</strong></td>\nleft-pad',
      ),
    )
  })

  it('leaves a protected-only ignore command unacknowledged', () => {
    const data = diffData()
    if (!data.ok) {
      throw new Error('Expected a successful test diff.')
    }
    data.data.diff_scan.artifacts.added[0]!.alerts = [
      { action: 'error', actionAfterPullRequestIgnore: 'error' },
    ] as (typeof data.data.diff_scan.artifacts.added)[number]['alerts']
    const { effects } = applyPrIgnoreCommands(data, [
      {
        commentId: 13,
        author: 'reviewer',
        ignoreAll: false,
        packageName: 'npm/lodash',
        version: '*',
      },
    ])
    expect(effects.effectiveCommands).toEqual([])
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

  it('ignores GitLab notes when there is no project ID for membership verification', async () => {
    mocks.gitLabRequest.mockResolvedValue({ data: [gitLabNote()] })
    expect(
      await readPrIgnoreCommands({
        authorization: 'strict',
        context: { ...gitLabContext, environment: {} },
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

describe('partial or missing PR comment data', () => {
  const commands = [{ author: 'reviewer', commentId: 7, ignoreAll: true }]

  it.each([githubContext, gitLabContext])(
    'keeps alerts when comment listing fails on $provider',
    async context => {
      mocks.githubPaginate.mockRejectedValue(new Error('unavailable'))
      mocks.gitLabRequest.mockRejectedValue(new Error('unavailable'))
      expect(
        await readPrIgnoreCommands({
          context,
          authorization: 'off',
          disabled: false,
        }),
      ).toEqual([])
    },
  )

  it.each([githubContext, gitLabContext])(
    'skips reads and reactions with a missing project on $provider',
    async context => {
      vi.stubEnv('GITHUB_REPOSITORY', 'invalid')
      vi.stubEnv('CI_MERGE_REQUEST_PROJECT_ID', '')
      expect(
        await readPrIgnoreCommands({
          context,
          authorization: 'off',
          disabled: false,
        }),
      ).toEqual([])
      await markPrIgnoreCommandsProcessed({ commands, context })
      expect(mocks.getOctokit).not.toHaveBeenCalled()
      expect(mocks.gitLabRequest).not.toHaveBeenCalled()
    },
  )

  it('checks membership on the same project that supplied the notes', async () => {
    const environment = { CI_MERGE_REQUEST_PROJECT_ID: '12' }
    mocks.gitLabRequest.mockImplementation(async ({ path }) => {
      if (String(path).includes('/notes?')) {
        environment.CI_MERGE_REQUEST_PROJECT_ID = '13'
        return { data: [gitLabNote()] }
      }
      return { data: [{ id: 8, access_level: 40 }] }
    })
    await expect(
      readPrIgnoreCommands({
        context: { ...gitLabContext, environment },
        authorization: 'enforce',
        disabled: false,
      }),
    ).resolves.toHaveLength(1)
    expect(mocks.gitLabRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: expect.stringMatching(/^projects\/12\/members\/all\?/u),
      }),
    )
  })

  it('discards GitLab notes when the final page cannot be reached', async () => {
    mocks.gitLabRequest.mockResolvedValue({
      data: [gitLabNote()],
      nextPage: '2',
    })
    expect(
      await readPrIgnoreCommands({
        context: gitLabContext,
        authorization: 'off',
        disabled: false,
      }),
    ).toEqual([])
    expect(mocks.gitLabRequest).toHaveBeenCalledTimes(100)
  })

  it('rejects commands when the GitLab member list exceeds the lookup limit', async () => {
    mocks.gitLabRequest
      .mockResolvedValueOnce({ data: [gitLabNote()] })
      .mockResolvedValue({ data: Array(100).fill({ id: 8, access_level: 40 }) })
    expect(
      await readPrIgnoreCommands({
        context: gitLabContext,
        authorization: 'strict',
        disabled: false,
      }),
    ).toEqual([])
  })

  it('honors a GitHub permission lookup that explicitly rejects a former owner', async () => {
    mocks.githubComments = [
      githubComment('@SocketSecurity ignore-all', {
        author_association: 'OWNER',
      }),
    ]
    mocks.githubPermission.mockRejectedValue({ status: 404 })
    expect(
      await readPrIgnoreCommands({
        context: githubContext,
        authorization: 'enforce',
        disabled: false,
      }),
    ).toEqual([])
  })

  it('skips existing reactions on both providers', async () => {
    mocks.githubListReactions.mockResolvedValue({ data: [{ content: '+1' }] })
    mocks.gitLabRequest.mockResolvedValue({ data: [{ name: 'thumbsup' }] })
    await markPrIgnoreCommandsProcessed({ commands, context: githubContext })
    await markPrIgnoreCommandsProcessed({ commands, context: gitLabContext })
    expect(mocks.githubCreateReaction).not.toHaveBeenCalled()
    expect(mocks.gitLabRequest).toHaveBeenCalledTimes(1)
  })

  it.each([githubContext, gitLabContext])(
    'continues marking later comments after a reaction fails on $provider',
    async context => {
      mocks.gitLabRequest.mockRejectedValueOnce(new Error('unavailable'))
      mocks.githubListReactions.mockRejectedValueOnce(new Error('unavailable'))
      await markPrIgnoreCommandsProcessed({
        commands: [...commands, { ...commands[0]!, commentId: 9 }],
        context,
      })
      if (context.provider === 'github') {
        expect(mocks.githubCreateReaction).toHaveBeenCalledWith(
          expect.objectContaining({ comment_id: 9 }),
        )
      } else {
        expect(mocks.gitLabRequest).toHaveBeenCalledWith(
          expect.objectContaining({
            method: 'POST',
            path: expect.stringContaining('/notes/9/'),
          }),
        )
      }
    },
  )
})

it('skips reading and marking commands on unsupported CI providers', async () => {
  const context: CiPullRequestContext = { ...githubContext, provider: 'azure' }
  await expect(
    readPrIgnoreCommands({ context, authorization: 'strict', disabled: false }),
  ).resolves.toEqual([])
  await markPrIgnoreCommandsProcessed({
    context,
    commands: [{ commentId: 42 }],
  })
  expect(mocks.getOctokit).not.toHaveBeenCalled()
  expect(mocks.gitLabRequest).not.toHaveBeenCalled()
})

it('applies the configured authorization mode only to recognized GitHub repositories', async () => {
  vi.stubEnv('GITHUB_REPOSITORY', 'invalid')
  await expect(
    authorizeGithubIgnore(githubContext, 'strict', 'reviewer', 'OWNER'),
  ).resolves.toBe(false)
  await expect(
    authorizeGithubIgnore(githubContext, 'off', 'reviewer', undefined),
  ).resolves.toBe(true)
  expect(mocks.getOctokit).not.toHaveBeenCalled()
})

it('preserves scoped package names and ignores blank lines in PR comments', () => {
  expect(
    parsePrIgnoreCommand('  \r\n@SocketSecurity ignore-all'),
  ).toBeUndefined()
  const result = diffData()
  if (!result.ok) {
    throw new Error('Expected a successful fixture')
  }
  const { artifacts } = result.data.diff_scan
  const commands = [
    {
      commentId: 42,
      author: 'reviewer',
      ignoreAll: false,
      packageName: '@fixture/package',
      version: '*',
    },
  ]
  const selectAlerts = createPrExportAlertSelector(artifacts, commands)
  const unchanged = {
    ...artifacts.added[1]!,
    name: '@fixture/other',
  }
  expect(selectAlerts(unchanged)).toBe(unchanged.alerts)
  expect(selectAlerts({ ...unchanged, name: '@fixture/package' })).toEqual([])
})
