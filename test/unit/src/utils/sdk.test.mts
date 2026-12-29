/**
 * Unit tests for SDK setup and telemetry hooks.
 *
 * Purpose:
 * Tests Socket SDK initialization with telemetry and debug hooks.
 *
 * Test Coverage:
 * - SDK initialization with valid API token.
 * - Request hook tracking API requests.
 * - Response hook tracking successful API responses.
 * - Response hook tracking API errors.
 * - Debug logging for all requests and responses.
 * - Infinite loop prevention for telemetry endpoints.
 * - Proxy configuration.
 * - Base URL configuration.
 *
 * Testing Approach:
 * Mocks SocketSdk and telemetry to test hook integration without network calls.
 *
 * Related Files:
 * - utils/sdk.mts (implementation)
 * - utils/telemetry/integration.mts (telemetry tracking)
 */

import { createHash } from 'node:crypto'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import constants from '../../../../src/constants.mts'
import {
  clampApiTimeout,
  getCliUserAgent,
  getExtraCaCerts,
  getPublicApiToken,
  getVisibleTokenPrefix,
  hasDefaultApiToken,
  isOAuthLoginActive,
  needsStoredTokenLookup,
  resolveDefaultApiToken,
  resolvePublicApiToken,
  setupPurlClient,
  setupSdk,
} from '../../../../src/utils/sdk.mts'

import type { RequestInfo, ResponseInfo } from '@socketsecurity/sdk'

// Mock node:fs for certificate file reading.
const mockReadFileSync = vi.hoisted(() => vi.fn())
vi.mock('node:fs', () => ({
  readFileSync: mockReadFileSync,
}))

// Mock node:tls for root certificates.
const MOCK_ROOT_CERTS = vi.hoisted(() => [
  '-----BEGIN CERTIFICATE-----\nROOT1\n-----END CERTIFICATE-----',
])
vi.mock('node:tls', () => ({
  rootCertificates: MOCK_ROOT_CERTS,
}))

// Mock node:https for HttpsAgent.
const MockHttpsAgent = vi.hoisted(() =>
  vi.fn(function (opts) {
    return { ...opts, _isHttpsAgent: true }
  }),
)
vi.mock('node:https', () => ({
  Agent: MockHttpsAgent,
}))

// Mock hpagent proxy agents.
const MockHttpProxyAgent = vi.hoisted(() =>
  vi.fn(function (opts) {
    return { ...opts, _isHttpProxyAgent: true }
  }),
)
const MockHttpsProxyAgent = vi.hoisted(() =>
  vi.fn(function (opts) {
    return { ...opts, _isHttpsProxyAgent: true }
  }),
)
vi.mock('hpagent', () => ({
  HttpProxyAgent: MockHttpProxyAgent,
  HttpsProxyAgent: MockHttpsProxyAgent,
}))

// Mock telemetry integration.
const mockTrackCliEvent = vi.hoisted(() => vi.fn())
vi.mock('../../../../src/utils/telemetry/integration.mts', () => ({
  trackCliEvent: mockTrackCliEvent,
}))

// Mock debug functions.
const mockDebugApiRequest = vi.hoisted(() => vi.fn())
const mockDebugApiResponse = vi.hoisted(() => vi.fn())
vi.mock('../../../../src/utils/debug.mts', () => ({
  debugApiRequest: mockDebugApiRequest,
  debugApiResponse: mockDebugApiResponse,
  debugDir: vi.fn(),
  debugFn: vi.fn(),
}))

// Mock config.
const mockGetConfigValueOrUndef = vi.hoisted(() =>
  vi.fn((_key: string): unknown => undefined),
)
const mockGetSavedTokenSource = vi.hoisted(() => vi.fn())
const mockIsConfigFromFlag = vi.hoisted(() => vi.fn(() => false))
vi.mock('../../../../src/utils/config.mts', () => ({
  getConfigValueOrUndef: mockGetConfigValueOrUndef,
  isConfigFromFlag: mockIsConfigFromFlag,
  getSavedTokenSource: mockGetSavedTokenSource,
}))

vi.mock('../../../../src/utils/errors.mts', () => ({
  AuthError: class AuthError extends Error {},
  errorMessage: (error: unknown) =>
    error instanceof Error ? error.message : 'Unknown error',
}))

const mockReadStoredToken = vi.hoisted(() => vi.fn())
vi.mock('../../../../src/utils/token-store.mts', async original => ({
  ...(await original<typeof import('../../../../src/utils/token-store.mts')>()),
  readStoredToken: mockReadStoredToken,
}))

const mockReadOAuthCredentials = vi.hoisted(() =>
  vi.fn((): unknown => undefined),
)
const mockResolveOAuthAccessToken = vi.hoisted(() =>
  vi.fn(async (): Promise<string | undefined> => 'oauth-access-token'),
)
vi.mock('../../../../src/utils/oauth.mts', () => ({
  readOAuthCredentials: mockReadOAuthCredentials,
  resolveOAuthAccessToken: mockResolveOAuthAccessToken,
}))

// Mock SocketSdk.
const MockSocketSdk = vi.hoisted(() =>
  vi.fn(function (token, options) {
    return {
      options,
      token,
    }
  }),
)

const MockSocketPurlClient = vi.hoisted(() =>
  vi.fn(function (_options: unknown) {}),
)

const mockCreateUserAgentFromPkgJson = vi.hoisted(() =>
  vi.fn(() => 'socket-cli/1.1.34'),
)

