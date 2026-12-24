import { afterEach, describe, expect, it, vi } from 'vitest'

import { attemptLogout } from '../../../../../src/commands/logout/attempt-logout.mts'

const mockIsConfigFromFlag = vi.hoisted(() => vi.fn(() => true))
const mockLogoutOAuth = vi.hoisted(() => vi.fn())
const mockApplyLogout = vi.hoisted(() => vi.fn())
const mockLogger = vi.hoisted(() => ({
  fail: vi.fn(),
  log: vi.fn(),
  success: vi.fn(),
  warn: vi.fn(),
}))

vi.mock('../../../../../src/utils/logger.mts', () => ({ logger: mockLogger }))
vi.mock('../../../../../src/constants.mts', () => ({
  default: {
    ENV: { SOCKET_CLI_API_TOKEN: '' },
    socketAppDataPath: '/tmp/socket-cli-logout-test',
  },
}))
vi.mock('../../../../../src/utils/config.mts', () => ({
  getSavedTokenSource: () => undefined,
  isConfigFromFlag: mockIsConfigFromFlag,
}))
vi.mock('../../../../../src/utils/errors.mts', () => ({
  errorMessage: (error: unknown) =>
    error instanceof Error ? error.message : 'Unknown error',
}))
vi.mock('../../../../../src/utils/oauth.mts', () => ({
  logoutOAuth: mockLogoutOAuth,
}))
vi.mock('../../../../../src/commands/logout/apply-logout.mts', () => ({
  applyLogout: mockApplyLogout,
}))
vi.mock('../../../../../src/utils/sdk.mts', () => ({
  getDefaultProxyUrl: () => undefined,
}))

describe('attemptLogout', () => {
  const originalExitCode = process.exitCode

  afterEach(() => {
    process.exitCode = originalExitCode
    vi.clearAllMocks()
    mockIsConfigFromFlag.mockReturnValue(true)
  })

  it('does not revoke persisted OAuth credentials with a config override', async () => {
    await attemptLogout()

    expect(mockLogoutOAuth).not.toHaveBeenCalled()
    expect(mockApplyLogout).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(1)
    expect(mockLogger.success).not.toHaveBeenCalled()
    expect(mockLogger.warn).toHaveBeenCalledWith(
      'Remove the config override and run `socket logout` again.',
    )
  })

  it('clears config before a lock failure without claiming sign-out succeeded', async () => {
    mockIsConfigFromFlag.mockReturnValue(false)
    mockLogoutOAuth.mockRejectedValueOnce(new Error('sign-in lock is busy'))

    await attemptLogout()

    expect(mockApplyLogout).toHaveBeenCalledBefore(mockLogoutOAuth)
    expect(process.exitCode).toBe(1)
    expect(mockLogger.fail).toHaveBeenCalledWith(
      'Could not finish signing out.',
    )
    expect(mockLogger.warn).toHaveBeenCalledWith('sign-in lock is busy')
    expect(mockLogger.success).not.toHaveBeenCalled()
  })

  it('completes local logout when remote revocation returns a warning', async () => {
    mockIsConfigFromFlag.mockReturnValue(false)
    mockLogoutOAuth.mockResolvedValueOnce({
      revoked: false,
      warning: 'Remote session revocation was not confirmed.',
    })

    await attemptLogout()

    expect(mockApplyLogout).toHaveBeenCalledOnce()
    expect(mockLogger.success).toHaveBeenCalledWith('Successfully logged out')
    expect(mockLogger.warn).toHaveBeenCalledWith(
      'Local sign-out completed. Remote session revocation was not confirmed.',
    )
    expect(process.exitCode).toBe(originalExitCode)
    expect(mockLogger.fail).not.toHaveBeenCalled()
  })

  it('does not report success when local config cleanup throws', async () => {
    mockIsConfigFromFlag.mockReturnValue(false)
    mockApplyLogout.mockImplementationOnce(() => {
      throw new Error('config write failed')
    })

    await attemptLogout()

    expect(process.exitCode).toBe(1)
    expect(mockLogger.fail).toHaveBeenCalledWith(
      'Could not finish signing out.',
    )
    expect(mockLogoutOAuth).not.toHaveBeenCalled()
    expect(mockLogger.warn).toHaveBeenCalledWith('config write failed')
    expect(mockLogger.success).not.toHaveBeenCalled()
  })
})
