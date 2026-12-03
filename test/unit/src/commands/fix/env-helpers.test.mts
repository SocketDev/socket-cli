import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockGetSocketFixPrs = vi.hoisted(() => vi.fn())
const mockGetBaseBranch = vi.hoisted(() => vi.fn())
const mockGetRepoInfo = vi.hoisted(() => vi.fn())
const mockDebugFn = vi.hoisted(() => vi.fn())
const mockIsDebug = vi.hoisted(() => vi.fn(() => false))
const mockLogger = vi.hoisted(() => ({ warn: vi.fn() }))

vi.mock('../../../../../src/commands/fix/pull-request.mts', () => ({
  getSocketFixPrs: mockGetSocketFixPrs,
}))
vi.mock('../../../../../src/utils/git.mts', () => ({
  getBaseBranch: mockGetBaseBranch,
  getRepoInfo: mockGetRepoInfo,
}))
vi.mock('../../../../../src/utils/debug.mts', () => ({
  debugFn: mockDebugFn,
  isDebug: mockIsDebug,
}))
vi.mock('../../../../../src/utils/logger.mts', () => ({ logger: mockLogger }))
vi.mock('../../../../../src/constants.mts', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../../../../../src/constants.mts')>()
  return {
    ...actual,
    default: {
      ...actual.default,
      ENV: { ...actual.default.ENV },
    },
  }
})

import {
  checkCiEnvVars,
  getCiEnvInstructions,
  getFixEnv,
} from '../../../../../src/commands/fix/env-helpers.mts'
import constants from '../../../../../src/constants.mts'

const gitRepoInfo = { owner: 'git-owner', repo: 'git-repo' }
const fixPrs = [{ number: 42, title: 'Update dependency' }] as never[]

function setCiCredentials(): void {
  constants.ENV.CI = true
  constants.ENV.SOCKET_CLI_GIT_USER_EMAIL = 'bot@example.com'
  constants.ENV.SOCKET_CLI_GIT_USER_NAME = 'Socket Bot'
  constants.ENV.SOCKET_CLI_GITHUB_TOKEN = 'github-token'
}

beforeEach(() => {
  vi.clearAllMocks()
  constants.ENV.CI = false
  constants.ENV.GITHUB_REPOSITORY = ''
  constants.ENV.SOCKET_CLI_GIT_USER_EMAIL = ''
  constants.ENV.SOCKET_CLI_GIT_USER_NAME = ''
  constants.ENV.SOCKET_CLI_GITHUB_TOKEN = ''
  mockGetBaseBranch.mockResolvedValue('main')
  mockGetRepoInfo.mockResolvedValue(gitRepoInfo)
  mockGetSocketFixPrs.mockResolvedValue(fixPrs)
})

