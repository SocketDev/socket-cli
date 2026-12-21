import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, expect, it } from 'vitest'

import { resolveBranchHead } from '../../../../../src/commands/ci/branch-head.mts'

let cwd: string
let tip: string
let side: string
const env = { CI_DEFAULT_BRANCH: 'trunk' }

beforeAll(() => {
  cwd = mkdtempSync(path.join(os.tmpdir(), 'ci-ref-'))
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Example',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.hooksPath=',
        ...args,
      ],
      { cwd, encoding: 'utf8' },
    ).trim()
  git('init', '-q', '-b', 'trunk')
  git('commit', '--allow-empty', '-qm', 'Base')
  tip = git('rev-parse', 'HEAD')
  git('checkout', '-qb', 'side')
  git('commit', '--allow-empty', '-qm', 'Side')
  side = git('rev-parse', 'HEAD')
  git('branch', 'origin/side', side)
  git('update-ref', 'refs/remotes/origin/side', side)
  git('update-ref', 'refs/remotes/origin/release', side)
})

afterAll(() => rmSync(cwd, { recursive: true, force: true }))

it('requests both updates for the default branch tip', async () => {
  expect(
    await resolveBranchHead(
      cwd,
      { ...env, CI_COMMIT_SHA: tip },
      'trunk',
      0,
      {},
    ),
  ).toMatchObject({ defaultBranch: true, pendingHead: true })
})

it.each(['branch', 'commit'])('checks a non-default %s', async kind => {
  const ref =
    kind === 'branch' ? { branch: 'side', commitSha: tip } : { commitSha: side }
  expect(await resolveBranchHead(cwd, env, 'trunk', 0, ref)).toMatchObject({
    defaultBranch: false,
    pendingHead: true,
  })
})
it.each(['refs/heads/trunk', 'refs/remotes/origin/trunk', 'origin/trunk'])(
  'accepts %s on the default branch',
  async branch => {
    expect(
      await resolveBranchHead(cwd, env, 'trunk', 0, {
        branch,
        commitSha: tip,
      }),
    ).toMatchObject({
      branchName: 'trunk',
      commitHash: tip,
      defaultBranch: true,
      pendingHead: true,
    })
  },
)

it.each([
  ['branch push', 0, {}, true],
  ['pull request', 1, {}, false],
  ['missing commit', 0, { commitSha: 'a'.repeat(40) }, false],
  ['opt out', 0, { defaultBranch: false }, false],
] as const)(
  'checks head requests for a %s',
  async (_, pr, ref, pendingHead) => {
    expect(await resolveBranchHead(cwd, env, 'side', pr, ref)).toMatchObject({
      defaultBranch: false,
      pendingHead,
    })
  },
)

it('honors the default flag even on a PR', async () => {
  expect(
    await resolveBranchHead(cwd, env, 'side', 1, { defaultBranch: true }),
  ).toMatchObject({ defaultBranch: true, pendingHead: true })
})

it.each(['trunk', 'side'])('checks a merge request from %s', async branch => {
  const mr = {
    ...env,
    CI_COMMIT_SHA: tip,
    CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: branch,
  }
  expect(await resolveBranchHead(cwd, mr, branch, 7, {})).toMatchObject({
    defaultBranch: branch === 'trunk',
    pendingHead: branch === 'trunk',
  })
})

it.each([
  ['origin/release', 'release'],
  ['origin/side', 'origin/side'],
  ['origin/unknown', 'origin/unknown'],
])('sends %s as %s', async (branch, branchName) => {
  expect(
    await resolveBranchHead(cwd, env, 'trunk', 0, { branch }),
  ).toMatchObject({
    branchName,
    defaultBranch: false,
    pendingHead: true,
  })
})

it.each([
  ['false', true],
  ['18', false],
] as const)('checks Buildkite branch builds with PR=%s', async (pr, update) => {
  const buildkite = {
    BUILDKITE: 'true',
    BUILDKITE_BRANCH: 'release',
    BUILDKITE_PIPELINE_DEFAULT_BRANCH: 'release',
    BUILDKITE_PULL_REQUEST: pr,
    BUILDKITE_COMMIT: tip,
  }
  expect(
    await resolveBranchHead(cwd, buildkite, 'release', 0, {}),
  ).toMatchObject({
    commitHash: tip,
    defaultBranch: update,
    pendingHead: update,
  })
})

