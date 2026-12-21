import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  detectDefaultBranch,
  getCiBranch,
  getRepoInfo,
  getRepoName,
  getRepoOwner,
  gitBranch,
  gitCheckoutBranch,
  gitCleanFdx,
  gitCommit,
  gitCreateBranch,
  gitDeleteBranch,
  gitDeleteRemoteBranch,
  gitEnsureIdentity,
  gitLocalBranchExists,
  gitPushBranch,
  gitRemoteBranchExists,
  gitResetAndClean,
  gitResetHard,
  gitUnstagedModifiedFiles,
  gitUntrackedFiles,
  parseGitRemoteUrl,
} from '../../../../src/utils/git.mts'
import { spawn } from '../../../../src/utils/spawn.mts'

// GitHub Actions sets these in its own runs, so they have to be cleared for
// the tests to exercise anything other than the CI job they run inside.
const GITHUB_ENV_VARS = [
  'GITHUB_BASE_REF',
  'GITHUB_HEAD_REF',
  'GITHUB_REF_NAME',
  'GITHUB_REF_TYPE',
]

const originalEnv = new Map<string, string | undefined>()

async function createTempRepo(): Promise<string> {
  const repoPath = mkdtempSync(path.join(tmpdir(), 'socket-git-branch-'))
  const options = { cwd: repoPath }
  await spawn('git', ['init', '--initial-branch', 'feature-branch'], options)
  await spawn('git', ['config', 'user.email', 'test@socket.dev'], options)
  await spawn('git', ['config', 'user.name', 'Socket Test'], options)
  await spawn('git', ['config', 'commit.gpgsign', 'false'], options)
  writeFileSync(path.join(repoPath, 'README.md'), '# test\n')
  await spawn('git', ['add', 'README.md'], options)
  await spawn('git', ['commit', '-m', 'Initial commit'], options)
  return repoPath
}

async function getBaseBranchWithoutCiEnv(cwd: string): Promise<string> {
  const previous = new Map(
    GITHUB_ENV_VARS.map(name => [name, process.env[name]]),
  )
  try {
    for (const name of GITHUB_ENV_VARS) {
      delete process.env[name]
    }
    vi.resetModules()
    const { getBaseBranch: getBaseBranchFromCleanEnv } = await import(
      '../../../../src/utils/git.mts'
    )
    return await getBaseBranchFromCleanEnv(cwd)
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) {
        delete process.env[name]
      } else {
        process.env[name] = value
      }
    }
    vi.resetModules()
  }
}

describe('getCiBranch', () => {
  beforeEach(() => {
    for (const name of GITHUB_ENV_VARS) {
      originalEnv.set(name, process.env[name])
      delete process.env[name]
    }
  })

  afterEach(() => {
    for (const name of GITHUB_ENV_VARS) {
      const value = originalEnv.get(name)
      if (value === undefined) {
        delete process.env[name]
      } else {
        process.env[name] = value
      }
    }
    originalEnv.clear()
  })

  it('returns the pull request head branch', () => {
    process.env['GITHUB_HEAD_REF'] = 'feature/pr-branch'
    expect(getCiBranch()).toBe('feature/pr-branch')
  })

  it('prefers the pull request head branch over the merge ref', () => {
    process.env['GITHUB_HEAD_REF'] = 'feature/pr-branch'
    // What GitHub Actions actually sets on a pull_request event.
    process.env['GITHUB_REF_NAME'] = '123/merge'
    process.env['GITHUB_REF_TYPE'] = 'branch'
    expect(getCiBranch()).toBe('feature/pr-branch')
  })

  it('returns the pushed branch ref outside a pull request', () => {
    process.env['GITHUB_REF_NAME'] = 'main'
    process.env['GITHUB_REF_TYPE'] = 'branch'
    expect(getCiBranch()).toBe('main')
  })

  it('ignores a tag ref', () => {
    process.env['GITHUB_REF_NAME'] = 'v1.2.3'
    process.env['GITHUB_REF_TYPE'] = 'tag'
    expect(getCiBranch()).toBeUndefined()
  })

  it('returns undefined outside GitHub Actions', () => {
    expect(getCiBranch()).toBeUndefined()
  })
})