vi.mock('@socketsecurity/sdk', () => ({
  SocketPurlClient: MockSocketPurlClient,
  SocketSdk: MockSocketSdk,
  createUserAgentFromPkgJson: mockCreateUserAgentFromPkgJson,
}))

// Mock constants.
vi.mock('../../../../src/constants.mts', () => ({
  default: {
    ENV: {
      INLINED_SOCKET_CLI_HOMEPAGE: 'https://github.com/SocketDev/socket-cli',
      INLINED_SOCKET_CLI_NAME: 'socket-cli',
      INLINED_SOCKET_CLI_VERSION: '1.1.34',
      NODE_EXTRA_CA_CERTS: '',
      SOCKET_CLI_API_TIMEOUT: 30_000,
      SOCKET_CLI_DEBUG: false,
      SOCKET_CLI_NO_API_TOKEN: false,
      SOCKET_CLI_API_TOKEN: '',
    },
    API_V0_URL: 'https://api.socket.dev/v0/',
    SOCKET_PUBLIC_API_TOKEN: '',
    SOCKET_RETIRED_API_TOKEN_SHA256: createHash('sha256')
      .update('old-test-token')
      .digest('hex'),
    socketAppDataPath: '/tmp/socket-sdk-test',
  },
  CONFIG_KEY_API_BASE_URL: 'apiBaseUrl',
  CONFIG_KEY_API_PROXY: 'apiProxy',
  CONFIG_KEY_API_TOKEN: 'apiToken',
  CONFIG_KEY_AUTH_TYPE: 'authType',
}))

