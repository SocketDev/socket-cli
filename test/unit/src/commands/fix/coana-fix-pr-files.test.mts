import { promises as fs } from 'node:fs'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { cleanupStaleBranch } from '../../../../../src/commands/fix/branch-cleanup.mts'
import { coanaFix } from '../../../../../src/commands/fix/coana-fix.mts'
import { logger } from '../../../../../src/utils/logger.mts'

import type { FixConfig } from '../../../../../src/commands/fix/types.mts'

const mockSpawnCoana = vi.hoisted(() => vi.fn())
const mockSetupSdk = vi.hoisted(() => vi.fn())
const mockFetchSupportedScanFileNames = vi.hoisted(() => vi.fn())
const mockGetPackageFilesForScan = vi.hoisted(() => vi.fn())
const mockHandleApiCall = vi.hoisted(() => vi.fn())
const mockGetFixEnv = vi.hoisted(() => vi.fn())
const mockGetSocketFixPrs = vi.hoisted(() => vi.fn())
const mockFetchGhsaDetails = vi.hoisted(() => vi.fn())
const mockGitUnstagedModifiedFiles = vi.hoisted(() => vi.fn())
const mockGitUntrackedFiles = vi.hoisted(() => vi.fn())
const mockGitCommit = vi.hoisted(() => vi.fn())
const mockGitCheckoutBranch = vi.hoisted(() => vi.fn())
const mockGitCreateBranch = vi.hoisted(() => vi.fn())
const mockGitDeleteBranch = vi.hoisted(() => vi.fn())
const mockGitPushBranch = vi.hoisted(() => vi.fn())
const mockGitRemoteBranchExists = vi.hoisted(() => vi.fn())
const mockGitResetAndClean = vi.hoisted(() => vi.fn())
const mockOpenSocketFixPr = vi.hoisted(() => vi.fn())
const mockEnablePrAutoMerge = vi.hoisted(() => vi.fn())
const mockCleanupSuccessfulPrLocalBranch = vi.hoisted(() => vi.fn())
const mockCleanupFailedPrBranches = vi.hoisted(() => vi.fn())
const mockCleanupErrorBranches = vi.hoisted(() => vi.fn())

vi.mock('../../../../../src/utils/coana/release.mts', () => ({
  spawnCoana: mockSpawnCoana,
}))

vi.mock('../../../../../src/utils/sdk.mts', () => ({
  setupSdk: mockSetupSdk,
}))

vi.mock(
  '../../../../../src/commands/scan/fetch-supported-scan-file-names.mts',
  () => ({
    fetchSupportedScanFileNames: mockFetchSupportedScanFileNames,
  }),
)

vi.mock('../../../../../src/utils/path-resolve.mts', () => ({
  getPackageFilesForScan: mockGetPackageFilesForScan,
}))

vi.mock('../../../../../src/utils/api.mts', () => ({
  handleApiCall: mockHandleApiCall,
}))

vi.mock('../../../../../src/commands/fix/env-helpers.mts', () => ({
  checkCiEnvVars: vi.fn(() => ({ missing: [], present: [] })),
  getCiEnvInstructions: vi.fn(() => 'Set CI env vars'),
  getFixEnv: mockGetFixEnv,
}))

vi.mock('../../../../../src/commands/fix/pull-request.mts', () => ({
  getSocketFixPrs: mockGetSocketFixPrs,
  openSocketFixPr: mockOpenSocketFixPr,
}))

vi.mock('../../../../../src/utils/github.mts', () => ({
  enablePrAutoMerge: mockEnablePrAutoMerge,
  fetchGhsaDetails: mockFetchGhsaDetails,
  setGitRemoteGithubRepoUrl: vi.fn(),
}))

