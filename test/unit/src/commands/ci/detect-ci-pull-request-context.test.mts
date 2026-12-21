import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  buildkiteCommentTarget,
  buildkiteRepositoryPath,
  detectCiPullRequestContext,
  explicitPullRequest,
  matchesOpenPullRequest,
} from '../../../../../src/commands/ci/detect-ci-pull-request-context.mts'

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('../../../../../src/utils/spawn.mts', () => ({ spawn }))

afterEach(() => {
  vi.unstubAllEnvs()
})

beforeEach(() => {
  vi.stubEnv('GITHUB_REF', '')
  vi.stubEnv('GITHUB_REPOSITORY', '')
  vi.stubEnv('GITHUB_SERVER_URL', '')
  vi.stubEnv('CI_MERGE_REQUEST_IID', '')
  vi.stubEnv('CI_PROJECT_URL', '')
  vi.stubEnv('SYSTEM_PULLREQUEST_PULLREQUESTNUMBER', '')
  vi.stubEnv('SYSTEM_PULLREQUEST_PULLREQUESTID', '')
  vi.stubEnv('BUILD_REPOSITORY_URI', '')
  vi.stubEnv('SYSTEM_PULLREQUEST_TARGETREPOSITORYURI', '')
})

describe('detectCiPullRequestContext', () => {
  it('detects GitHub pull requests', async () => {
    vi.stubEnv('GITHUB_REF', 'refs/pull/42/merge')
    vi.stubEnv('GITHUB_REPOSITORY', 'octo/project')
    await expect(detectCiPullRequestContext()).resolves.toMatchObject({
      number: 42,
      provider: 'github',
      url: 'https://github.com/octo/project/pull/42',
    })
  })

  it('detects Buildkite PRs from the pipeline repository', async () => {
    await expect(
      detectCiPullRequestContext({
        BUILDKITE_PULL_REQUEST: '42',
        BUILDKITE_PULL_REQUEST_BASE_BRANCH: 'release',
        BUILDKITE_REPO: 'git@github.com:octo/project.git',
        BUILDKITE_PULL_REQUEST_REPO: 'git@github.com:fork/project.git',
      }),
    ).resolves.toEqual({
      number: 42,
      provider: 'buildkite',
      baseBranch: 'release',
      baseCommitHash: undefined,
      url: 'https://github.com/octo/project/pull/42',
    })
  })

  it('finds the Buildkite target commit and links GitHub Enterprise PRs', async () => {
    const commit = 'a'.repeat(40)
    spawn.mockResolvedValueOnce({ stdout: commit })
    await expect(
      detectCiPullRequestContext({
        BUILDKITE_PULL_REQUEST: '42',
        BUILDKITE_PULL_REQUEST_BASE_BRANCH: 'release/v1',
        BUILDKITE_PIPELINE_PROVIDER: 'github',
        BUILDKITE_REPO: 'git@github.example.com:octo/project.git',
      }),
    ).resolves.toMatchObject({
      baseCommitHash: commit,
      url: 'https://github.example.com/octo/project/pull/42',
    })
    expect(spawn).toHaveBeenLastCalledWith('git', [
      'show-ref',
      '--hash',
      '--verify',
      'refs/remotes/origin/release/v1',
    ])
  })

  it.each([undefined, 'HEAD', '1234'])(
    'uses the checked-out Bitbucket target when the provided commit is %s',
    async commit => {
      const target = 'b'.repeat(40)
      spawn.mockResolvedValueOnce({ stdout: target })
      await expect(
        detectCiPullRequestContext({
          BITBUCKET_PR_ID: '17',
          BITBUCKET_PR_DESTINATION_BRANCH: 'main',
          BITBUCKET_PR_DESTINATION_COMMIT: commit,
        }),
      ).resolves.toMatchObject({ baseCommitHash: target })
    },
  )

  it.each([
    'https://gitlab.com/group/subgroup/project.git',
    'git@gitlab.com:group/subgroup/project.git',
    'ssh://git@gitlab.com:2222/group/subgroup/project.git',
  ])('keeps the full Buildkite repository path for %s', remote => {
    expect(buildkiteRepositoryPath({ BUILDKITE_REPO: remote })).toBe(
      'group/subgroup/project',
    )
  })

  it('keeps the Bitbucket PR destination branch and commit', async () => {
    const commit = 'a'.repeat(40)
    await expect(
      detectCiPullRequestContext({
        BITBUCKET_PR_ID: '17',
        BITBUCKET_PR_DESTINATION_BRANCH: 'release',
        BITBUCKET_PR_DESTINATION_COMMIT: commit,
        BITBUCKET_REPO_FULL_NAME: 'octo/project',
      }),
    ).resolves.toEqual({
      number: 17,
      provider: 'bitbucket',
      baseBranch: 'release',
      baseCommitHash: commit,
      url: 'https://bitbucket.org/octo/project/pull-requests/17',
    })
  })

  it('keeps Buildkite branch builds out of the PR flow', async () => {
    await expect(
      detectCiPullRequestContext({ BUILDKITE_PULL_REQUEST: 'false' }),
    ).resolves.toMatchObject({ number: 0, provider: undefined })
  })

  it('detects GitLab merge requests', async () => {
    vi.stubEnv('CI_MERGE_REQUEST_IID', '17')
    vi.stubEnv('CI_PROJECT_URL', 'https://gitlab.example.com/group/project')
    await expect(detectCiPullRequestContext()).resolves.toMatchObject({
      number: 17,
      provider: 'gitlab',
      url: 'https://gitlab.example.com/group/project/-/merge_requests/17',
    })
  })

  it('links a GitLab fork merge request to the target project', async () => {
    const environment = {
      CI_MERGE_REQUEST_IID: '17',
      CI_MERGE_REQUEST_PROJECT_ID: 'target',
      CI_MERGE_REQUEST_PROJECT_URL: 'https://gitlab.example.com/group/project',
      CI_PROJECT_ID: 'fork',
      CI_PROJECT_URL: 'https://gitlab.example.com/fork/project',
    }
    await expect(
      detectCiPullRequestContext(environment),
    ).resolves.toMatchObject({
      url: 'https://gitlab.example.com/group/project/-/merge_requests/17',
    })
    await expect(
      detectCiPullRequestContext({
        ...environment,
        CI_MERGE_REQUEST_PROJECT_URL: undefined,
      }),
    ).resolves.toMatchObject({ url: undefined })
    await expect(
      detectCiPullRequestContext({
        ...environment,
        CI_MERGE_REQUEST_PROJECT_URL: undefined,
        CI_PROJECT_ID: undefined,
      }),
    ).resolves.toMatchObject({ url: undefined })
    await expect(
      detectCiPullRequestContext({
        ...environment,
        CI_MERGE_REQUEST_PROJECT_URL: 'not a URL',
        CI_PROJECT_ID: 'target',
        CI_PROJECT_URL: 'https://gitlab.example.com/group/project',
      }),
    ).resolves.toMatchObject({
      url: 'https://gitlab.example.com/group/project/-/merge_requests/17',
    })
  })

  it('uses the target parent only for a verified Azure validation merge', async () => {
    const target = 'a'.repeat(40)
    const source = 'b'.repeat(40)
    const merge = 'c'.repeat(40)
    vi.stubEnv('SYSTEM_PULLREQUEST_PULLREQUESTID', '9')
    vi.stubEnv('BUILD_SOURCEVERSION', merge)
    vi.stubEnv('BUILD_SOURCEBRANCH', 'refs/pull/9/merge')
    vi.stubEnv('SYSTEM_PULLREQUEST_SOURCECOMMITID', source)
    spawn.mockResolvedValue({ stdout: `${target} ${source}\n` })
    expect((await detectCiPullRequestContext()).baseCommitHash).toBe(target)
    vi.stubEnv('SYSTEM_PULLREQUEST_SOURCECOMMITID', target)
    expect((await detectCiPullRequestContext()).baseCommitHash).toBeUndefined()
  })

  it.each(['refs/heads/release/v1', 'release/v1'])(
    'detects an Azure pull request targeting %s',
    async target => {
      vi.stubEnv('SYSTEM_PULLREQUEST_PULLREQUESTNUMBER', '9')
      vi.stubEnv('SYSTEM_PULLREQUEST_TARGETBRANCH', target)
      vi.stubEnv(
        'BUILD_REPOSITORY_URI',
        'https://dev.azure.com/acme/platform/_git/widgets',
      )
      await expect(detectCiPullRequestContext()).resolves.toMatchObject({
        baseBranch: 'release/v1',
        number: 9,
        provider: 'azure',
        url: 'https://dev.azure.com/acme/platform/_git/widgets/pullrequest/9',
      })
    },
  )

  it.each([
    [
      'https://github.com/acme/widgets',
      'https://github.com/acme/widgets/pull/9',
    ],
    [
      'https://github.com.attacker.invalid/acme/widgets',
      'https://github.com.attacker.invalid/acme/widgets/pullrequest/9',
    ],
  ])(
    'uses the Azure repository host to choose its PR URL',
    async (repository, url) => {
      vi.stubEnv('SYSTEM_PULLREQUEST_PULLREQUESTNUMBER', '9')
      vi.stubEnv('BUILD_REPOSITORY_URI', repository)
      await expect(detectCiPullRequestContext()).resolves.toMatchObject({ url })
    },
  )

  it('ignores zero and malformed provider values', async () => {
    vi.stubEnv('CI_MERGE_REQUEST_IID', '0')
    vi.stubEnv('SYSTEM_PULLREQUEST_PULLREQUESTID', 'nope')
    await expect(detectCiPullRequestContext()).resolves.toMatchObject({
      number: 0,
      provider: undefined,
    })
  })
})