describe('SDK setup with telemetry hooks', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetSavedTokenSource.mockReset()
    mockGetConfigValueOrUndef.mockReturnValue(undefined)
    mockIsConfigFromFlag.mockReturnValue(false)
    mockReadOAuthCredentials.mockReturnValue(undefined)
    mockResolveOAuthAccessToken.mockResolvedValue('oauth-access-token')
    constants.ENV.SOCKET_CLI_DEBUG = false
    constants.ENV.SOCKET_CLI_NO_API_TOKEN = false
    constants.ENV.SOCKET_CLI_API_TOKEN = ''
  })

  describe('retired API tokens', () => {
    it('checks explicit credentials before either SDK client starts', async () => {
      const apiToken = ' old-test-token '
      for (const result of await Promise.all([
        setupSdk({ apiToken }),
        setupPurlClient({ apiToken }),
      ])) {
        expect(result).toEqual({
          ok: false,
          message: 'Auth Error',
          cause:
            'This API token no longer works. Run `socket login` or replace SOCKET_CLI_API_TOKEN.',
        })
      }
      expect(MockSocketSdk).not.toHaveBeenCalled()
      expect(MockSocketPurlClient).not.toHaveBeenCalled()
    })

    it('checks only the selected token and lets users replace it', async () => {
      mockGetConfigValueOrUndef.mockImplementation(key =>
        key === 'apiToken' ? 'old-test-token' : undefined,
      )
      await expect(resolveDefaultApiToken()).rejects.toThrow('no longer works')
      expect(() => getPublicApiToken()).toThrow('no longer works')
      constants.ENV.SOCKET_CLI_API_TOKEN = 'new-test-token'
      await expect(resolveDefaultApiToken()).resolves.toBe('new-test-token')
      constants.ENV.SOCKET_CLI_API_TOKEN = 'old-test-token'
      expect((await setupSdk({ apiToken: 'new-test-token' })).ok).toBe(true)
      constants.ENV.SOCKET_CLI_NO_API_TOKEN = true
      await expect(resolveDefaultApiToken()).resolves.toBeUndefined()
    })

    it('blocks a retired OAuth token and a session removed during lookup', async () => {
      mockGetConfigValueOrUndef.mockImplementation(key =>
        key === 'authType' ? 'oauth' : undefined,
      )
      mockReadOAuthCredentials.mockReturnValue({
        apiOrigin: 'https://api.socket.dev',
      })
      mockResolveOAuthAccessToken.mockResolvedValueOnce('old-test-token')
      await expect(setupPurlClient({})).resolves.toMatchObject({
        ok: false,
        cause: expect.stringContaining('no longer works'),
      })
      mockResolveOAuthAccessToken.mockResolvedValueOnce(undefined)
      await expect(setupPurlClient({})).resolves.toMatchObject({
        ok: false,
        cause: expect.stringContaining('socket login'),
      })
      expect(MockSocketSdk).not.toHaveBeenCalled()
      expect(MockSocketPurlClient).not.toHaveBeenCalled()
    })

    it('does not cache a retired vault token or pass it to a helper', async () => {
      mockGetConfigValueOrUndef.mockImplementation(key =>
        key === 'authType' ? 'external-token' : undefined,
      )
      mockGetSavedTokenSource.mockReturnValue({
        apiOrigin: 'https://api.socket.dev',
      })
      mockReadStoredToken
        .mockResolvedValueOnce('old-test-token')
        .mockResolvedValueOnce('new-test-token')
      await Promise.all([
        expect(resolvePublicApiToken()).rejects.toThrow('no longer works'),
        expect(resolveDefaultApiToken()).rejects.toThrow('no longer works'),
      ])
      expect(mockReadStoredToken).toHaveBeenCalledOnce()
      await expect(resolvePublicApiToken()).resolves.toBe('new-test-token')
    })
  })

  describe('setupPurlClient', () => {
    it.each([undefined, ''])(
      'uses the token-free client for %s',
      async apiToken => {
        const result = await setupPurlClient({ apiToken })

        expect(result.ok).toBe(true)
        expect(MockSocketPurlClient).toHaveBeenCalledOnce()
        expect(MockSocketPurlClient.mock.lastCall?.[0]).not.toHaveProperty(
          'apiToken',
        )
        expect(MockSocketSdk).not.toHaveBeenCalled()
      },
    )

    it('uses the signed-in credential when available', async () => {
      mockGetConfigValueOrUndef.mockImplementation(key =>
        key === 'apiToken' ? 'test-token' : undefined,
      )

      const result = await setupPurlClient({})

      expect(result.ok).toBe(true)
      expect(MockSocketSdk).toHaveBeenCalledWith(
        'test-token',
        expect.any(Object),
      )
      expect(MockSocketPurlClient).not.toHaveBeenCalled()
    })

    it('surfaces failed OAuth resolution instead of scanning anonymously', async () => {
      mockGetConfigValueOrUndef.mockImplementation(key =>
        key === 'authType' ? 'oauth' : undefined,
      )

      const result = await setupPurlClient({})

      expect(result.ok).toBe(false)
      expect(MockSocketPurlClient).not.toHaveBeenCalled()
    })
  })

  describe('setupSdk', () => {
    it('requires asynchronous resolution for helpers launched from an OAuth session', async () => {
      mockGetConfigValueOrUndef.mockImplementation(key =>
        key === 'authType' ? 'oauth' : undefined,
      )
      mockReadOAuthCredentials.mockReturnValue({
        apiOrigin: 'https://api.socket.dev',
      })
      expect(getVisibleTokenPrefix()).toBe('oauth')
      expect(() => getPublicApiToken()).toThrow('resolved asynchronously')
      await expect(resolvePublicApiToken()).resolves.toBe('oauth-access-token')
    })
    it('passes no helper credential when authentication is explicitly disabled', async () => {
      constants.ENV.SOCKET_CLI_NO_API_TOKEN = true
      expect(getPublicApiToken()).toBe('')
      await expect(resolvePublicApiToken()).resolves.toBe('')
      expect(mockReadOAuthCredentials).not.toHaveBeenCalled()
    })
    it('rejects a missing saved session before launching an OAuth helper', async () => {
      mockGetConfigValueOrUndef.mockImplementation(key =>
        key === 'authType' ? 'oauth' : undefined,
      )
      await expect(resolvePublicApiToken()).rejects.toThrow(
        'credentials are missing',
      )
    })
    it('rejects malformed API URLs before resolving an OAuth access token', async () => {
      mockGetConfigValueOrUndef.mockImplementation(key =>
        key === 'authType' ? 'oauth' : undefined,
      )
      mockReadOAuthCredentials.mockReturnValue({
        apiOrigin: 'https://api.socket.dev',
      })
      await expect(
        resolvePublicApiToken({ apiBaseUrl: 'bad url' }),
      ).rejects.toThrow('URL is invalid')
      expect(mockResolveOAuthAccessToken).not.toHaveBeenCalled()
    })

    it('should initialize SDK with valid token', async () => {
      const result = await setupSdk({ apiToken: 'test-token' })

      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.data).toBeDefined()
        expect(result.data.token).toBe('test-token')
        expect(MockSocketSdk).toHaveBeenCalledWith(
          'test-token',
          expect.objectContaining({
            hooks: expect.objectContaining({
              onRequest: expect.any(Function),
              onResponse: expect.any(Function),
            }),
          }),
        )
      }
    })

    it('should return error when no token provided', async () => {
      const result = await setupSdk()

      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.message).toBe('Auth Error')
        expect(result.cause).toContain('socket login')
      }
    })

    it('uses the active OAuth access token for SDK requests', async () => {
      mockGetConfigValueOrUndef.mockImplementation((key: string) =>
        key === 'authType' ? 'oauth' : undefined,
      )
      mockReadOAuthCredentials.mockReturnValue({
        apiOrigin: 'https://api.socket.dev',
        accessToken: 'stored-access-token',
      })

      const result = await setupSdk()

      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.data.token).toBe('oauth-access-token')
      }
      expect(mockResolveOAuthAccessToken).toHaveBeenCalledWith(
        '/tmp/socket-sdk-test',
        expect.objectContaining({ apiProxy: undefined }),
      )
    })

    it('uses the explicit token for command preflight and helper processes', () => {
      constants.ENV.SOCKET_CLI_API_TOKEN = 'explicit-env-token'
      expect(hasDefaultApiToken()).toBe(true)
      expect(getPublicApiToken()).toBe('explicit-env-token')
      expect(mockReadOAuthCredentials).not.toHaveBeenCalled()
    })

    it('requires a user data directory for saved browser sign-in', async () => {
      mockGetConfigValueOrUndef.mockImplementation(key =>
        key === 'authType' ? 'oauth' : undefined,
      )
      const previous = constants.socketAppDataPath
      try {
        Object.assign(constants, { socketAppDataPath: undefined })
        await expect(resolvePublicApiToken()).rejects.toThrow(
          'Run `socket login` in a supported user session',
        )
        expect(mockReadOAuthCredentials).not.toHaveBeenCalled()
      } finally {
        Object.assign(constants, { socketAppDataPath: previous })
      }
    })

    it('keeps an explicit environment API token ahead of active OAuth', async () => {
      mockGetConfigValueOrUndef.mockImplementation((key: string) =>
        key === 'authType' ? 'oauth' : undefined,
      )
      constants.ENV.SOCKET_CLI_API_TOKEN = 'explicit-env-token'

      const result = await setupSdk()

      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.data.token).toBe('explicit-env-token')
      }
      expect(mockResolveOAuthAccessToken).not.toHaveBeenCalled()
    })

    it('does not fall back when an active OAuth session cannot refresh', async () => {
      mockGetConfigValueOrUndef.mockImplementation((key: string) =>
        key === 'authType' ? 'oauth' : undefined,
      )
      mockReadOAuthCredentials.mockReturnValue({
        apiOrigin: 'https://api.socket.dev',
        accessToken: 'stale-token',
      })
      mockResolveOAuthAccessToken.mockRejectedValueOnce(
        new Error('refresh failed'),
      )

      const result = await setupSdk()

      expect(result).toMatchObject({
        ok: false,
        message: 'Auth Error',
        cause: 'refresh failed',
      })
      expect(MockSocketSdk).not.toHaveBeenCalled()
    })

    it('returns OAuth credential read errors as an auth result', async () => {
      mockGetConfigValueOrUndef.mockImplementation((key: string) =>
        key === 'authType' ? 'oauth' : undefined,
      )
      mockReadOAuthCredentials.mockImplementationOnce(() => {
        throw new Error('saved credentials are corrupt')
      })

      const result = await setupSdk()

      expect(result).toMatchObject({
        ok: false,
        message: 'Auth Error',
        cause: 'saved credentials are corrupt',
      })
      expect(MockSocketSdk).not.toHaveBeenCalled()
    })

    it('only reads a saved token after checking the API origin and overrides', async () => {
      mockGetConfigValueOrUndef.mockImplementation(key =>
        key === 'authType' ? 'external-token' : undefined,
      )
      const source = {
        apiOrigin: 'https://api.socket.dev',
        provider: '1password',
        reference: 'op://Example/Socket/password',
      }
      mockGetSavedTokenSource.mockReturnValue(source)
      mockReadStoredToken.mockResolvedValue('test-token')
      expect(needsStoredTokenLookup()).toBe(true)
      expect(hasDefaultApiToken()).toBe(true)
      expect(mockReadStoredToken).not.toHaveBeenCalled()

      const apiBaseUrl = 'https://example.test/v0/'
      await expect(resolveDefaultApiToken({ apiBaseUrl })).rejects.toThrow(
        'API URL changed',
      )
      mockIsConfigFromFlag.mockReturnValue(true)
      await expect(
        resolveDefaultApiToken({ apiBaseUrl }),
      ).resolves.toBeUndefined()
      mockIsConfigFromFlag.mockReturnValue(false)
      constants.ENV.SOCKET_CLI_API_TOKEN = 'explicit-env-token'
      await expect(resolveDefaultApiToken({ apiBaseUrl })).resolves.toBe(
        'explicit-env-token',
      )
      expect(mockReadStoredToken).not.toHaveBeenCalled()

      constants.ENV.SOCKET_CLI_API_TOKEN = ''
      const defaultUrl = { apiBaseUrl: 'https://api.socket.dev/v0/' }
      mockReadStoredToken.mockRejectedValueOnce(new Error('Vault locked'))
      await expect(resolvePublicApiToken(defaultUrl)).rejects.toThrow(
        'Vault locked',
      )
      await expect(
        Promise.all([
          resolveDefaultApiToken(defaultUrl),
          resolvePublicApiToken(defaultUrl),
        ]),
      ).resolves.toEqual(['test-token', 'test-token'])
      await expect(resolveDefaultApiToken(defaultUrl)).resolves.toBe(
        'test-token',
      )
      await expect(
        resolveDefaultApiToken({ ...defaultUrl, signal: AbortSignal.abort() }),
      ).rejects.toMatchObject({ name: 'AbortError' })
      expect(needsStoredTokenLookup()).toBe(false)
      expect(mockReadStoredToken).toHaveBeenCalledTimes(2)
      expect(mockReadStoredToken).toHaveBeenLastCalledWith(source, undefined)
    })

    it('recognizes a stored OAuth session for command preflight', () => {
      mockGetConfigValueOrUndef.mockImplementation((key: string) =>
        key === 'authType' ? 'oauth' : undefined,
      )
      mockReadOAuthCredentials.mockReturnValue({ accessToken: 'oauth-token' })
      expect(hasDefaultApiToken()).toBe(true)
    })

    it('classifies OAuth only when config and explicit token overrides are absent', () => {
      mockGetConfigValueOrUndef.mockImplementation((key: string) =>
        key === 'authType' ? 'oauth' : undefined,
      )
      expect(isOAuthLoginActive()).toBe(true)

      mockIsConfigFromFlag.mockReturnValue(true)
      expect(isOAuthLoginActive()).toBe(false)
      mockIsConfigFromFlag.mockReturnValue(false)

      constants.ENV.SOCKET_CLI_API_TOKEN = 'explicit-env-token'
      expect(isOAuthLoginActive()).toBe(false)
      constants.ENV.SOCKET_CLI_API_TOKEN = ''

      constants.ENV.SOCKET_CLI_NO_API_TOKEN = true
      expect(isOAuthLoginActive()).toBe(false)
    })

    it('does not read persisted OAuth credentials for a config override', async () => {
      mockIsConfigFromFlag.mockReturnValue(true)
      mockGetConfigValueOrUndef.mockImplementation((key: string) =>
        key === 'authType' ? 'oauth' : undefined,
      )

      await expect(resolvePublicApiToken()).rejects.toThrow(
        'Browser sign-in has no usable access token',
      )
      expect(hasDefaultApiToken()).toBe(false)
      await expect(resolveDefaultApiToken()).resolves.toBeUndefined()
      expect(mockReadOAuthCredentials).not.toHaveBeenCalled()
      expect(mockResolveOAuthAccessToken).not.toHaveBeenCalled()
    })

    it('keeps corrupt OAuth state from crashing preflight or falling back', async () => {
      mockGetConfigValueOrUndef.mockImplementation((key: string) =>
        key === 'authType' ? 'oauth' : undefined,
      )
      mockReadOAuthCredentials.mockImplementation(() => {
        throw new Error('Saved OAuth credentials are corrupt')
      })

      expect(hasDefaultApiToken()).toBe(true)
      await expect(resolveDefaultApiToken()).rejects.toThrow(
        'Saved OAuth credentials are corrupt',
      )
      expect(mockResolveOAuthAccessToken).not.toHaveBeenCalled()
    })

    it('refuses to send the OAuth access token to a custom API origin', async () => {
      mockGetConfigValueOrUndef.mockImplementation((key: string) =>
        key === 'authType' ? 'oauth' : undefined,
      )
      mockReadOAuthCredentials.mockReturnValue({
        apiOrigin: 'https://api.socket.dev',
        accessToken: 'oauth-token',
      })

      await expect(
        resolveDefaultApiToken({ apiBaseUrl: 'https://example.test/v0/' }),
      ).rejects.toThrow(/trusted API origin/)
      expect(mockResolveOAuthAccessToken).not.toHaveBeenCalled()
    })

    it('should configure hooks for telemetry and debugging', async () => {
      const result = await setupSdk({ apiToken: 'test-token' })

      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.data.options.hooks).toBeDefined()
        expect(result.data.options.hooks.onRequest).toBeInstanceOf(Function)
        expect(result.data.options.hooks.onResponse).toBeInstanceOf(Function)
      }
    })
  })

  describe('onRequest hook', () => {
    it('should track API request event', async () => {
      const result = await setupSdk({ apiToken: 'test-token' })

      expect(result.ok).toBe(true)
      if (result.ok) {
        const requestInfo: RequestInfo = {
          method: 'GET',
          timeout: 30_000,
          url: 'https://api.socket.dev/v0/packages',
        }

        result.data.options.hooks.onRequest(requestInfo)

        expect(mockTrackCliEvent).toHaveBeenCalledWith(
          'api_request',
          process.argv,
          {
            method: 'GET',
            timeout: 30_000,
            url: 'https://api.socket.dev/v0/packages',
          },
        )
      }
    })

    it('should skip tracking for telemetry endpoints to prevent infinite loop', async () => {
      constants.ENV.SOCKET_CLI_DEBUG = true
      const result = await setupSdk({ apiToken: 'test-token' })

      expect(result.ok).toBe(true)
      if (result.ok) {
        const requestInfo: RequestInfo = {
          method: 'POST',
          timeout: 30_000,
          url: 'https://api.socket.dev/v0/organizations/my-org/telemetry',
        }

        result.data.options.hooks.onRequest(requestInfo)

        expect(mockTrackCliEvent).not.toHaveBeenCalled()
        expect(mockDebugApiRequest).toHaveBeenCalledWith(
          'POST',
          'https://api.socket.dev/v0/organizations/my-org/telemetry',
          30_000,
        )
      }
    })

    it('should always call debug function for requests', async () => {
      constants.ENV.SOCKET_CLI_DEBUG = true
      const result = await setupSdk({ apiToken: 'test-token' })

      expect(result.ok).toBe(true)
      if (result.ok) {
        const requestInfo: RequestInfo = {
          method: 'POST',
          timeout: 30_000,
          url: 'https://api.socket.dev/v0/scan',
        }

        result.data.options.hooks.onRequest(requestInfo)

        expect(mockDebugApiRequest).toHaveBeenCalledWith(
          'POST',
          'https://api.socket.dev/v0/scan',
          30_000,
        )
      }
    })
  })

  describe('onResponse hook', () => {
    it('should track successful API response event', async () => {
      const result = await setupSdk({ apiToken: 'test-token' })

      expect(result.ok).toBe(true)
      if (result.ok) {
        const responseInfo: ResponseInfo = {
          duration: 123,
          headers: {},
          method: 'GET',
          status: 200,
          statusText: 'OK',
          url: 'https://api.socket.dev/v0/packages',
        }

        result.data.options.hooks.onResponse(responseInfo)

        expect(mockTrackCliEvent).toHaveBeenCalledWith(
          'api_response',
          process.argv,
          {
            duration: 123,
            method: 'GET',
            status: 200,
            statusText: 'OK',
            url: 'https://api.socket.dev/v0/packages',
          },
        )
      }
    })

    it('should skip tracking for telemetry endpoints to prevent infinite loop', async () => {
      constants.ENV.SOCKET_CLI_DEBUG = true
      const result = await setupSdk({ apiToken: 'test-token' })

      expect(result.ok).toBe(true)
      if (result.ok) {
        const responseInfo: ResponseInfo = {
          duration: 456,
          headers: {},
          method: 'POST',
          status: 200,
          statusText: 'OK',
          url: 'https://api.socket.dev/v0/organizations/my-org/telemetry',
        }

        result.data.options.hooks.onResponse(responseInfo)

        expect(mockTrackCliEvent).not.toHaveBeenCalled()
        expect(mockDebugApiResponse).toHaveBeenCalledWith(
          'POST',
          'https://api.socket.dev/v0/organizations/my-org/telemetry',
          200,
          undefined,
          456,
          {},
        )
      }
    })

    it('should track API error event when error exists', async () => {
      const result = await setupSdk({ apiToken: 'test-token' })

      expect(result.ok).toBe(true)
      if (result.ok) {
        const error = new Error('Network timeout')
        const responseInfo: ResponseInfo = {
          duration: 456,
          error,
          headers: {},
          method: 'POST',
          status: 0,
          statusText: '',
          url: 'https://api.socket.dev/v0/scan',
        }

        result.data.options.hooks.onResponse(responseInfo)

        expect(mockTrackCliEvent).toHaveBeenCalledWith(
          'api_error',
          process.argv,
          {
            duration: 456,
            error_message: 'Network timeout',
            error_type: 'Error',
            method: 'POST',
            status: 0,
            statusText: '',
            url: 'https://api.socket.dev/v0/scan',
          },
        )
      }
    })

    it('should always call debug function for responses', async () => {
      constants.ENV.SOCKET_CLI_DEBUG = true
      const result = await setupSdk({ apiToken: 'test-token' })

      expect(result.ok).toBe(true)
      if (result.ok) {
        const responseInfo: ResponseInfo = {
          duration: 789,
          headers: { 'content-type': 'application/json' },
          method: 'GET',
          status: 200,
          statusText: 'OK',
          url: 'https://api.socket.dev/v0/packages',
        }

        result.data.options.hooks.onResponse(responseInfo)

        expect(mockDebugApiResponse).toHaveBeenCalledWith(
          'GET',
          'https://api.socket.dev/v0/packages',
          200,
          undefined,
          789,
          { 'content-type': 'application/json' },
        )
      }
    })

    it('should track error with custom error type', async () => {
      const result = await setupSdk({ apiToken: 'test-token' })

      expect(result.ok).toBe(true)
      if (result.ok) {
        class CustomError extends Error {
          constructor(message: string) {
            super(message)
            this.name = 'CustomError'
          }
        }

        const error = new CustomError('Custom error occurred')
        const responseInfo: ResponseInfo = {
          duration: 250,
          error,
          headers: {},
          method: 'DELETE',
          status: 500,
          statusText: 'Internal Server Error',
          url: 'https://api.socket.dev/v0/resource',
        }

        result.data.options.hooks.onResponse(responseInfo)

        expect(mockTrackCliEvent).toHaveBeenCalledWith(
          'api_error',
          process.argv,
          {
            duration: 250,
            error_message: 'Custom error occurred',
            error_type: 'CustomError',
            method: 'DELETE',
            status: 500,
            statusText: 'Internal Server Error',
            url: 'https://api.socket.dev/v0/resource',
          },
        )
      }
    })
  })

  describe('SDK configuration', () => {
    it('should configure proxy when provided', async () => {
      const result = await setupSdk({
        apiProxy: 'http://proxy.example.com:8080',
        apiToken: 'test-token',
      })

      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.data.options.httpAgent).toMatchObject({
          _isHttpProxyAgent: true,
        })
        expect(result.data.options.httpsAgent).toMatchObject({
          _isHttpsProxyAgent: true,
        })
      }
    })

    it.each(['https://api.socket.dev/v0', 'https://api.socket.dev/v0/'])(
      'uses the SDK service defaults for %s',
      async apiBaseUrl => {
        const result = await setupSdk({ apiBaseUrl, apiToken: 'test-token' })

        expect(result.ok).toBe(true)
        expect(MockSocketSdk.mock.lastCall?.[1]).not.toHaveProperty('baseUrl')
      },
    )

    it('lets the SDK route PURL requests when config supplies the stock API URL', async () => {
      mockGetConfigValueOrUndef.mockImplementation(key =>
        key === 'apiBaseUrl' ? 'https://api.socket.dev/v0/' : undefined,
      )

      const result = await setupSdk({ apiToken: 'test-token' })

      expect(result.ok).toBe(true)
      expect(MockSocketSdk.mock.lastCall?.[1]).not.toHaveProperty('baseUrl')
    })

    it('should configure base URL when provided', async () => {
      const result = await setupSdk({
        apiBaseUrl: 'https://custom.api.socket.dev',
        apiToken: 'test-token',
      })

      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.data.options.baseUrl).toBe(
          'https://custom.api.socket.dev',
        )
      }
    })

    it('should configure timeout from environment', async () => {
      constants.ENV.SOCKET_CLI_API_TIMEOUT = 60_000
      const result = await setupSdk({ apiToken: 'test-token' })

      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.data.options.timeout).toBe(60_000)
      }
    })

    it('should configure user agent', async () => {
      const result = await setupSdk({ apiToken: 'test-token' })

      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.data.options.userAgent).toBe('socket-cli/1.1.34')
      }
    })

    it('should pass an explicit agent with no idle timeout by default', async () => {
      // Regression: Node >=19's global agent applies a 5s socket inactivity
      // timeout. Requests made without an explicit agent inherit it, so
      // uploadManifestFiles (which streams a chunked multipart body while the
      // server parses auth/multipart before responding) was torn down at ~5s
      // with no response. setupSdk must always supply an explicit agent that
      // has no such timeout.
      const result = await setupSdk({ apiToken: 'test-token' })

      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.data.options.httpsAgent).toBeDefined()
        expect(MockHttpsAgent).toHaveBeenCalled()
        const agentOpts = MockHttpsAgent.mock.calls.at(-1)?.[0]
        expect(agentOpts?.timeout).toBeUndefined()
      }
    })
  })

  describe('hook integration', () => {
    it('should handle multiple request events', async () => {
      const result = await setupSdk({ apiToken: 'test-token' })

      expect(result.ok).toBe(true)
      if (result.ok) {
        const request1: RequestInfo = {
          method: 'GET',
          timeout: 30_000,
          url: 'https://api.socket.dev/v0/packages/npm/lodash',
        }
        const request2: RequestInfo = {
          method: 'POST',
          timeout: 30_000,
          url: 'https://api.socket.dev/v0/scan',
        }

        result.data.options.hooks.onRequest(request1)
        result.data.options.hooks.onRequest(request2)

        expect(mockTrackCliEvent).toHaveBeenCalledTimes(2)
        expect(mockTrackCliEvent).toHaveBeenNthCalledWith(
          1,
          'api_request',
          process.argv,
          {
            method: 'GET',
            timeout: 30_000,
            url: 'https://api.socket.dev/v0/packages/npm/lodash',
          },
        )
        expect(mockTrackCliEvent).toHaveBeenNthCalledWith(
          2,
          'api_request',
          process.argv,
          {
            method: 'POST',
            timeout: 30_000,
            url: 'https://api.socket.dev/v0/scan',
          },
        )
      }
    })

    it('should handle multiple response events', async () => {
      const result = await setupSdk({ apiToken: 'test-token' })

      expect(result.ok).toBe(true)
      if (result.ok) {
        const response1: ResponseInfo = {
          duration: 100,
          headers: {},
          method: 'GET',
          status: 200,
          statusText: 'OK',
          url: 'https://api.socket.dev/v0/packages',
        }
        const response2: ResponseInfo = {
          duration: 200,
          error: new Error('Failed'),
          headers: {},
          method: 'POST',
          status: 500,
          statusText: 'Internal Server Error',
          url: 'https://api.socket.dev/v0/scan',
        }

        result.data.options.hooks.onResponse(response1)
        result.data.options.hooks.onResponse(response2)

        expect(mockTrackCliEvent).toHaveBeenCalledTimes(2)
        expect(mockTrackCliEvent).toHaveBeenNthCalledWith(
          1,
          'api_response',
          process.argv,
          {
            duration: 100,
            method: 'GET',
            status: 200,
            statusText: 'OK',
            url: 'https://api.socket.dev/v0/packages',
          },
        )
        expect(mockTrackCliEvent).toHaveBeenNthCalledWith(
          2,
          'api_error',
          process.argv,
          {
            duration: 200,
            error_message: 'Failed',
            error_type: 'Error',
            method: 'POST',
            status: 500,
            statusText: 'Internal Server Error',
            url: 'https://api.socket.dev/v0/scan',
          },
        )
      }
    })
  })
})

