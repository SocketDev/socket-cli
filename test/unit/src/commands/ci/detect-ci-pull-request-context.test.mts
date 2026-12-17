import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { detectCiPullRequestContext } from '../../../../../src/commands/ci/detect-ci-pull-request-context.mts'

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
