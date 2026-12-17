import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockGetBaseBranch = vi.hoisted(() => vi.fn())
const mockGetRepoInfo = vi.hoisted(() => vi.fn())
const mockDebugFn = vi.hoisted(() => vi.fn())
const mockIsDebug = vi.hoisted(() => vi.fn(() => false))
const mockLogger = vi.hoisted(() => ({ warn: vi.fn() }))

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
      repoInfo: gitRepoInfo,
    })
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.stringContaining('pull request creation is disabled'),
    )
    expect(mockGetRepoInfo).toHaveBeenCalledOnce()
  })

  it('compares CI metadata to the selected checkout without querying PRs', async () => {
    setCiCredentials()
    constants.ENV.GITHUB_REPOSITORY = 'git-owner/git-repo'
    const cwd = '/path/to/checkout'

    await expect(getFixEnv(cwd)).resolves.toMatchObject({
      baseBranch: 'main',
      gitEmail: 'bot@example.com',
      gitUser: 'Socket Bot',
      isCi: true,
      repoInfo: gitRepoInfo,
    })
    expect(mockGetBaseBranch).toHaveBeenCalledWith(cwd)
    expect(mockGetRepoInfo).toHaveBeenCalledWith(cwd)
  })

  it('rejects a checkout for a different CI repository', async () => {
    setCiCredentials()
    constants.ENV.GITHUB_REPOSITORY = 'other/repo'
    await expect(getFixEnv()).rejects.toThrow('different origin')
  })

  it('rejects CI pull request mode when the checkout has no origin', async () => {
    setCiCredentials()
    mockGetRepoInfo.mockResolvedValueOnce(undefined)
    await expect(getFixEnv()).rejects.toThrow('needs an origin')
  })

  it('uses the target origin when CI repository metadata is absent', async () => {
    setCiCredentials()
    await expect(getFixEnv()).resolves.toMatchObject({
      isCi: true,
      repoInfo: gitRepoInfo,
    })
  })

  it('reports configured CI credentials in debug mode outside CI', async () => {
    constants.ENV.SOCKET_CLI_GITHUB_TOKEN = 'local-token'
    mockIsDebug.mockReturnValue(true)

    await expect(getFixEnv()).resolves.toMatchObject({
      isCi: false,
      repoInfo: gitRepoInfo,
    })
    expect(mockDebugFn).toHaveBeenCalledWith(
      'notice',
      expect.stringContaining('fixEnv.isCi is false'),
    )
  })
})