describe('getCliUserAgent', () => {
  it('formats name/version, node version, and platform/arch', () => {
    const userAgent = getCliUserAgent()

    expect(userAgent).toBe(
      `socket-cli/1.1.34 node/${process.version} ${process.platform}/${process.arch}`,
    )
  })

  it('returns a stable value across repeated calls', () => {
    const first = getCliUserAgent()
    const second = getCliUserAgent()

    expect(second).toBe(first)
  })
})

describe('getExtraCaCerts', () => {
  const savedEnv = { ...process.env }

  beforeEach(() => {
    vi.clearAllMocks()
    // Reset the cached state by re-importing. Since vitest caches modules,
    // we reset the internal state via the resolved flag workaround: calling
    // the function after resetting module-level state is not possible without
    // re-import, so we use resetModules.
    vi.resetModules()
    // Restore environment variables.
    process.env = { ...savedEnv }
    delete process.env['NODE_EXTRA_CA_CERTS']
    delete process.env['SSL_CERT_FILE']
    constants.ENV.NODE_EXTRA_CA_CERTS = ''
  })

  afterEach(() => {
    process.env = savedEnv
  })

  it('should return undefined when no cert env vars are set', async () => {
    const { getExtraCaCerts: fn } = await import(
      '../../../../src/utils/sdk.mts'
    )
    const result = fn()
    expect(result).toBeUndefined()
  })

  it('should return undefined when NODE_EXTRA_CA_CERTS is set in process.env', async () => {
    process.env['NODE_EXTRA_CA_CERTS'] = '/some/cert.pem'
    const { getExtraCaCerts: fn } = await import(
      '../../../../src/utils/sdk.mts'
    )
    const result = fn()
    expect(result).toBeUndefined()
    // Should not attempt to read the file.
    expect(mockReadFileSync).not.toHaveBeenCalled()
  })

  it('should read cert file and combine with root certs when SSL_CERT_FILE is set', async () => {
    const fakePEM =
      '-----BEGIN CERTIFICATE-----\nEXTRA\n-----END CERTIFICATE-----'
    constants.ENV.NODE_EXTRA_CA_CERTS = '/path/to/ssl-cert.pem'
    mockReadFileSync.mockReturnValue(fakePEM)

    const { getExtraCaCerts: fn } = await import(
      '../../../../src/utils/sdk.mts'
    )
    const result = fn()

    expect(mockReadFileSync).toHaveBeenCalledWith(
      '/path/to/ssl-cert.pem',
      'utf-8',
    )
    expect(result).toEqual([...MOCK_ROOT_CERTS, fakePEM])
  })

  it('should return undefined when cert file does not exist', async () => {
    constants.ENV.NODE_EXTRA_CA_CERTS = '/nonexistent/cert.pem'
    mockReadFileSync.mockImplementation(() => {
      throw new Error('ENOENT: no such file or directory')
    })

    const { getExtraCaCerts: fn } = await import(
      '../../../../src/utils/sdk.mts'
    )
    const result = fn()

    expect(mockReadFileSync).toHaveBeenCalled()
    expect(result).toBeUndefined()
  })

  it('should cache the result after first call', async () => {
    const fakePEM =
      '-----BEGIN CERTIFICATE-----\nCACHED\n-----END CERTIFICATE-----'
    constants.ENV.NODE_EXTRA_CA_CERTS = '/path/to/cert.pem'
    mockReadFileSync.mockReturnValue(fakePEM)

    const { getExtraCaCerts: fn } = await import(
      '../../../../src/utils/sdk.mts'
    )
    const result1 = fn()
    const result2 = fn()

    // File should only be read once.
    expect(mockReadFileSync).toHaveBeenCalledTimes(1)
    expect(result1).toBe(result2)
  })
})