vi.mock('../../../../../src/utils/git.mts', () => ({
  gitCheckoutBranch: mockGitCheckoutBranch,
  gitCommit: mockGitCommit,
  gitCreateBranch: mockGitCreateBranch,
  gitDeleteBranch: mockGitDeleteBranch,
  gitPushBranch: mockGitPushBranch,
  gitRemoteBranchExists: mockGitRemoteBranchExists,
  gitResetAndClean: mockGitResetAndClean,
  gitUnstagedModifiedFiles: mockGitUnstagedModifiedFiles,
  gitUntrackedFiles: mockGitUntrackedFiles,
}))

vi.mock('../../../../../src/commands/fix/branch-cleanup.mts', () => ({
  cleanupErrorBranches: mockCleanupErrorBranches,
  cleanupFailedPrBranches: mockCleanupFailedPrBranches,
  cleanupStaleBranch: vi.fn(() => Promise.resolve(true)),
  cleanupSuccessfulPrLocalBranch: mockCleanupSuccessfulPrLocalBranch,
}))

type Worktree = { modified: string[]; untracked: string[] }

function committedFiles(): string[] {
  expect(mockGitCommit).toHaveBeenCalledTimes(1)
  return mockGitCommit.mock.calls[0]![1] as string[]
}

describe('socket fix PR mode commits', () => {
  const baseConfig: FixConfig = {
    all: false,
    allowOverrides: false,
    applyFixes: true,
    autopilot: false,
    coanaVersion: undefined,
    cwd: '/test/cwd',
    debug: false,
    disableExternalToolChecks: false,
    disableMajorUpdates: false,
    ecosystems: [],
    exclude: [],
    excludePaths: [],
    ghsas: ['GHSA-f8q6-p94x-37v3'],
    include: [],
    minSatisfying: false,
    minimumReleaseAge: '',
    orgSlug: 'test-org',
    outputFile: '',
    packageManagers: [],
    prCheck: true,
    prLimit: 10,
    rangeStyle: 'preserve',
    showAffectedDirectDependencies: false,
    silence: true,
    spinner: undefined,
    unknownFlags: [],
  }

  let worktree: Worktree

  function applyFix(
    changes: Worktree,
    modifiedFiles: string[] | undefined,
  ): void {
    mockSpawnCoana.mockImplementation(async (args: string[]) => {
      worktree = {
        modified: [...new Set([...worktree.modified, ...changes.modified])],
        untracked: [...new Set([...worktree.untracked, ...changes.untracked])],
      }
      await fs.writeFile(
        args[args.indexOf('--output-file') + 1]!,
        JSON.stringify({ type: 'applied-fixes', fixes: {}, modifiedFiles }),
      )
      return { ok: true, data: '' }
    })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    worktree = { modified: [], untracked: [] }
    mockSetupSdk.mockResolvedValue({
      ok: true,
      data: { uploadManifestFiles: vi.fn() },
    })
    mockFetchSupportedScanFileNames.mockResolvedValue({ ok: true, data: {} })
    mockGetPackageFilesForScan.mockResolvedValue([
      '/test/cwd/package.json',
      '/test/cwd/package-lock.json',
      '/test/cwd/pnpm-lock.yaml',
    ])
    mockHandleApiCall.mockResolvedValue({ ok: true, data: { tarHash: 'hash' } })
    mockGetFixEnv.mockResolvedValue({
      baseBranch: 'main',
      githubToken: 'test-token',
      gitEmail: 'test@example.com',
      gitUser: 'test-user',
      isCi: true,
      repoInfo: { defaultBranch: 'main', owner: 'o', repo: 'r' },
    })
    mockGetSocketFixPrs.mockResolvedValue([])
    mockFetchGhsaDetails.mockResolvedValue(new Map())
    mockGitUnstagedModifiedFiles.mockImplementation(async () => ({
      ok: true,
      data: worktree.modified,
    }))
    mockGitUntrackedFiles.mockImplementation(async () => ({
      ok: true,
      data: worktree.untracked,
    }))
    mockGitCommit.mockResolvedValue(true)
    mockGitCheckoutBranch.mockResolvedValue(true)
    mockGitCreateBranch.mockResolvedValue(true)
    mockGitDeleteBranch.mockResolvedValue(true)
    mockGitPushBranch.mockResolvedValue(true)
    mockGitRemoteBranchExists.mockResolvedValue(false)
    mockGitResetAndClean.mockResolvedValue(true)
  })

  it.each(['package-lock.json', 'pnpm-lock.yaml'])(
    'commits a transitive override bump coana leaves out of modifiedFiles (%s)',
    async lockfile => {
      applyFix({ modified: ['package.json', lockfile], untracked: [] }, [
        lockfile,
      ])

      await coanaFix(baseConfig)

      expect(committedFiles()).toEqual(['package.json', lockfile])
    },
  )

  it('commits changed tracked files when coana reports no modifiedFiles', async () => {
    applyFix(
      {
        modified: ['app/build.gradle', 'gradle/versions.gradle'],
        untracked: [],
      },
      undefined,
    )

    await coanaFix(baseConfig)

    expect(committedFiles()).toEqual([
      'app/build.gradle',
      'gradle/versions.gradle',
    ])
  })

  it('leaves out files that were dirty before the fix unless coana reports them', async () => {
    worktree = {
      modified: ['README.md', 'package-lock.json'],
      untracked: ['notes.txt', 'app/.socket.facts.json'],
    }
    applyFix({ modified: ['package.json'], untracked: [] }, [
      'package-lock.json',
    ])

    await coanaFix(baseConfig)

    expect(committedFiles()).toEqual(['package-lock.json', 'package.json'])
  })

  it('commits new files only when coana reports them or they are manifests', async () => {
    applyFix(
      {
        modified: ['build.sbt'],
        untracked: [
          'project/SocketDependencyOverrides.scala',
          'sub/package-lock.json',
          'target/classes/App.class',
        ],
      },
      ['build.sbt', 'project/SocketDependencyOverrides.scala'],
    )

    await coanaFix(baseConfig)

    expect(committedFiles()).toEqual([
      'build.sbt',
      'project/SocketDependencyOverrides.scala',
      'sub/package-lock.json',
    ])
  })

  it('skips the fix when it changes nothing', async () => {
    worktree = { modified: ['package.json'], untracked: [] }
    applyFix({ modified: [], untracked: [] }, [])

    await coanaFix(baseConfig)

    expect(mockGitCommit).not.toHaveBeenCalled()
  })

  it('returns created PR details, enables auto-merge, and removes its local branch', async () => {
    applyFix({ modified: ['app/build.gradle'], untracked: [] }, [
      'app/build.gradle',
    ])
    mockOpenSocketFixPr.mockResolvedValue({
      ok: true,
      pr: {
        data: {
          number: 17,
          html_url: 'https://github.com/owner/repo/pull/17',
        },
      },
    })
    mockEnablePrAutoMerge.mockResolvedValue({ enabled: true })

    const result = await coanaFix({
      ...baseConfig,
      autopilot: true,
      ghsas: ['GHSA-f8q6-p94x-37v3'],
    })

    expect(result).toMatchObject({
      ok: true,
      data: {
        fixedAll: true,
        ghsaDetails: [
          {
            type: 'applied-fixes',
            pullRequestLink: 'https://github.com/owner/repo/pull/17',
            pullRequestNumber: 17,
          },
        ],
      },
    })
    expect(mockOpenSocketFixPr).toHaveBeenCalledWith(
      'o',
      'r',
      expect.any(String),
      ['GHSA-f8q6-p94x-37v3'],
      expect.objectContaining({ baseBranch: 'main' }),
    )
    expect(mockEnablePrAutoMerge).toHaveBeenCalledWith({
      number: 17,
      html_url: 'https://github.com/owner/repo/pull/17',
    })
    expect(mockCleanupSuccessfulPrLocalBranch).toHaveBeenCalledOnce()
  })

  it('does not start branch operations when CI PR mode has no GitHub token', async () => {
    applyFix({ modified: ['app/build.gradle'], untracked: [] }, [
      'app/build.gradle',
    ])
    mockGetFixEnv.mockResolvedValueOnce({
      baseBranch: 'main',
      githubToken: undefined,
      gitEmail: 'test@example.com',
      gitUser: 'test-user',
      isCi: true,
      repoInfo: { defaultBranch: 'main', owner: 'o', repo: 'r' },
    })

    const result = await coanaFix(baseConfig)

    expect(result).toMatchObject({ ok: true, data: { fixedAll: true } })
    expect(mockGitCreateBranch).not.toHaveBeenCalled()
    expect(mockOpenSocketFixPr).not.toHaveBeenCalled()
  })

  it('resets the worktree and removes the local branch when pushing the fix fails', async () => {
    applyFix({ modified: ['app/build.gradle'], untracked: [] }, [
      'app/build.gradle',
    ])
    mockGitPushBranch.mockResolvedValueOnce(false)

    const warn = vi.spyOn(logger, 'warn')
    try {
      await coanaFix({ ...baseConfig, silence: false })
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Push failed'))
    } finally {
      warn.mockRestore()
    }

    expect(mockGitResetAndClean).toHaveBeenCalledWith('main', baseConfig.cwd)
    expect(mockGitCheckoutBranch).toHaveBeenCalledWith('main', baseConfig.cwd)
    expect(mockGitDeleteBranch).toHaveBeenCalledOnce()
    expect(mockOpenSocketFixPr).not.toHaveBeenCalled()
  })

  it('keeps the per-advisory PR check if the initial open PR count is unavailable', async () => {
    applyFix({ modified: ['package.json'], untracked: [] }, ['package.json'])
    mockGetSocketFixPrs
      .mockRejectedValueOnce(new Error('count unavailable'))
      .mockResolvedValueOnce([{ number: 17 }])
    await coanaFix(baseConfig)
    expect(mockSpawnCoana).toHaveBeenCalledOnce()
    expect(mockGitCreateBranch).not.toHaveBeenCalled()
    expect(mockOpenSocketFixPr).not.toHaveBeenCalled()
  })

  it('leaves a stale branch alone if cleanup declines the fix', async () => {
    applyFix({ modified: ['package.json'], untracked: [] }, ['package.json'])
    mockGitRemoteBranchExists.mockResolvedValueOnce(true)
    vi.mocked(cleanupStaleBranch).mockResolvedValueOnce(false)
    await coanaFix(baseConfig)
    expect(cleanupStaleBranch).toHaveBeenCalledOnce()
    expect(mockGitPushBranch).not.toHaveBeenCalled()
  })

  it('cleans the pushed branch when GitHub rejects a PR for validation errors', async () => {
    applyFix({ modified: ['app/build.gradle'], untracked: [] }, [
      'app/build.gradle',
    ])
    mockOpenSocketFixPr.mockResolvedValueOnce({
      ok: false,
      reason: 'validation_error',
      error: new Error('validation failed'),
      details: 'No commits between branches',
    })

    await coanaFix(baseConfig)

    expect(mockCleanupFailedPrBranches).toHaveBeenCalledOnce()
    expect(mockGitResetAndClean).toHaveBeenCalledWith('main', baseConfig.cwd)
    expect(mockGitCheckoutBranch).toHaveBeenCalledWith('main', baseConfig.cwd)
  })

  it('runs error cleanup when opening a PR throws after the branch is pushed', async () => {
    applyFix({ modified: ['app/build.gradle'], untracked: [] }, [
      'app/build.gradle',
    ])
    mockGitRemoteBranchExists
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
    mockOpenSocketFixPr.mockRejectedValueOnce(new Error('network broke'))

    await coanaFix(baseConfig)

    expect(mockCleanupErrorBranches).toHaveBeenCalledOnce()
    expect(mockCleanupErrorBranches).toHaveBeenCalledWith(
      expect.any(String),
      baseConfig.cwd,
      true,
    )
    expect(mockGitResetAndClean).toHaveBeenCalledWith('main', baseConfig.cwd)
  })
})