it('ignores a GitHub default hint on a GitLab feature merge request', async () => {
  const mr = {
    ...env,
    DEFAULT_BRANCH: 'trunk',
    CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: 'side',
  }
  expect(await resolveBranchHead(cwd, mr, 'side', 7, {})).toMatchObject({
    defaultBranch: false,
    pendingHead: false,
  })
})

it.each([
  ['GitHub', { GITHUB_REF: 'refs/heads/side' }],
  [
    'Buildkite',
    {
      BUILDKITE: 'true',
      BUILDKITE_BRANCH: 'side',
      BUILDKITE_PIPELINE_DEFAULT_BRANCH: 'trunk',
    },
  ],
] as const)(
  'ignores a branch name in DEFAULT_BRANCH on %s',
  async (_, provider) => {
    const job = { ...provider, DEFAULT_BRANCH: 'trunk' }
    expect(await resolveBranchHead(cwd, job, 'side', 0, {})).toMatchObject({
      defaultBranch: false,
      pendingHead: true,
    })
    expect(await resolveBranchHead(cwd, job, 'side', 7, {})).toMatchObject({
      defaultBranch: false,
      pendingHead: false,
    })
  },
)

it('checks the commit before accepting a different --branch', async () => {
  const job = {
    ...env,
    GITHUB_REF: 'refs/heads/side',
    DEFAULT_BRANCH: 'true',
    GITHUB_SHA: side,
  }
  expect(
    await resolveBranchHead(cwd, job, 'side', 0, { branch: 'trunk' }),
  ).toMatchObject({
    defaultBranch: false,
    pendingHead: true,
  })
})

it.each(['merged_result', 'merge_train'])(
  'keeps a GitLab %s commit off the default branch',
  async event => {
    const mr = {
      ...env,
      CI_COMMIT_SHA: side,
      CI_MERGE_REQUEST_EVENT_TYPE: event,
      CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: 'trunk',
    }
    expect(await resolveBranchHead(cwd, mr, 'trunk', 7, {})).toMatchObject({
      defaultBranch: false,
      pendingHead: false,
    })
  },
)

it.each(['trunk', 'HEAD^'])('uploads the full hash of %s', async commitSha => {
  expect(
    await resolveBranchHead(cwd, env, 'trunk', 0, { commitSha }),
  ).toMatchObject({
    commitHash: tip,
    defaultBranch: true,
    pendingHead: true,
  })
})

it('expands a short hash even on a PR', async () => {
  expect(
    await resolveBranchHead(cwd, env, 'side', 7, {
      commitSha: side.slice(0, 8),
    }),
  ).toMatchObject({
    commitHash: side,
    defaultBranch: false,
    pendingHead: false,
  })
})

it.each([
  ['{"repository":{"default_branch":"trunk"}}', true],
  ['{"repository":{"default_branch":false}}', false],
  ['{', false],
] as const)(
  'uses the GitHub event default branch only when it is a valid string (%s)',
  async (payload, expected) => {
    const eventFile = path.join(cwd, 'default-branch-event.json')
    writeFileSync(eventFile, payload)
    expect(
      await resolveBranchHead(
        cwd,
        { GITHUB_EVENT_PATH: eventFile, GITHUB_SHA: tip },
        'trunk',
        0,
        {},
      ),
    ).toMatchObject({ defaultBranch: expected, pendingHead: true })
  },
)

it('keeps a GitHub tag job out of default branch reporting', async () => {
  expect(
    await resolveBranchHead(
      cwd,
      { GITHUB_REF: 'refs/tags/trunk', GITHUB_SHA: tip },
      'trunk',
      0,
      {},
    ),
  ).toMatchObject({
    branchName: 'trunk',
    defaultBranch: false,
    pendingHead: true,
  })
})