describe('CI environment configuration', () => {
  it('lists every missing credential and accepts the GitHub token alias', () => {
    expect(checkCiEnvVars()).toEqual({
      missing: [
        'CI',
        'SOCKET_CLI_GIT_USER_EMAIL',
        'SOCKET_CLI_GIT_USER_NAME',
        'SOCKET_CLI_GITHUB_TOKEN (or GITHUB_TOKEN)',
      ],
      present: [],
    })

    constants.ENV.SOCKET_CLI_GITHUB_TOKEN = 'github-token-alias'
    expect(checkCiEnvVars()).toMatchObject({
      missing: ['CI', 'SOCKET_CLI_GIT_USER_EMAIL', 'SOCKET_CLI_GIT_USER_NAME'],
      present: expect.arrayContaining(['SOCKET_CLI_GITHUB_TOKEN']),
    })
    constants.ENV.GITHUB_TOKEN = ''

    constants.ENV.CI = true
    constants.ENV.SOCKET_CLI_GIT_USER_EMAIL = 'bot@example.com'
    constants.ENV.SOCKET_CLI_GIT_USER_NAME = 'Socket Bot'
    constants.ENV.SOCKET_CLI_GITHUB_TOKEN = 'github-token'

    expect(checkCiEnvVars()).toEqual({
      missing: [],
      present: [
        'CI',
        'SOCKET_CLI_GIT_USER_EMAIL',
        'SOCKET_CLI_GIT_USER_NAME',
        'SOCKET_CLI_GITHUB_TOKEN',
      ],
    })
  })

  it('provides the required CI setup instructions', () => {
    expect(getCiEnvInstructions()).toContain('CI=1')
    expect(getCiEnvInstructions()).toContain(
      'SOCKET_CLI_GITHUB_TOKEN=<your-github-token>',
    )
    expect(getCiEnvInstructions()).toContain(
      'SOCKET_CLI_GIT_USER_NAME=<git-username>',
    )
    expect(getCiEnvInstructions()).toContain(
      'SOCKET_CLI_GIT_USER_EMAIL=<git-email>',
    )
  })

  it('warns and falls back to Git metadata when CI credentials are incomplete', async () => {
    constants.ENV.CI = true
    constants.ENV.SOCKET_CLI_GIT_USER_NAME = 'Socket Bot'

    await expect(getFixEnv()).resolves.toMatchObject({
      baseBranch: 'main',
      isCi: false,
      prs: [],
      repoInfo: gitRepoInfo,
    })
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.stringContaining('pull request creation is disabled'),
    )
    expect(mockGetRepoInfo).toHaveBeenCalledOnce()
    expect(mockGetSocketFixPrs).not.toHaveBeenCalled()
  })

  it('uses the CI repository and fetches fix PRs for the configured author', async () => {
    setCiCredentials()
    constants.ENV.GITHUB_REPOSITORY = 'socketdev/socket-cli'

    await expect(getFixEnv()).resolves.toMatchObject({
      baseBranch: 'main',
      gitEmail: 'bot@example.com',
      gitUser: 'Socket Bot',
      githubToken: 'github-token',
      isCi: true,
      prs: fixPrs,
      repoInfo: { owner: 'socketdev', repo: 'socket-cli' },
    })
    expect(mockGetRepoInfo).not.toHaveBeenCalled()
    expect(mockGetSocketFixPrs).toHaveBeenCalledWith(
      'socketdev',
      'socket-cli',
      {
        author: 'Socket Bot',
        states: 'all',
      },
    )
  })

  it('logs when CI repository metadata is absent before using the Git remote', async () => {
    setCiCredentials()

    await expect(getFixEnv()).resolves.toMatchObject({
      isCi: true,
      repoInfo: gitRepoInfo,
      prs: fixPrs,
    })
    expect(mockDebugFn).toHaveBeenCalledWith(
      'notice',
      'miss: GITHUB_REPOSITORY env var',
    )
    expect(mockGetRepoInfo).toHaveBeenCalledOnce()
  })

  it('falls back to the Git remote when CI repository metadata is malformed', async () => {
    setCiCredentials()
    constants.ENV.GITHUB_REPOSITORY = 'missing-owner-separator'

    await expect(getFixEnv()).resolves.toMatchObject({
      isCi: true,
      repoInfo: gitRepoInfo,
      prs: fixPrs,
    })
    expect(mockGetRepoInfo).toHaveBeenCalledOnce()
    expect(mockDebugFn).toHaveBeenCalledWith(
      'notice',
      'falling back to `git remote get-url origin`',
    )
    expect(mockGetSocketFixPrs).toHaveBeenCalledWith('git-owner', 'git-repo', {
      author: 'Socket Bot',
      states: 'all',
    })
  })

  it('reports configured CI credentials in debug mode outside CI', async () => {
    constants.ENV.SOCKET_CLI_GITHUB_TOKEN = 'local-token'
    mockIsDebug.mockReturnValue(true)

    await expect(getFixEnv()).resolves.toMatchObject({
      isCi: false,
      repoInfo: gitRepoInfo,
      prs: [],
    })
    expect(mockDebugFn).toHaveBeenCalledWith(
      'notice',
      expect.stringContaining('fixEnv.isCi is false'),
    )
  })
})
