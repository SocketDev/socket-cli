import { promises as fs } from 'node:fs'

import { beforeEach, describe, expect, it, vi } from 'vitest'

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
const mockOpenSocketFixPr = vi.hoisted(() => vi.fn())
const mockEnablePrAutoMerge = vi.hoisted(() => vi.fn())

const mockPushFixBranch = vi.hoisted(() => vi.fn())
const mockReadFixRemoteBranch = vi.hoisted(() => vi.fn())

vi.mock('../../../../../src/commands/fix/checkout.mts', () => ({
  createFixRemote: vi.fn(() => ({ env: {}, url: 'https://github.test/o/r' })),
  pushFixBranch: mockPushFixBranch,
  readFixRemoteBranch: mockReadFixRemoteBranch,
  resetFixCheckout: vi.fn(),
  withFixCheckout: async (
    cwd: string,
    run: (checkout: { cwd: string; revision: string; root: string }) => unknown,
  ) => await run({ cwd, revision: 'revision', root: cwd }),
}))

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
}))

vi.mock('../../../../../src/utils/git.mts', () => ({
  gitCommit: mockGitCommit,
  gitUnstagedModifiedFiles: mockGitUnstagedModifiedFiles,
  gitUntrackedFiles: mockGitUntrackedFiles,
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
    partial = false,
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
      return partial
        ? {
            ok: false,
            data: { code: 5 },
            message: 'Some fixes were not applied',
          }
        : { ok: true, data: '' }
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
    mockPushFixBranch.mockResolvedValue(undefined)
    mockReadFixRemoteBranch.mockResolvedValue(undefined)
    mockOpenSocketFixPr.mockResolvedValue({
      ok: true,
      pr: { data: { number: 17, html_url: 'https://github.test/o/r/pull/17' } },
    })
  })

  it('reports a partial fix as incomplete when it opened a pull request', async () => {
    applyFix(
      { modified: ['package-lock.json'], untracked: [] },
      ['package-lock.json'],
      true,
    )

    const warn = vi.spyOn(logger, 'warn').mockReturnValue(logger)
    try {
      const result = await coanaFix({ ...baseConfig, silence: false })

      expect(result.ok).toBe(true)
      expect(result.data?.fixedAll).toBe(false)
      expect(mockOpenSocketFixPr).toHaveBeenCalledOnce()
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('Some computed fixes were not applied'),
      )
    } finally {
      warn.mockRestore()
    }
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

  it('returns created PR details and enables auto-merge', async () => {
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
    expect(mockPushFixBranch).toHaveBeenCalledOnce()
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

    expect(result).toMatchObject({ ok: false })
    expect(mockPushFixBranch).not.toHaveBeenCalled()
    expect(mockOpenSocketFixPr).not.toHaveBeenCalled()
  })

  it('stops before inspecting branches when CI does not allow preview mode', async () => {
    expect(await coanaFix({ ...baseConfig, applyFixes: false })).toMatchObject({
      ok: false,
      message: '--no-apply-fixes is only available in local mode.',
    })
    expect(mockReadFixRemoteBranch).not.toHaveBeenCalled()
    expect(mockSpawnCoana).not.toHaveBeenCalled()
  })

  it('reports an invalid CI configuration before any GitHub request', async () => {
    mockGetFixEnv.mockRejectedValueOnce(
      new Error('Could not determine the default branch'),
    )
    expect(await coanaFix(baseConfig)).toMatchObject({
      ok: false,
      message: 'Could not determine the default branch',
    })
    expect(mockGetSocketFixPrs).not.toHaveBeenCalled()
  })

  it('returns an empty result without creating pull requests when there are no advisories to fix', async () => {
    mockSpawnCoana.mockImplementationOnce(async (args: string[]) => {
      expect(args[0]).toBe('find-vulnerabilities')
      await fs.writeFile(
        args[args.indexOf('--output-file') + 1]!,
        JSON.stringify({ ghsaIds: [], artifactCount: 1 }),
      )
      return { ok: true, data: '' }
    })

    expect(await coanaFix({ ...baseConfig, all: true, ghsas: [] })).toEqual({
      ok: true,
      data: { fixedAll: false, ghsaDetails: [] },
    })
    expect(mockFetchGhsaDetails).not.toHaveBeenCalled()
    expect(mockGitCommit).not.toHaveBeenCalled()
    expect(mockOpenSocketFixPr).not.toHaveBeenCalled()
  })

  it('stops before applying fixes when Git cannot list the checkout changes', async () => {
    mockGitUnstagedModifiedFiles.mockResolvedValueOnce({ ok: false })
    expect(await coanaFix(baseConfig)).toMatchObject({
      ok: false,
      cause: expect.stringContaining('Could not read the changes'),
    })
    expect(mockSpawnCoana).not.toHaveBeenCalled()
    expect(mockPushFixBranch).not.toHaveBeenCalled()
  })

  it('does not push an uncommitted fix when the local commit fails', async () => {
    applyFix({ modified: ['package-lock.json'], untracked: [] }, [
      'package-lock.json',
    ])
    mockGitCommit.mockResolvedValueOnce(false)
    expect(await coanaFix(baseConfig)).toMatchObject({
      ok: false,
      cause: expect.stringContaining('Could not commit the changes'),
    })
    expect(mockPushFixBranch).not.toHaveBeenCalled()
    expect(mockOpenSocketFixPr).not.toHaveBeenCalled()
  })

  it('accepts a concurrent PR without attempting to create another', async () => {
    applyFix({ modified: ['package-lock.json'], untracked: [] }, [
      'package-lock.json',
    ])
    mockOpenSocketFixPr.mockResolvedValueOnce({
      ok: false,
      reason: 'already_exists',
    })
    expect(await coanaFix({ ...baseConfig, silence: false })).toMatchObject({
      ok: true,
      data: { fixedAll: false, ghsaDetails: [] },
    })
    expect(mockOpenSocketFixPr).toHaveBeenCalledOnce()
    expect(mockEnablePrAutoMerge).not.toHaveBeenCalled()
  })

  it('returns a failure when pushing the fix fails', async () => {
    applyFix({ modified: ['app/build.gradle'], untracked: [] }, [
      'app/build.gradle',
    ])
    mockPushFixBranch.mockRejectedValueOnce(new Error('push failed'))

    expect(await coanaFix(baseConfig)).toMatchObject({
      ok: false,
      cause: expect.stringContaining('push failed'),
    })
    expect(mockOpenSocketFixPr).not.toHaveBeenCalled()
  })

  it('stops before a fix when the open PR count is unavailable', async () => {
    mockGetSocketFixPrs.mockRejectedValueOnce(new Error('count unavailable'))
    expect(await coanaFix(baseConfig)).toMatchObject({
      ok: false,
      message: expect.stringContaining('Could not count'),
    })
    expect(mockSpawnCoana).not.toHaveBeenCalled()
    expect(mockPushFixBranch).not.toHaveBeenCalled()
  })

  it('leaves an existing branch alone when its PR status is unavailable', async () => {
    mockReadFixRemoteBranch.mockResolvedValueOnce('current')
    mockGetSocketFixPrs
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('lookup unavailable'))

    expect(await coanaFix(baseConfig)).toMatchObject({
      ok: false,
      cause: expect.stringContaining('lookup unavailable'),
    })
    expect(mockSpawnCoana).not.toHaveBeenCalled()
    expect(mockPushFixBranch).not.toHaveBeenCalled()
  })

  it('leaves an existing branch alone when a PR opens during the fix', async () => {
    mockReadFixRemoteBranch.mockResolvedValueOnce('current')
    mockGetSocketFixPrs
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ number: 21 }])
    applyFix({ modified: ['app/build.gradle'], untracked: [] }, [
      'app/build.gradle',
    ])

    const info = vi.spyOn(logger, 'info').mockReturnValue(logger)
    try {
      expect(await coanaFix({ ...baseConfig, silence: false })).toMatchObject({
        ok: true,
      })
      expect(info).toHaveBeenCalledWith(
        expect.stringContaining('PR #21 already exists'),
      )
    } finally {
      info.mockRestore()
    }
    expect(mockGitCommit).toHaveBeenCalledOnce()
    expect(mockPushFixBranch).not.toHaveBeenCalled()
    expect(mockOpenSocketFixPr).not.toHaveBeenCalled()
  })

  it('returns an error when a PR attempt fails after pushing', async () => {
    applyFix({ modified: ['app/build.gradle'], untracked: [] }, [
      'app/build.gradle',
    ])
    mockOpenSocketFixPr.mockRejectedValueOnce(new Error('network unavailable'))

    expect(await coanaFix(baseConfig)).toMatchObject({
      ok: false,
      cause: expect.stringContaining('network unavailable'),
    })
    expect(mockPushFixBranch).toHaveBeenCalledOnce()
    expect(mockReadFixRemoteBranch).toHaveBeenCalledOnce()
  })
})