describe('gitBranch', () => {
  let repoPath = ''

  beforeEach(async () => {
    for (const name of GITHUB_ENV_VARS) {
      originalEnv.set(name, process.env[name])
      delete process.env[name]
    }
    repoPath = await createTempRepo()
  })

  afterEach(() => {
    for (const name of GITHUB_ENV_VARS) {
      const value = originalEnv.get(name)
      if (value === undefined) {
        delete process.env[name]
      } else {
        process.env[name] = value
      }
    }
    originalEnv.clear()
    rmSync(repoPath, {
      force: true,
      maxRetries: 5,
      recursive: true,
      retryDelay: 100,
    })
  })

  it('returns the checked out branch', async () => {
    expect(await gitBranch(repoPath)).toBe('feature-branch')
  })

  it('falls back to the commit hash in a detached HEAD with no CI env', async () => {
    await spawn('git', ['checkout', '--detach'], { cwd: repoPath })
    const shortHash = (
      await spawn('git', ['rev-parse', '--short', 'HEAD'], { cwd: repoPath })
    ).stdout
    expect(await gitBranch(repoPath)).toBe(shortHash)
  })

  it('returns the pull request head branch in a detached HEAD', async () => {
    await spawn('git', ['checkout', '--detach'], { cwd: repoPath })
    process.env['GITHUB_HEAD_REF'] = 'feature/pr-branch'
    process.env['GITHUB_REF_NAME'] = '123/merge'
    process.env['GITHUB_REF_TYPE'] = 'branch'
    expect(await gitBranch(repoPath)).toBe('feature/pr-branch')
  })

  it('returns the pushed branch ref in a detached HEAD', async () => {
    await spawn('git', ['checkout', '--detach'], { cwd: repoPath })
    process.env['GITHUB_REF_NAME'] = 'main'
    process.env['GITHUB_REF_TYPE'] = 'branch'
    expect(await gitBranch(repoPath)).toBe('main')
  })

  it('prefers the checked out branch over the CI env', async () => {
    process.env['GITHUB_REF_NAME'] = 'main'
    process.env['GITHUB_REF_TYPE'] = 'branch'
    expect(await gitBranch(repoPath)).toBe('feature-branch')
  })

  it('returns undefined when neither branch lookup works outside a repository', async () => {
    await expect(
      gitBranch(path.join(repoPath, 'missing-directory')),
    ).resolves.toBeUndefined()
  })
})

describe('working tree changes below the repo root', () => {
  let repoPath = ''
  let subPath = ''

  beforeEach(async () => {
    repoPath = await createTempRepo()
    subPath = path.join(repoPath, 'sub')
    mkdirSync(subPath)
    writeFileSync(path.join(subPath, 'package.json'), '{}\n')
    writeFileSync(path.join(repoPath, 'root.json'), '{}\n')
    await spawn('git', ['add', '.'], { cwd: repoPath })
    await spawn('git', ['commit', '-m', 'Add manifests'], { cwd: repoPath })
    writeFileSync(path.join(subPath, 'package.json'), '{"a":1}\n')
    writeFileSync(path.join(repoPath, 'root.json'), '{"a":1}\n')
    writeFileSync(path.join(subPath, 'new file.txt'), '\n')
  })

  afterEach(() => {
    rmSync(repoPath, {
      force: true,
      maxRetries: 5,
      recursive: true,
      retryDelay: 100,
    })
  })

  it('lists modified and untracked files relative to cwd', async () => {
    expect(await gitUnstagedModifiedFiles(subPath)).toEqual({
      ok: true,
      data: ['package.json'],
    })
    expect(await gitUntrackedFiles(subPath)).toEqual({
      ok: true,
      data: ['new file.txt'],
    })
  })

  it('commits the listed paths from cwd', async () => {
    const modified = await gitUnstagedModifiedFiles(subPath)
    const untracked = await gitUntrackedFiles(subPath)
    const filepaths = [
      ...(modified.ok ? modified.data : []),
      ...(untracked.ok ? untracked.data : []),
    ]
    expect(
      await gitCommit('Fix', filepaths, {
        cwd: subPath,
        email: 'test@socket.dev',
        user: 'Socket Test',
      }),
    ).toBe(true)
    const committed = (
      await spawn('git', ['show', '--name-only', '--format=', 'HEAD'], {
        cwd: repoPath,
      })
    ).stdout
    expect(committed.split('\n')).toEqual([
      'sub/new file.txt',
      'sub/package.json',
    ])
  })
})