describe('setupSdk with extra CA certificates', () => {
  const savedEnv = { ...process.env }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
    mockGetConfigValueOrUndef.mockReturnValue(undefined)
    constants.ENV.SOCKET_CLI_DEBUG = false
    constants.ENV.NODE_EXTRA_CA_CERTS = ''
    process.env = { ...savedEnv }
    delete process.env['NODE_EXTRA_CA_CERTS']
  })

  afterEach(() => {
    process.env = savedEnv
  })

  it('should pass CA certs to HttpsAgent when SSL_CERT_FILE is configured', async () => {
    const fakePEM =
      '-----BEGIN CERTIFICATE-----\nAGENT\n-----END CERTIFICATE-----'
    constants.ENV.NODE_EXTRA_CA_CERTS = '/path/to/cert.pem'
    mockReadFileSync.mockReturnValue(fakePEM)

    const { setupSdk: fn } = await import('../../../../src/utils/sdk.mts')
    const result = await fn({ apiToken: 'test-token' })

    expect(result.ok).toBe(true)
    if (result.ok) {
      // Should create an HttpsAgent with combined CA certs.
      expect(result.data.options.httpsAgent).toBeDefined()
      expect(MockHttpsAgent).toHaveBeenCalledWith({
        ca: [...MOCK_ROOT_CERTS, fakePEM],
      })
    }
  })

  it('should pass CA certs to proxy agent when proxy and SSL_CERT_FILE are configured', async () => {
    const fakePEM =
      '-----BEGIN CERTIFICATE-----\nPROXY\n-----END CERTIFICATE-----'
    constants.ENV.NODE_EXTRA_CA_CERTS = '/path/to/cert.pem'
    mockReadFileSync.mockReturnValue(fakePEM)

    const expectedCa = [...MOCK_ROOT_CERTS, fakePEM]
    const { setupSdk: fn } = await import('../../../../src/utils/sdk.mts')
    const result = await fn({
      apiProxy: 'http://proxy.example.com:8080',
      apiToken: 'test-token',
    })

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.data.options.httpsAgent).toMatchObject({
        ca: expectedCa,
        proxyRequestOptions: { ca: expectedCa },
      })
      expect(result.data.options.httpAgent).toMatchObject({
        proxyRequestOptions: { ca: expectedCa },
      })
    }
  })

  it('should create a default HttpsAgent with no timeout when no proxy or CA certs are configured', async () => {
    const { setupSdk: fn } = await import('../../../../src/utils/sdk.mts')
    const result = await fn({ apiToken: 'test-token' })

    expect(result.ok).toBe(true)
    if (result.ok) {
      // The default branch must still pass an explicit agent so requests do
      // not inherit Node's global agent (keepAlive plus a 5s socket timeout).
      expect(result.data.options.httpsAgent).toBeDefined()
      expect(MockHttpsAgent).toHaveBeenCalledTimes(1)
      // A fresh agent carries no timeout, so no per-socket inactivity timeout.
      const agentOpts = MockHttpsAgent.mock.calls[0]?.[0]
      expect(agentOpts?.timeout).toBeUndefined()
    }
  })
})

describe('clampApiTimeout', () => {
  it('should leave an in-range timeout unchanged', () => {
    expect(clampApiTimeout(5_000)).toBe(5_000)
    expect(clampApiTimeout(60_000)).toBe(60_000)
    expect(clampApiTimeout(300_000)).toBe(300_000)
  })

  it('should raise a below-minimum timeout to the floor', () => {
    expect(clampApiTimeout(1_000)).toBe(5_000)
    expect(clampApiTimeout(1)).toBe(5_000)
  })

  it('should lower an above-maximum timeout to the ceiling', () => {
    expect(clampApiTimeout(999_999)).toBe(300_000)
    expect(clampApiTimeout(300_001)).toBe(300_000)
  })
})
