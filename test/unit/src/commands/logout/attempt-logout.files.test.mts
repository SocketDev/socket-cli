import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import nock from 'nock'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mockAppDataPath = vi.hoisted(() => ({ value: '' }))
const mockLogger = vi.hoisted(() => ({
  fail: vi.fn(),
  log: vi.fn(),
  success: vi.fn(),
  warn: vi.fn(),
}))
const tokenOverride = vi.hoisted(() => ({ value: '' }))
const mockRemoveKeychainToken = vi.hoisted(() => vi.fn())
const mockProxyUrl = vi.hoisted(() => vi.fn(() => undefined))

vi.mock('../../../../../src/constants.mts', async importOriginal => {
  const original =
    await importOriginal<typeof import('../../../../../src/constants.mts')>()
  return {
    ...original,
    default: new Proxy(original.default, {
      get(target, key, receiver) {
        if (key === 'socketAppDataPath') {
          return mockAppDataPath.value
        }
        if (key === 'ENV') {
          return {
            ...Reflect.get(target, key, receiver),
            SOCKET_CLI_API_TOKEN: tokenOverride.value,
          }
        }
        return Reflect.get(target, key, receiver)
      },
    }),
  }
})
vi.mock('../../../../../src/utils/logger.mts', () => ({ logger: mockLogger }))
vi.mock('../../../../../src/utils/token-store.mts', () => ({
  removeKeychainToken: mockRemoveKeychainToken,
}))
vi.mock('../../../../../src/utils/sdk.mts', () => ({
  getDefaultProxyUrl: mockProxyUrl,
}))

import { attemptLogout } from '../../../../../src/commands/logout/attempt-logout.mts'
import { resetConfigForTesting } from '../../../../../src/utils/config.mts'

let appDataPath: string | undefined

afterEach(() => {
  resetConfigForTesting()
  if (appDataPath) {
    rmSync(appDataPath, { recursive: true, force: true })
    appDataPath = undefined
  }
  mockAppDataPath.value = ''
  tokenOverride.value = ''
  vi.clearAllMocks()
  mockRemoveKeychainToken.mockReset()
  nock.cleanAll()
})

describe('attemptLogout filesystem integration', () => {
  it.each([
    { status: 200, warning: undefined },
    {
      status: 503,
      warning:
        'Local sign-out completed. Remote session revocation was not confirmed.',
    },
  ])(
    'clears local credentials after remote revocation returns $status',
    async ({ status, warning }) => {
      appDataPath = mkdtempSync(path.join(os.tmpdir(), 'socket-cli-logout-'))
      mockAppDataPath.value = appDataPath

      const configPath = path.join(appDataPath, 'config.json')
      const oauthPath = path.join(appDataPath, 'oauth.json')
      const config = {
        apiToken: 'local-test-token',
        authType: 'oauth',
        apiBaseUrl: 'https://api.socket.dev',
        apiProxy: 'http://127.0.0.1:1',
        enforcedOrgs: ['local-test-org'],
        defaultOrg: 'keep-this-unrelated-setting',
      }
      writeFileSync(
        configPath,
        Buffer.from(JSON.stringify(config)).toString('base64'),
      )
      writeFileSync(
        oauthPath,
        JSON.stringify({
          version: 1,
          issuer: 'https://api.socket.dev',
          resource: 'https://mcp.socket.dev/',
          apiOrigin: 'https://api.socket.dev',
          clientId: 'local-test-client',
          accessToken: 'local-test-access-token',
          refreshToken: 'local-test-refresh-token',
          expiresAt: Date.now() + 60_000,
          scopes: ['packages:list', 'alerts:list', 'threat-feed:list'],
          tokenEndpoint: 'https://api.socket.dev/oauth/token',
          revocationEndpoint: 'https://api.socket.dev/oauth/revoke',
        }),
      )

      const revocation = nock('https://api.socket.dev')
        .post('/oauth/revoke')
        .reply(status)

      await attemptLogout()

      const persistedConfig = JSON.parse(
        Buffer.from(readFileSync(configPath, 'utf8'), 'base64').toString(),
      ) as Record<string, unknown>
      expect(persistedConfig).toEqual({
        apiToken: null,
        authType: null,
        apiBaseUrl: null,
        apiProxy: null,
        enforcedOrgs: null,
        defaultOrg: 'keep-this-unrelated-setting',
      })
      expect(() => readFileSync(oauthPath)).toThrow(
        expect.objectContaining({ code: 'ENOENT' }),
      )
      expect(() => readFileSync(`${oauthPath}.lock`)).toThrow(
        expect.objectContaining({ code: 'ENOENT' }),
      )
      expect(revocation.isDone()).toBe(true)
      expect(mockLogger.success).toHaveBeenCalledWith('Successfully logged out')
      if (warning) {
        expect(mockLogger.warn).toHaveBeenCalledWith(warning)
      } else {
        expect(mockLogger.warn).not.toHaveBeenCalled()
      }
      expect(mockLogger.fail).not.toHaveBeenCalled()
    },
  )
})

it('tells the user an environment token stays active after local logout', async () => {
  appDataPath = mkdtempSync(path.join(os.tmpdir(), 'socket-cli-logout-env-'))
  mockAppDataPath.value = appDataPath
  tokenOverride.value = 'synthetic-env-token'
  await attemptLogout()
  expect(mockLogger.warn).toHaveBeenCalledWith(
    expect.stringContaining('SOCKET_CLI_API_TOKEN remains active'),
  )
})

it.each(['keychain', '1password'] as const)(
  'clears the %s reference before cleaning locally owned credentials',
  async provider => {
    appDataPath = mkdtempSync(
      path.join(os.tmpdir(), 'socket-cli-logout-store-'),
    )
    mockAppDataPath.value = appDataPath
    const configPath = path.join(appDataPath, 'config.json')
    const reference = 'test-reference'
    const readConfig = () =>
      JSON.parse(
        Buffer.from(readFileSync(configPath, 'utf8'), 'base64').toString(),
      )
    writeFileSync(
      configPath,
      Buffer.from(
        JSON.stringify({
          authType: 'external-token',
          tokenSource: {
            provider,
            reference,
            apiOrigin: 'https://api.socket.dev',
          },
          apiBaseUrl: 'https://api.socket.dev',
          apiProxy: 'http://127.0.0.1:1',
          enforcedOrgs: ['local-test-org'],
          defaultOrg: 'keep-this-unrelated-setting',
        }),
      ).toString('base64'),
    )
    mockRemoveKeychainToken.mockImplementationOnce(() => {
      expect(readConfig()).not.toHaveProperty('tokenSource')
      throw new Error('Keychain is locked')
    })

    await attemptLogout()

    expect(readConfig()).toEqual({
      authType: null,
      apiToken: null,
      apiBaseUrl: null,
      apiProxy: null,
      enforcedOrgs: null,
      defaultOrg: 'keep-this-unrelated-setting',
    })
    if (provider === 'keychain') {
      expect(mockRemoveKeychainToken).toHaveBeenCalledExactlyOnceWith(reference)
      expect(mockLogger.warn).toHaveBeenCalledWith(
        'Remove the Socket CLI item in Keychain Access.',
      )
    } else {
      expect(mockRemoveKeychainToken).not.toHaveBeenCalled()
      expect(mockLogger.warn).not.toHaveBeenCalled()
    }
    expect(mockLogger.success).toHaveBeenCalledWith('Successfully logged out')
  },
)