describe('repository branch management', () => {
  let repoPath = ''

  beforeEach(async () => {
    repoPath = await createTempRepo()
  })

  afterEach(() => {
    rmSync(repoPath, {
      force: true,
      maxRetries: 5,
      recursive: true,
      retryDelay: 100,
    })
  })

  it('parses SSH and HTTPS remotes and rejects unsupported remote text', () => {
    expect(
      parseGitRemoteUrl('git@github.com:SocketDev/socket-cli.git'),
    ).toEqual({
      owner: 'SocketDev',
      repo: 'socket-cli',
    })
    expect(
      parseGitRemoteUrl('https://github.com/SocketDev/socket-cli'),
    ).toEqual({
      owner: 'SocketDev',
      repo: 'socket-cli',
    })
    expect(parseGitRemoteUrl('not a remote URL')).toBeUndefined()
  })

  it('reads the origin remote and detects a preferred local default branch', async () => {
    await spawn(
      'git',
      [
        'remote',
        'add',
        'origin',
        'https://github.com/SocketDev/socket-cli.git',
      ],
      { cwd: repoPath },
    )
    await spawn('git', ['branch', 'main'], { cwd: repoPath })

    expect(await getRepoInfo(repoPath)).toEqual({
      owner: 'SocketDev',
      repo: 'socket-cli',
    })
    expect(await detectDefaultBranch(repoPath)).toBe('main')
  })

  it('chooses a remote default branch when no common local branch exists', async () => {
    const remotePath = mkdtempSync(path.join(tmpdir(), 'socket-git-remote-'))
    try {
      await spawn('git', ['init', '--bare', remotePath])
      await spawn('git', ['remote', 'add', 'origin', remotePath], {
        cwd: repoPath,
      })
      await spawn('git', ['push', 'origin', 'HEAD:trunk'], { cwd: repoPath })

      expect(await detectDefaultBranch(repoPath)).toBe('trunk')
    } finally {
      rmSync(remotePath, { force: true, recursive: true })
    }
  })

  it('uses the standard fallback when neither local nor remote defaults exist', async () => {
    expect(await detectDefaultBranch(repoPath)).toBe('socket-default-branch')
  })

  it('falls back to the standard base branch when no origin default is available', async () => {
    expect(await getBaseBranchWithoutCiEnv(repoPath)).toBe('main')
  })

  it('uses the base ref or pushed branch from GitHub Actions before consulting Git', async () => {
    const names = ['GITHUB_BASE_REF', 'GITHUB_REF_NAME', 'GITHUB_REF_TYPE']
    const previous = new Map(names.map(name => [name, process.env[name]]))
    try {
      process.env['GITHUB_BASE_REF'] = 'release/1.x'
      vi.resetModules()
      const { getBaseBranch: getBaseBranchFromPullRequest } = await import(
        '../../../../src/utils/git.mts'
      )
      await expect(getBaseBranchFromPullRequest(repoPath)).resolves.toBe(
        'release/1.x',
      )

      delete process.env['GITHUB_BASE_REF']
      process.env['GITHUB_REF_NAME'] = 'feature/ci'
      process.env['GITHUB_REF_TYPE'] = 'branch'
      vi.resetModules()
      const { getBaseBranch: getBaseBranchFromPush } = await import(
        '../../../../src/utils/git.mts'
      )
      await expect(getBaseBranchFromPush(repoPath)).resolves.toBe('feature/ci')
    } finally {
      for (const [name, value] of previous) {
        if (value === undefined) {
          delete process.env[name]
        } else {
          process.env[name] = value
        }
      }
    }
  })

  it('falls back when the origin URL is valid but cannot identify a repository owner', async () => {
    await spawn(
      'git',
      ['remote', 'add', 'origin', 'https://example.test/repo-only'],
      { cwd: repoPath },
    )
    expect(await getRepoInfo(repoPath)).toBeUndefined()
  })

  it('uses repository identity fallbacks when no origin remote exists', async () => {
    expect(await getRepoInfo(repoPath)).toBeUndefined()
    expect(await getRepoName(repoPath)).toBe('socket-default-repository')
    expect(await getRepoOwner(repoPath)).toBeUndefined()
  })

  it('creates an existing branch idempotently, checks it out, and deletes it', async () => {
    expect(await gitCreateBranch('feature/fix', repoPath)).toBe(true)
    expect(await gitCreateBranch('feature/fix', repoPath)).toBe(true)
    expect(await gitLocalBranchExists('feature/fix', repoPath)).toBe(true)
    expect(await gitCheckoutBranch('feature/fix', repoPath)).toBe(true)
    expect(await gitBranch(repoPath)).toBe('feature/fix')
    expect(await gitCheckoutBranch('feature-branch', repoPath)).toBe(true)
    expect(await gitDeleteBranch('feature/fix', repoPath)).toBe(true)
    expect(await gitLocalBranchExists('feature/fix', repoPath)).toBe(false)
  })

  it('pushes a branch to origin and detects it as a remote branch', async () => {
    const remotePath = mkdtempSync(path.join(tmpdir(), 'socket-git-remote-'))
    try {
      await spawn('git', ['init', '--bare', remotePath])
      await spawn('git', ['remote', 'add', 'origin', remotePath], {
        cwd: repoPath,
      })
      expect(await gitCreateBranch('to-delete', repoPath)).toBe(true)
      expect(await gitPushBranch('to-delete', repoPath)).toBe(true)
      expect(await gitDeleteRemoteBranch('to-delete', repoPath)).toBe(true)
      expect(await gitRemoteBranchExists('to-delete', repoPath)).toBe(false)
      expect(await gitPushBranch('feature-branch', repoPath)).toBe(true)
      expect(await gitRemoteBranchExists('feature-branch', repoPath)).toBe(true)
    } finally {
      rmSync(remotePath, { force: true, recursive: true })
    }
  })

  it('resets tracked edits to the selected revision', async () => {
    writeFileSync(path.join(repoPath, 'README.md'), '# changed\n')
    expect(await gitResetHard('HEAD', repoPath)).toBe(true)
    const readme = await import('node:fs').then(({ readFileSync }) =>
      readFileSync(path.join(repoPath, 'README.md'), 'utf8'),
    )
    expect(readme.replace(/\r\n/g, '\n')).toBe('# test\n')
  })

  it('lists modified and untracked paths relative to the repository root', async () => {
    writeFileSync(path.join(repoPath, 'README.md'), '# changed\n')
    writeFileSync(path.join(repoPath, 'new-file.txt'), 'new\n')

    await expect(gitUnstagedModifiedFiles(repoPath)).resolves.toEqual({
      ok: true,
      data: ['README.md'],
    })
    await expect(gitUntrackedFiles(repoPath)).resolves.toEqual({
      ok: true,
      data: ['new-file.txt'],
    })
  })

  it('returns a Git error result when path listings run outside a repository', async () => {
    await expect(
      gitUnstagedModifiedFiles(path.join(repoPath, 'missing')),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Git Error',
    })
    await expect(
      gitUntrackedFiles(path.join(repoPath, 'missing')),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Git Error',
    })
  })

  it('tolerates missing identity settings and failed writes outside a repository', async ({
    onTestFinished,
  }) => {
    const outside = mkdtempSync(path.join(tmpdir(), 'socket-git-identity-'))
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    vi.stubEnv('GIT_CONFIG_GLOBAL', path.join(outside, 'absent-global-config'))
    onTestFinished(() => {
      vi.unstubAllEnvs()
      rmSync(outside, { recursive: true, force: true })
    })
    await expect(
      gitEnsureIdentity('Fixture', 'fixture@example.invalid', outside),
    ).resolves.toBeUndefined()
  })

  it('ensures identity, commits selected files, and cleans untracked files', async () => {
    writeFileSync(path.join(repoPath, 'README.md'), '# committed\n')
    await gitEnsureIdentity('Another User', 'another@socket.dev', repoPath)
    expect(
      await gitCommit('docs: update readme', ['README.md'], { cwd: repoPath }),
    ).toBe(true)
    expect(await gitCleanFdx(repoPath)).toBe(true)
    await gitResetAndClean('HEAD', repoPath)
    expect(
      (await spawn('git', ['log', '-1', '--format=%s'], { cwd: repoPath }))
        .stdout,
    ).toBe('docs: update readme')
  })

  it('rejects an empty commit file list and reports remote branch deletion failures', async () => {
    expect(await gitCommit('empty commit', [], { cwd: repoPath })).toBe(false)
    expect(await gitDeleteRemoteBranch('missing-branch', repoPath)).toBe(false)
  })

  it('returns false when Git cannot stage a requested path or create an invalid branch', async () => {
    expect(
      await gitCommit('Missing file', ['missing-file.txt'], { cwd: repoPath }),
    ).toBe(false)
    expect(await gitCreateBranch('invalid branch name', repoPath)).toBe(false)
  })

  it('uses the default branch advertised by the origin remote', async () => {
    const remotePath = mkdtempSync(path.join(tmpdir(), 'socket-git-default-'))
    try {
      await spawn('git', [
        'init',
        '--bare',
        '--initial-branch=trunk',
        remotePath,
      ])
      await spawn('git', ['remote', 'add', 'origin', remotePath], {
        cwd: repoPath,
      })
      await spawn('git', ['push', 'origin', 'HEAD:trunk'], { cwd: repoPath })

      expect(await getBaseBranchWithoutCiEnv(repoPath)).toBe('trunk')
    } finally {
      rmSync(remotePath, { force: true, recursive: true })
    }
  })

  it('returns false for branch operations and commits that Git cannot complete', async () => {
    expect(await gitCheckoutBranch('missing-branch', repoPath)).toBe(false)
    expect(await gitDeleteBranch('missing-branch', repoPath)).toBe(false)
    expect(await gitPushBranch('feature-branch', repoPath)).toBe(false)
    expect(await gitPushBranch('missing-branch', repoPath)).toBe(false)
    expect(await gitResetHard('missing-revision', repoPath)).toBe(false)
    expect(
      await gitCommit('No changes to commit', ['README.md'], { cwd: repoPath }),
    ).toBe(false)
    expect(await gitCleanFdx(path.join(repoPath, 'missing-directory'))).toBe(
      false,
    )
  })
})