it('reads the GitHub base commit from the event and tolerates a malformed payload', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-pr-event-'))
  const file = path.join(dir, 'event.json')
  vi.stubEnv('GITHUB_BASE_SHA', '')
  vi.stubEnv('GITHUB_REF', 'refs/pull/2/merge')
  vi.stubEnv('GITHUB_EVENT_PATH', file)
  vi.stubEnv('GITHUB_SERVER_URL', 'ftp://unsupported.example')
  vi.stubEnv('GITHUB_REPOSITORY', 'org/project')
  try {
    await fs.writeFile(
      file,
      JSON.stringify({ pull_request: { base: { sha: 'base-commit' } } }),
    )
    expect(await detectCiPullRequestContext()).toMatchObject({
      baseCommitHash: 'base-commit',
      url: undefined,
    })
    await fs.writeFile(file, 'invalid JSON')
    expect(await detectCiPullRequestContext()).toMatchObject({
      provider: 'github',
      baseCommitHash: undefined,
    })
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

it('checks manual PR links against the checkout and leaves branch builds alone', async () => {
  const flags = {
    prNumber: '42',
    prHost: 'github.com',
    prOwner: 'team',
    prRepo: 'shop',
    baseScanId: 'base',
  }
  await expect(explicitPullRequest({})).resolves.toBeUndefined()
  await Promise.all(
    [
      { prHost: 'example.org' },
      { prOwner: undefined },
      { prNumber: '-2' },
      { prRepo: '.' },
      { prRepo: '..' },
      { baseScanId: undefined },
    ].map(async change => {
      await expect(
        explicitPullRequest({ ...flags, ...change }),
      ).rejects.toThrow()
    }),
  )
  spawn.mockResolvedValueOnce({ stdout: 'git@github.com:other/shop.git' })
  await expect(explicitPullRequest(flags)).rejects.toThrow('origin')
  spawn.mockResolvedValueOnce({ stdout: 'git@github.com:team/.github.git' })
  await expect(
    explicitPullRequest({ ...flags, prRepo: '.github' }),
  ).resolves.toMatchObject({ url: 'https://github.com/team/.github/pull/42' })
  spawn.mockResolvedValueOnce({ stdout: 'git@github.com:team/shop.git' })
  await expect(explicitPullRequest(flags)).resolves.toMatchObject({
    number: 42,
    provider: undefined,
    url: 'https://github.com/team/shop/pull/42',
  })
})

it('links a GitLab subgroup from a credentialed checkout with mixed case', async () => {
  spawn.mockResolvedValueOnce({
    stdout: 'https://user:example@gitlab.com/Group/Sub/Shop.git',
  })
  await expect(
    explicitPullRequest({
      prHost: 'gitlab.com',
      prOwner: 'group/sub',
      prRepo: 'shop',
      prNumber: '7',
      baseScanId: 'base',
    }),
  ).resolves.toMatchObject({
    url: 'https://gitlab.com/group/sub/shop/-/merge_requests/7',
  })
})

it('only lets a trusted Buildkite job post for its own GitHub head', async () => {
  const commit = 'a'.repeat(40)
  const env = {
    BUILDKITE: 'true',
    BUILDKITE_COMMIT: commit,
    BUILDKITE_PULL_REQUEST: '42',
    BUILDKITE_REPO: 'git@github.com:team_org/shop.git',
    BUILDKITE_PULL_REQUEST_REPO: 'https://github.com/TEAM_ORG/SHOP.git',
    SOCKET_CLI_ENABLE_BUILDKITE_GITHUB_COMMENTS: 'true',
  }
  await Promise.all(
    [
      { BUILDKITE_PULL_REQUEST: 'false' },
      { BUILDKITE_PULL_REQUEST_REPO: 'git@github.com:fork/shop.git' },
      { BUILDKITE_PULL_REQUEST_REPO: '' },
      { SOCKET_CLI_ENABLE_BUILDKITE_GITHUB_COMMENTS: 'false' },
      { BUILDKITE_COMMIT: 'b'.repeat(40) },
    ].map(async change => {
      await expect(
        buildkiteCommentTarget({ ...env, ...change }, 42, commit),
      ).resolves.toBeUndefined()
    }),
  )
  spawn.mockRejectedValueOnce(new Error('missing origin'))
  await expect(buildkiteCommentTarget(env, 42, commit)).resolves.toBeUndefined()
  spawn
    .mockResolvedValueOnce({ stdout: env.BUILDKITE_REPO })
    .mockResolvedValueOnce({ stdout: commit })
  await expect(buildkiteCommentTarget(env, 42, commit)).resolves.toMatchObject({
    owner: 'team_org',
    repo: 'shop',
  })
  const repo = { full_name: 'TEAM_ORG/shop' }
  const pr = {
    state: 'open',
    number: 42,
    base: { repo },
    head: { repo, sha: commit },
  }
  expect(matchesOpenPullRequest(pr, 'team_org/shop', 42, commit)).toBe(true)
  expect(
    matchesOpenPullRequest(
      { ...pr, head: { repo: { full_name: 'fork/shop' }, sha: commit } },
      'team_org/shop',
      42,
      commit,
    ),
  ).toBe(false)
  expect(matchesOpenPullRequest(pr, 'team_org/shop', 42, 'b'.repeat(40))).toBe(
    false,
  )
})

it.each([
  {
    remote: 'https://gitlab.com/group/project.git',
    url: 'https://gitlab.com/group/project/-/merge_requests/8',
  },
  {
    remote: 'https://bitbucket.org/group/project.git',
    url: 'https://bitbucket.org/group/project/pull-requests/8',
  },
  { remote: 'ssh://git:secret@example.invalid/group/project', url: undefined },
  { remote: 'ssh://[invalid', url: undefined },
  { remote: 'https://example.invalid/group/project.git', url: undefined },
])('derives the Buildkite PR link for $remote', async ({ remote, url }) => {
  await expect(
    detectCiPullRequestContext({
      BUILDKITE_PULL_REQUEST: '8',
      BUILDKITE_REPO: remote,
    }),
  ).resolves.toMatchObject({ number: 8, provider: 'buildkite', url })
})
