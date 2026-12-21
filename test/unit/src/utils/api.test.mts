/**
 * Unit tests for API utilities with extra CA certificate support.
 *
 * Purpose:
 * Tests the apiFetch wrapper that enables SSL_CERT_FILE support for
 * direct API calls when NODE_EXTRA_CA_CERTS is not set at process startup.
 *
 * Test Coverage:
 * - apiFetch always uses node:https.request (no undici body timeout).
 * - apiFetch passes a custom HttpsAgent when CA certs are set via SSL_CERT_FILE.
 * - apiFetch passes an explicit HttpsAgent (no timeout) when no CA certs are configured.
 * - apiFetch routes through an hpagent proxy agent when a proxy is configured.
 * - apiFetch trusts extra CA certs on the destination and the proxy hop.
 * - Response object construction from https.request output.
 * - POST requests with JSON body through https.request path.
 * - Error propagation from https.request failures.
 *
 * Testing Approach:
 * Mocks node:https, node:fs, node:tls, and the SDK module to test the
 * apiFetch behavior in isolation without network calls.
 *
 * Related Files:
 * - utils/api.mts (implementation)
 * - utils/sdk.mts (getExtraCaCerts, getDefaultProxyUrl)
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { EventEmitter } from 'node:events'

// Mock getExtraCaCerts from sdk.mts.
const mockGetExtraCaCerts = vi.hoisted(() => vi.fn(() => undefined))
const mockGetDefaultApiToken = vi.hoisted(() => vi.fn(() => 'test-api-token'))
const mockResolveDefaultApiToken = vi.hoisted(() =>
  vi.fn(async () => 'test-api-token'),
)
const mockGetCliUserAgent = vi.hoisted(() =>
  vi.fn(() => 'socket-cli/1.0.0 node/v20.0.0 test/x64'),
)
const mockGetDefaultProxyUrl = vi.hoisted(() =>
  vi.fn((): string | undefined => undefined),
)
const mockIsOAuthLoginActive = vi.hoisted(() => vi.fn(() => false))
const mockGetConfigValueOrUndef = vi.hoisted(() =>
  vi.fn((_key: string): unknown => undefined),
)
const mockIsConfigFromFlag = vi.hoisted(() => vi.fn(() => false))
vi.mock('../../../../src/utils/sdk.mts', () => ({
  getCliUserAgent: mockGetCliUserAgent,
  getDefaultApiToken: mockGetDefaultApiToken,
  getDefaultApiBaseUrl: vi.fn(() => undefined),
  getDefaultProxyUrl: mockGetDefaultProxyUrl,
  getExtraCaCerts: mockGetExtraCaCerts,
  isOAuthLoginActive: mockIsOAuthLoginActive,
  resolveDefaultApiToken: mockResolveDefaultApiToken,
}))

// Mock node:https request function.
type RequestCallback = (
  res: EventEmitter & {
    statusCode?: number
    statusMessage?: string
    headers: Record<string, string>
  },
) => void
const mockHttpsRequest = vi.hoisted(() => vi.fn())
const MockHttpsAgent = vi.hoisted(() =>
  vi.fn(function (opts) {
    return { ...opts, _isHttpsAgent: true }
  }),
)
vi.mock('node:https', () => ({
  Agent: MockHttpsAgent,
  request: mockHttpsRequest,
}))

// Mock hpagent proxy agent.
const MockHttpsProxyAgent = vi.hoisted(() =>
  vi.fn(function (opts) {
    return { ...opts, _isHttpsProxyAgent: true }
  }),
)
vi.mock('hpagent', () => ({
  HttpsProxyAgent: MockHttpsProxyAgent,
}))

// Mock constants.
vi.mock('../../../../src/constants.mts', () => ({
  default: {
    API_V0_URL: 'https://api.socket.dev/v0/',
    ENV: {
      NODE_EXTRA_CA_CERTS: '',
      SOCKET_CLI_API_BASE_URL: 'https://api.socket.dev/v0/',
      SOCKET_CLI_API_TIMEOUT: 30_000,
      SOCKET_CLI_API_TOKEN: '',
      SOCKET_CLI_NO_API_TOKEN: false,
    },
    spinner: {
      failAndStop: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
      successAndStop: vi.fn(),
    },
  },
  CONFIG_KEY_API_BASE_URL: 'apiBaseUrl',
  EMPTY_VALUE: '<empty>',
  HTTP_STATUS_BAD_REQUEST: 400,
  CONFIG_KEY_AUTH_TYPE: 'authType',
  HTTP_STATUS_FORBIDDEN: 403,
  HTTP_STATUS_INTERNAL_SERVER_ERROR: 500,
  HTTP_STATUS_NOT_FOUND: 404,
  HTTP_STATUS_UNAUTHORIZED: 401,
}))

// Mock config.
vi.mock('../../../../src/utils/config.mts', () => ({
  getConfigValueOrUndef: mockGetConfigValueOrUndef,
  isConfigFromFlag: mockIsConfigFromFlag,
}))
vi.mock('../../../../src/utils/errors.mts', () => ({
  errorMessage: (error: unknown) =>
    error instanceof Error ? error.message : 'Unknown error',
  isErrnoException: (error: unknown) =>
    Boolean(error && typeof error === 'object' && 'code' in error),
}))

// Mock debug functions.
vi.mock('../../../../src/utils/debug.mts', () => ({
  debugApiRequest: vi.fn(),
  debugApiResponse: vi.fn(),
  debugDir: vi.fn(),
  debugFn: vi.fn(),
}))

// Mock requirements.
const mockGetRequirements = vi.hoisted(() => vi.fn(() => ({ api: {} })))
const mockGetRequirementsKey = vi.hoisted(() => vi.fn(() => ''))
vi.mock('../../../../src/utils/requirements.mts', () => ({
  getRequirements: mockGetRequirements,
  getRequirementsKey: mockGetRequirementsKey,
}))

// Mock telemetry.
vi.mock('../../../../src/utils/telemetry/integration.mts', () => ({
  trackCliEvent: vi.fn(),
}))

// Store original fetch for restoration.
const originalFetch = globalThis.fetch

describe('OAuth API error guidance', () => {
  afterEach(() => mockIsOAuthLoginActive.mockReturnValue(false))

  it('explains missing scopes and organization capabilities', async () => {
    mockIsOAuthLoginActive.mockReturnValue(true)
    const { getErrorMessageForHttpStatusCode } = await import(
      '../../../../src/utils/api.mts'
    )

    await expect(
      getErrorMessageForHttpStatusCode(403, 'missing_scope'),
    ).resolves.toBe(
      'This sign-in lacks a permission for this command. Check what access the command needs.',
    )
    await expect(
      getErrorMessageForHttpStatusCode(403, 'missing_capability'),
    ).resolves.toMatch(/organization.*admin/i)
  })

  it('keeps the generic forbidden message when OAuth is inactive', async () => {
    mockIsOAuthLoginActive.mockReturnValue(false)
    const { getErrorMessageForHttpStatusCode } = await import(
      '../../../../src/utils/api.mts'
    )

    await expect(
      getErrorMessageForHttpStatusCode(403, 'missing_scope'),
    ).resolves.toMatch(/API token may not have the required permissions/i)
  })

  it('uses generic access guidance for OAuth errors without a known reason code', async () => {
    mockIsOAuthLoginActive.mockReturnValue(true)
    const { getErrorMessageForHttpStatusCode } = await import(
      '../../../../src/utils/api.mts'
    )

    await expect(
      getErrorMessageForHttpStatusCode(403, 'policy_denied'),
    ).resolves.toBe(
      'Socket denied this request. Check your sign-in and your access to the org or repo.',
    )
  })

  it('keeps OAuth-specific guidance behind its shared classifier', async () => {
    const { getOAuth403Guidance } = await import(
      '../../../../src/utils/api.mts'
    )

    expect(getOAuth403Guidance('missing_scope')).toMatch(
      /lacks a permission for this command/,
    )
    expect(getOAuth403Guidance('missing_capability')).toMatch(
      /organization.*admin/i,
    )
    expect(getOAuth403Guidance('unrelated')).toBeUndefined()
  })
})

function stubHttpsResponse({
  body = 'response body',
  headers = { 'content-type': 'text/plain' },
  statusCode = 200,
  statusMessage = 'OK',
}: {
  body?: string
  headers?: Record<string, string>
  statusCode?: number
  statusMessage?: string
} = {}) {
  const mockReq = {
    end: vi.fn(),
    on: vi.fn(),
    write: vi.fn(),
  }
  mockHttpsRequest.mockImplementation(
    (_url: string, _opts: unknown, callback: RequestCallback) => {
      setTimeout(() => {
        const mockRes = {
          pause: vi.fn(),
          headers,
          resume: vi.fn(),
          on: vi.fn(),
          statusCode,
          statusMessage,
        }
        const handlers: Record<string, Function> = {}
        mockRes.on.mockImplementation((event: string, handler: Function) => {
          handlers[event] = handler
          return mockRes
        })
        callback(mockRes)
        handlers['data']?.(Buffer.from(body))
        handlers['end']?.()
      }, 0)
      return mockReq
    },
  )
}

async function expectResponseStreamEventToReject(event: 'error' | 'aborted') {
  const responseHandlers: Record<string, Function> = {}
  const response = {
    pause: vi.fn(),
    resume: vi.fn(),
    headers: {},
    on: vi.fn((name: string, handler: Function) => {
      responseHandlers[name] = handler
      return response
    }),
    statusCode: 200,
    statusMessage: 'OK',
  }
  mockHttpsRequest.mockImplementationOnce(
    (_url: string, _opts: unknown, callback: RequestCallback) => {
      callback(response)
      return { end: vi.fn(), on: vi.fn(), write: vi.fn() }
    },
  )
  const { apiFetch } = await import('../../../../src/utils/api.mts')
  const result = await apiFetch(`https://api.socket.dev/${event}`)
  responseHandlers[event]?.(new Error(`${event} response`))

  await expect(result.text()).rejects.toMatchObject({
    message:
      event === 'aborted' ? 'Socket API response aborted' : 'error response',
  })
}

describe('apiFetch with extra CA certificates', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
    mockGetConfigValueOrUndef.mockReturnValue(undefined)
    mockIsConfigFromFlag.mockReturnValue(false)
    mockGetExtraCaCerts.mockReturnValue(undefined)
    mockGetDefaultProxyUrl.mockReturnValue(undefined)
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('should use https.request with an explicit no-timeout agent when no extra CA certs are needed', async () => {
    const mockReq = {
      end: vi.fn(),
      on: vi.fn(),
      write: vi.fn(),
    }

    mockHttpsRequest.mockImplementation(
      (_url: string, _opts: unknown, callback: RequestCallback) => {
        setTimeout(() => {
          const mockRes = {
            pause: vi.fn(),
            resume: vi.fn(),
            headers: { 'content-type': 'text/plain' },
            on: vi.fn(),
            statusCode: 200,
            statusMessage: 'OK',
          }
          const handlers: Record<string, Function> = {}
          mockRes.on.mockImplementation((event: string, handler: Function) => {
            handlers[event] = handler
            return mockRes
          })
          callback(mockRes)
          handlers['data']?.(Buffer.from('response body'))
          handlers['end']?.()
        }, 0)
        return mockReq
      },
    )

    const { queryApiSafeText } = await import('../../../../src/utils/api.mts')
    const result = await queryApiSafeText('test/path', 'test request')

    // Always uses https.request — no undici body timeout.
    expect(mockHttpsRequest).toHaveBeenCalled()
    // An explicit HttpsAgent is created so the request does not inherit Node's
    // global agent (keepAlive plus a 5s socket timeout).
    expect(MockHttpsAgent).toHaveBeenCalledTimes(1)
    // A fresh agent carries no timeout, so no per-socket inactivity timeout.
    const agentOpts = MockHttpsAgent.mock.calls[0]?.[0]
    expect(agentOpts?.timeout).toBeUndefined()
    // The request is made with that explicit agent.
    const callArgs = mockHttpsRequest.mock.calls[0]
    expect(callArgs[1].agent).toMatchObject({ _isHttpsAgent: true })
    // The outgoing request carries the CLI's User-Agent header.
    expect(callArgs[1].headers['User-Agent']).toBe(mockGetCliUserAgent())
    expect(result.ok).toBe(true)
  })

  it('reuses its lazily created agent across requests in the same process', async () => {
    stubHttpsResponse({ body: 'first response' })
    const { apiFetch } = await import('../../../../src/utils/api.mts')

    await apiFetch('https://api.socket.dev/first')
    await apiFetch('https://api.socket.dev/second')

    expect(MockHttpsAgent).toHaveBeenCalledOnce()
    expect(mockHttpsRequest).toHaveBeenCalledTimes(2)
    expect(mockHttpsRequest.mock.calls[0]?.[1].agent).toBe(
      mockHttpsRequest.mock.calls[1]?.[1].agent,
    )
  })

  it('destroys the underlying response when its body is canceled', async () => {
    const responseHandlers: Record<string, Function> = {}
    const response = {
      pause: vi.fn(),
      resume: vi.fn(),
      destroy: vi.fn(),
      headers: {},
      on: vi.fn((event: string, handler: Function) => {
        responseHandlers[event] = handler
        return response
      }),
      statusCode: 200,
      statusMessage: 'OK',
    }
    mockHttpsRequest.mockImplementationOnce(
      (_url: string, _opts: unknown, callback: RequestCallback) => {
        callback(response)
        return { end: vi.fn(), on: vi.fn(), write: vi.fn() }
      },
    )
    const { apiFetch } = await import('../../../../src/utils/api.mts')
    const result = await apiFetch('https://api.socket.dev/stream')

    await result.body?.cancel()
    expect(response.destroy).toHaveBeenCalledOnce()
  })

  it.each([false, true])(
    'uses backpressure only when requested (%s)',
    async backpressure => {
      const handlers: Record<string, (chunk: Buffer) => void> = {}
      const response = {
        headers: {},
        on: (event: string, handler: (chunk: Buffer) => void) => {
          handlers[event] = handler
          return response
        },
        pause: vi.fn(),
        resume: vi.fn(),
        statusCode: 200,
        statusMessage: 'OK',
      }
      mockHttpsRequest.mockImplementationOnce(
        (_url: string, _opts: unknown, callback: RequestCallback) => {
          callback(response as unknown as Parameters<RequestCallback>[0])
          return { end: vi.fn(), on: vi.fn(), write: vi.fn() }
        },
      )
      const { apiFetch } = await import('../../../../src/utils/api.mts')
      const result = await apiFetch('https://api.socket.dev/stream', {
        backpressure,
      })
      response.resume.mockClear()

      handlers['data']!(Buffer.from('queued'))
      expect(response.pause).toHaveBeenCalledTimes(backpressure ? 1 : 0)
      expect(response.resume).not.toHaveBeenCalled()

      const reader = result.body!.getReader()
      await expect(reader.read()).resolves.toMatchObject({
        done: false,
        value: Buffer.from('queued'),
      })
      expect(response.resume).toHaveBeenCalledTimes(backpressure ? 1 : 0)
    },
  )

  it('propagates response stream errors and aborts to body readers', async () => {
    await expectResponseStreamEventToReject('error')
    await expectResponseStreamEventToReject('aborted')
  })

  it('should use https.request when extra CA certs are available', async () => {
    const caCerts = ['ROOT_CERT', 'EXTRA_CERT']
    mockGetExtraCaCerts.mockReturnValue(caCerts)

    // Create a mock request object that simulates node:https.request.
    const mockReq = {
      end: vi.fn(),
      on: vi.fn(),
      write: vi.fn(),
    }

    mockHttpsRequest.mockImplementation(
      (_url: string, _opts: unknown, callback: RequestCallback) => {
        // Simulate an async response.
        setTimeout(() => {
          const mockRes = {
            pause: vi.fn(),
            resume: vi.fn(),
            headers: { 'content-type': 'text/plain' },
            on: vi.fn(),
            statusCode: 200,
            statusMessage: 'OK',
          }
          // Capture data and end handlers.
          const handlers: Record<string, Function> = {}
          mockRes.on.mockImplementation((event: string, handler: Function) => {
            handlers[event] = handler
            return mockRes
          })
          callback(mockRes)
          // Emit data and end events.
          handlers['data']?.(Buffer.from('response body'))
          handlers['end']?.()
        }, 0)
        return mockReq
      },
    )

    const { queryApiSafeText } = await import('../../../../src/utils/api.mts')
    const result = await queryApiSafeText('test/path', 'test request')

    expect(mockHttpsRequest).toHaveBeenCalled()
    // Verify the agent was created with CA certs.
    expect(MockHttpsAgent).toHaveBeenCalledWith({ ca: caCerts })
    // Verify the request was made with the agent.
    const callArgs = mockHttpsRequest.mock.calls[0]
    expect(callArgs[1]).toEqual(
      expect.objectContaining({
        agent: expect.objectContaining({ ca: caCerts }),
        method: 'GET',
      }),
    )
  })

  it('should construct valid Response from https.request output', async () => {
    const caCerts = ['ROOT_CERT', 'EXTRA_CERT']
    mockGetExtraCaCerts.mockReturnValue(caCerts)

    const responseBody = JSON.stringify({ data: 'test-value' })
    const mockReq = {
      end: vi.fn(),
      on: vi.fn(),
      write: vi.fn(),
    }

    mockHttpsRequest.mockImplementation(
      (_url: string, _opts: unknown, callback: RequestCallback) => {
        setTimeout(() => {
          const mockRes = {
            pause: vi.fn(),
            resume: vi.fn(),
            headers: { 'content-type': 'application/json' },
            on: vi.fn(),
            statusCode: 200,
            statusMessage: 'OK',
          }
          const handlers: Record<string, Function> = {}
          mockRes.on.mockImplementation((event: string, handler: Function) => {
            handlers[event] = handler
            return mockRes
          })
          callback(mockRes)
          handlers['data']?.(Buffer.from(responseBody))
          handlers['end']?.()
        }, 0)
        return mockReq
      },
    )

    const { queryApiSafeText } = await import('../../../../src/utils/api.mts')
    const result = await queryApiSafeText('test/path', 'test request')

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.data).toBe(responseBody)
    }
  })

  it('should handle https.request errors gracefully', async () => {
    const caCerts = ['ROOT_CERT', 'EXTRA_CERT']
    mockGetExtraCaCerts.mockReturnValue(caCerts)

    const mockReq = {
      end: vi.fn(),
      on: vi.fn(),
      write: vi.fn(),
    }

    // Simulate a connection error.
    mockHttpsRequest.mockImplementation(() => {
      // Capture the error handler and trigger it.
      const handlers: Record<string, Function> = {}
      mockReq.on.mockImplementation((event: string, handler: Function) => {
        handlers[event] = handler
        return mockReq
      })
      setTimeout(() => {
        handlers['error']?.(new Error('unable to get local issuer certificate'))
      }, 0)
      return mockReq
    })

    const { queryApiSafeText } = await import('../../../../src/utils/api.mts')
    const result = await queryApiSafeText('test/path', 'test request')

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.cause).toContain('unable to get local issuer certificate')
    }
  })

  it('should pass request body for POST requests through https.request', async () => {
    const caCerts = ['ROOT_CERT', 'EXTRA_CERT']
    mockGetExtraCaCerts.mockReturnValue(caCerts)

    const mockReq = {
      end: vi.fn(),
      on: vi.fn(),
      write: vi.fn(),
    }

    mockHttpsRequest.mockImplementation(
      (_url: string, _opts: unknown, callback: RequestCallback) => {
        setTimeout(() => {
          const mockRes = {
            pause: vi.fn(),
            resume: vi.fn(),
            headers: { 'content-type': 'application/json' },
            on: vi.fn(),
            statusCode: 200,
            statusMessage: 'OK',
          }
          const handlers: Record<string, Function> = {}
          mockRes.on.mockImplementation((event: string, handler: Function) => {
            handlers[event] = handler
            return mockRes
          })
          callback(mockRes)
          handlers['data']?.(Buffer.from('{"result":"ok"}'))
          handlers['end']?.()
        }, 0)
        return mockReq
      },
    )

    const { sendApiRequest } = await import('../../../../src/utils/api.mts')
    const result = await sendApiRequest('test/path', {
      body: { key: 'value' },
      method: 'POST',
    })

    // Verify body was written to the request.
    expect(mockReq.write).toHaveBeenCalledWith('{"key":"value"}')
    expect(result.ok).toBe(true)
  })

  it('should handle multi-value response headers from https.request', async () => {
    const caCerts = ['ROOT_CERT', 'EXTRA_CERT']
    mockGetExtraCaCerts.mockReturnValue(caCerts)

    const mockReq = {
      end: vi.fn(),
      on: vi.fn(),
      write: vi.fn(),
    }

    mockHttpsRequest.mockImplementation(
      (_url: string, _opts: unknown, callback: RequestCallback) => {
        setTimeout(() => {
          const mockRes = {
            pause: vi.fn(),
            resume: vi.fn(),
            headers: {
              'content-type': 'text/plain',
              'set-cookie': ['a=1', 'b=2'],
            },
            on: vi.fn(),
            statusCode: 200,
            statusMessage: 'OK',
          }
          const handlers: Record<string, Function> = {}
          mockRes.on.mockImplementation((event: string, handler: Function) => {
            handlers[event] = handler
            return mockRes
          })
          callback(mockRes as any)
          handlers['data']?.(Buffer.from('ok'))
          handlers['end']?.()
        }, 0)
        return mockReq
      },
    )

    const { queryApiSafeText } = await import('../../../../src/utils/api.mts')
    const result = await queryApiSafeText('test/path')

    expect(result.ok).toBe(true)
  })

  it('should set Content-Length header for POST requests through https.request', async () => {
    const caCerts = ['ROOT_CERT', 'EXTRA_CERT']
    mockGetExtraCaCerts.mockReturnValue(caCerts)

    const mockReq = {
      end: vi.fn(),
      on: vi.fn(),
      write: vi.fn(),
    }

    mockHttpsRequest.mockImplementation(
      (_url: string, _opts: unknown, callback: RequestCallback) => {
        setTimeout(() => {
          const mockRes = {
            pause: vi.fn(),
            resume: vi.fn(),
            headers: { 'content-type': 'application/json' },
            on: vi.fn(),
            statusCode: 200,
            statusMessage: 'OK',
          }
          const handlers: Record<string, Function> = {}
          mockRes.on.mockImplementation((event: string, handler: Function) => {
            handlers[event] = handler
            return mockRes
          })
          callback(mockRes)
          handlers['data']?.(Buffer.from('{"result":"ok"}'))
          handlers['end']?.()
        }, 0)
        return mockReq
      },
    )

    const { sendApiRequest } = await import('../../../../src/utils/api.mts')
    await sendApiRequest('test/path', {
      body: { key: 'value' },
      method: 'POST',
    })

    // Verify Content-Length header was set in the request options.
    const callArgs = mockHttpsRequest.mock.calls[0]
    const requestHeaders = callArgs[1].headers
    expect(requestHeaders['content-length']).toBe(
      String(Buffer.byteLength('{"key":"value"}')),
    )
  })

  it('accepts a 204 response to a Jira issue update', async () => {
    const resume = vi.fn()
    mockHttpsRequest.mockImplementationOnce((_url, _options, callback) => {
      callback({ statusCode: 204, headers: {}, resume })
      return { on: vi.fn(), end: vi.fn() }
    })
    const { apiFetch } = await import('../../../../src/utils/api.mts')
    const response = await apiFetch(
      'https://jira.example/rest/api/3/issue/SEC-1',
      { method: 'PUT' },
    )
    expect(response.status).toBe(204)
    expect(response.body).toBeNull()
    expect(resume).toHaveBeenCalledOnce()
  })

  it('should follow redirects in https.request path', async () => {
    const caCerts = ['ROOT_CERT', 'EXTRA_CERT']
    mockGetExtraCaCerts.mockReturnValue(caCerts)

    const mockReq = {
      end: vi.fn(),
      on: vi.fn(),
      write: vi.fn(),
    }

    // First call: return a 302 redirect.
    mockHttpsRequest.mockImplementationOnce(
      (_url: string, _opts: unknown, callback: RequestCallback) => {
        setTimeout(() => {
          const mockRes = {
            pause: vi.fn(),
            headers: { location: 'https://api.socket.dev/v0/redirected' },
            on: vi.fn(),
            resume: vi.fn(),
            statusCode: 302,
            statusMessage: 'Found',
          }
          callback(mockRes as any)
        }, 0)
        return mockReq
      },
    )

    // Second call: return the actual response.
    mockHttpsRequest.mockImplementationOnce(
      (_url: string, _opts: unknown, callback: RequestCallback) => {
        setTimeout(() => {
          const mockRes = {
            pause: vi.fn(),
            resume: vi.fn(),
            headers: { 'content-type': 'text/plain' },
            on: vi.fn(),
            statusCode: 200,
            statusMessage: 'OK',
          }
          const handlers: Record<string, Function> = {}
          mockRes.on.mockImplementation((event: string, handler: Function) => {
            handlers[event] = handler
            return mockRes
          })
          callback(mockRes)
          handlers['data']?.(Buffer.from('redirected response'))
          handlers['end']?.()
        }, 0)
        return mockReq
      },
    )

    const { queryApiSafeText } = await import('../../../../src/utils/api.mts')
    const result = await queryApiSafeText('test/path', 'test request')

    // Should have made two https requests: original and redirect.
    expect(mockHttpsRequest).toHaveBeenCalledTimes(2)
    // Second call should be to the redirected URL.
    expect(mockHttpsRequest.mock.calls[1][0]).toBe(
      'https://api.socket.dev/v0/redirected',
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.data).toBe('redirected response')
    }
  })

  it('should strip Authorization header on cross-origin redirects', async () => {
    const caCerts = ['ROOT_CERT', 'EXTRA_CERT']
    mockGetExtraCaCerts.mockReturnValue(caCerts)

    const mockReq = {
      end: vi.fn(),
      on: vi.fn(),
      write: vi.fn(),
    }

    // First call: return a 302 redirect to a different origin.
    mockHttpsRequest.mockImplementationOnce(
      (_url: string, _opts: unknown, callback: RequestCallback) => {
        setTimeout(() => {
          const mockRes = {
            pause: vi.fn(),
            headers: { location: 'https://cdn.example.com/file' },
            on: vi.fn(),
            resume: vi.fn(),
            statusCode: 302,
            statusMessage: 'Found',
          }
          callback(mockRes as any)
        }, 0)
        return mockReq
      },
    )

    // Second call: return the actual response from the CDN.
    mockHttpsRequest.mockImplementationOnce(
      (_url: string, _opts: unknown, callback: RequestCallback) => {
        setTimeout(() => {
          const mockRes = {
            pause: vi.fn(),
            resume: vi.fn(),
            headers: { 'content-type': 'text/plain' },
            on: vi.fn(),
            statusCode: 200,
            statusMessage: 'OK',
          }
          const handlers: Record<string, Function> = {}
          mockRes.on.mockImplementation((event: string, handler: Function) => {
            handlers[event] = handler
            return mockRes
          })
          callback(mockRes)
          handlers['data']?.(Buffer.from('cdn response'))
          handlers['end']?.()
        }, 0)
        return mockReq
      },
    )

    const { apiFetch } = await import('../../../../src/utils/api.mts')
    await apiFetch('https://api.github.com/repos/test/contents', {
      headers: {
        Authorization: 'Bearer ghp_secret',
        Cookie: 'session=secret',
        'Proxy-Authorization': 'Basic c2VjcmV0',
        'Content-Type': 'application/json',
      },
    })

    // First request should have Authorization header.
    const firstCallHeaders = (mockHttpsRequest.mock.calls[0][1] as any).headers
    expect(firstCallHeaders['Authorization']).toBe('Bearer ghp_secret')

    // Second request (cross-origin redirect) should NOT have Authorization.
    const secondCallHeaders = (mockHttpsRequest.mock.calls[1][1] as any).headers
    expect(secondCallHeaders['Authorization']).toBeUndefined()
    expect(secondCallHeaders['Cookie']).toBeUndefined()
    expect(secondCallHeaders['Proxy-Authorization']).toBeUndefined()
    // Non-sensitive headers should still be present.
    expect(secondCallHeaders['Content-Type']).toBe('application/json')
  })

  it('should preserve Authorization header on same-origin redirects', async () => {
    const caCerts = ['ROOT_CERT', 'EXTRA_CERT']
    mockGetExtraCaCerts.mockReturnValue(caCerts)

    const mockReq = {
      end: vi.fn(),
      on: vi.fn(),
      write: vi.fn(),
    }

    // First call: return a 302 redirect to the same origin.
    mockHttpsRequest.mockImplementationOnce(
      (_url: string, _opts: unknown, callback: RequestCallback) => {
        setTimeout(() => {
          const mockRes = {
            pause: vi.fn(),
            headers: { location: '/v0/other-path' },
            on: vi.fn(),
            resume: vi.fn(),
            statusCode: 302,
            statusMessage: 'Found',
          }
          callback(mockRes as any)
        }, 0)
        return mockReq
      },
    )

    // Second call: return the actual response.
    mockHttpsRequest.mockImplementationOnce(
      (_url: string, _opts: unknown, callback: RequestCallback) => {
        setTimeout(() => {
          const mockRes = {
            pause: vi.fn(),
            resume: vi.fn(),
            headers: { 'content-type': 'text/plain' },
            on: vi.fn(),
            statusCode: 200,
            statusMessage: 'OK',
          }
          const handlers: Record<string, Function> = {}
          mockRes.on.mockImplementation((event: string, handler: Function) => {
            handlers[event] = handler
            return mockRes
          })
          callback(mockRes)
          handlers['data']?.(Buffer.from('same-origin response'))
          handlers['end']?.()
        }, 0)
        return mockReq
      },
    )

    const { apiFetch } = await import('../../../../src/utils/api.mts')
    await apiFetch('https://api.github.com/repos/test/contents', {
      headers: {
        Authorization: 'Bearer ghp_secret',
      },
    })

    // Both requests should have Authorization since same origin.
    const firstCallHeaders = (mockHttpsRequest.mock.calls[0][1] as any).headers
    expect(firstCallHeaders['Authorization']).toBe('Bearer ghp_secret')

    const secondCallHeaders = (mockHttpsRequest.mock.calls[1][1] as any).headers
    expect(secondCallHeaders['Authorization']).toBe('Bearer ghp_secret')
  })

  it('stops at the first redirect when redirects are forbidden', async () => {
    stubHttpsResponse({ statusCode: 302, headers: { location: '/redirected' } })
    const { apiFetch } = await import('../../../../src/utils/api.mts')
    await expect(
      apiFetch('https://api.socket.dev/start', { rejectRedirects: true }),
    ).rejects.toMatchObject({
      message: 'Redirects are not allowed for this request',
    })
    expect(mockHttpsRequest).toHaveBeenCalledOnce()
  })

  it('stops following redirects after the configured redirect limit', async () => {
    let redirectIndex = 0
    mockHttpsRequest.mockImplementation(
      (_url: string, _opts: unknown, callback: RequestCallback) => {
        const current = redirectIndex
        redirectIndex += 1
        const request = { end: vi.fn(), on: vi.fn(), write: vi.fn() }
        queueMicrotask(() => {
          callback({
            headers: { location: `/redirect/${current + 1}` },
            on: vi.fn(),
            resume: vi.fn(),
            statusCode: 302,
            statusMessage: 'Found',
          } as any)
        })
        return request
      },
    )

    const { apiFetch } = await import('../../../../src/utils/api.mts')
    await expect(
      apiFetch('https://api.socket.dev/start'),
    ).rejects.toMatchObject({
      message: 'Maximum redirect limit reached',
    })
    expect(mockHttpsRequest).toHaveBeenCalledTimes(21)
  })

  it('destroys a stalled request when its configured timeout fires', async () => {
    const handlers: Record<string, Function> = {}
    const request = {
      destroy: vi.fn(error => handlers['error']?.(error)),
      end: vi.fn(),
      on: vi.fn((event: string, handler: Function) => {
        handlers[event] = handler
        return request
      }),
      write: vi.fn(),
    }
    mockHttpsRequest.mockImplementationOnce(() => request)
    const { apiFetch } = await import('../../../../src/utils/api.mts')
    const result = apiFetch('https://api.socket.dev/stalled', { timeout: 25 })
    handlers['timeout']?.()

    await expect(result).rejects.toMatchObject({
      code: 'ETIMEDOUT',
      message: 'Socket API request timed out after 25 ms',
    })
    expect(request.destroy).toHaveBeenCalledOnce()
  })
})

describe('apiFetch proxy support', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
    mockGetConfigValueOrUndef.mockReturnValue(undefined)
    mockIsConfigFromFlag.mockReturnValue(false)
    mockGetExtraCaCerts.mockReturnValue(undefined)
    mockGetDefaultProxyUrl.mockReturnValue(undefined)
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('should route direct API calls through the configured proxy', async () => {
    mockGetDefaultProxyUrl.mockReturnValue('http://proxy.example.com:8080')
    stubHttpsResponse()

    const { queryApiSafeText } = await import('../../../../src/utils/api.mts')
    const result = await queryApiSafeText('test/path')

    expect(MockHttpsProxyAgent).toHaveBeenCalledTimes(1)
    expect(MockHttpsProxyAgent.mock.calls[0]?.[0]).toMatchObject({
      proxy: 'http://proxy.example.com:8080',
    })
    expect(MockHttpsAgent).not.toHaveBeenCalled()
    const callArgs = mockHttpsRequest.mock.calls[0]
    expect(callArgs[1].agent).toMatchObject({ _isHttpsProxyAgent: true })
    expect(result.ok).toBe(true)
  })

  it('should trust extra CA certs on the destination and the proxy hop', async () => {
    const caCerts = ['ROOT_CERT', 'EXTRA_CERT']
    mockGetDefaultProxyUrl.mockReturnValue('https://proxy.example.com:8443')
    mockGetExtraCaCerts.mockReturnValue(caCerts)
    stubHttpsResponse()

    const { queryApiSafeText } = await import('../../../../src/utils/api.mts')
    await queryApiSafeText('test/path')

    expect(MockHttpsProxyAgent.mock.calls[0]?.[0]).toMatchObject({
      ca: caCerts,
      proxy: 'https://proxy.example.com:8443',
      proxyRequestOptions: { ca: caCerts },
    })
  })

  it('should use a plain agent when no proxy is configured', async () => {
    stubHttpsResponse()

    const { queryApiSafeText } = await import('../../../../src/utils/api.mts')
    await queryApiSafeText('test/path')

    expect(MockHttpsProxyAgent).not.toHaveBeenCalled()
    expect(MockHttpsAgent).toHaveBeenCalledTimes(1)
  })
})

describe('Socket API query and write results', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
    mockGetConfigValueOrUndef.mockReturnValue(undefined)
    mockIsConfigFromFlag.mockReturnValue(false)
    mockGetExtraCaCerts.mockReturnValue(undefined)
    mockGetDefaultProxyUrl.mockReturnValue(undefined)
    mockResolveDefaultApiToken.mockResolvedValue('test-api-token')
    mockGetRequirements.mockReturnValue({ api: {} })
    mockGetRequirementsKey.mockReturnValue('')
  })

  it('retains an accepted HTTP status for callers that poll asynchronous results', async () => {
    stubHttpsResponse({
      body: 'scan pending',
      statusCode: 202,
      statusMessage: 'Accepted',
    })
    const { queryApiSafeTextWithStatus } = await import(
      '../../../../src/utils/api.mts'
    )

    const result = await queryApiSafeTextWithStatus('scan/status')

    expect(result).toEqual({
      ok: true,
      data: { status: 202, text: 'scan pending' },
    })
  })

  it('returns an authentication error when token resolution fails', async () => {
    mockResolveDefaultApiToken.mockRejectedValue(new Error('token expired'))
    const { queryApiSafeTextWithStatus } = await import(
      '../../../../src/utils/api.mts'
    )

    await expect(queryApiSafeTextWithStatus('scan/status')).resolves.toEqual({
      ok: false,
      message: 'Authentication Error',
      cause: 'token expired',
    })
    expect(mockHttpsRequest).not.toHaveBeenCalled()
  })

  it('returns a user-facing failure when authentication resolves without a token', async () => {
    mockResolveDefaultApiToken.mockResolvedValue(undefined)
    const { queryApiSafeTextWithStatus } = await import(
      '../../../../src/utils/api.mts'
    )

    await expect(
      queryApiSafeTextWithStatus('scan/status'),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Authentication Error',
      cause: expect.stringContaining('Run `socket login`'),
    })
    expect(mockHttpsRequest).not.toHaveBeenCalled()
  })

  it('surfaces an HTTP error response with the requested endpoint', async () => {
    stubHttpsResponse({
      body: JSON.stringify({ error: { message: 'scan not found' } }),
      headers: { 'content-type': 'application/json' },
      statusCode: 404,
      statusMessage: 'Not Found',
    })
    const { queryApiSafeTextWithStatus } = await import(
      '../../../../src/utils/api.mts'
    )

    await expect(
      queryApiSafeTextWithStatus('scans/missing'),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Socket API error',
      cause: expect.stringContaining('Not Found: scan not found'),
    })
  })

  it('reports malformed JSON with a bounded preview of the server response', async () => {
    const responseText = 'x'.repeat(101)
    stubHttpsResponse({ body: responseText })
    const { queryApiSafeJson } = await import('../../../../src/utils/api.mts')

    await expect(queryApiSafeJson('scan/result')).resolves.toMatchObject({
      ok: false,
      message: 'Server returned invalid JSON',
      cause: expect.stringContaining(`${'x'.repeat(100)}...`),
    })
  })

  it('passes through authentication errors when a JSON query cannot resolve a token', async () => {
    mockResolveDefaultApiToken.mockRejectedValueOnce(new Error('token expired'))
    const { queryApiSafeJson } = await import('../../../../src/utils/api.mts')

    await expect(queryApiSafeJson('scan/result')).resolves.toEqual({
      ok: false,
      message: 'Authentication Error',
      cause: 'token expired',
    })
    expect(mockHttpsRequest).not.toHaveBeenCalled()
  })

  it('sends JSON write bodies with Socket authentication and decodes the response', async () => {
    stubHttpsResponse({
      body: '{"accepted":true}',
      headers: { 'content-type': 'application/json' },
    })
    const { sendApiRequest } = await import('../../../../src/utils/api.mts')

    await expect(
      sendApiRequest<{ accepted: boolean }>('scans', {
        body: { reportId: 'report-1' },
        method: 'POST',
      }),
    ).resolves.toEqual({ ok: true, data: { accepted: true } })

    const [url, options] = mockHttpsRequest.mock.calls[0]!
    expect(url).toBe('https://api.socket.dev/v0/scans')
    expect(options.method).toBe('POST')
    expect(options.headers['Content-Type']).toBe('application/json')
    expect(options.headers.Authorization).toBe(
      `Basic ${btoa('test-api-token:')}`,
    )
    expect(mockHttpsRequest.mock.results[0]?.value.write).toHaveBeenCalledWith(
      '{"reportId":"report-1"}',
    )
  })

  it('returns raw text from authenticated JSON writes for NDJSON endpoints', async () => {
    const ndjson =
      '{"type":"npm","name":"pkg"}\n{"_type":"summary","value":{}}\n'
    stubHttpsResponse({
      body: ndjson,
      headers: { 'content-type': 'application/x-ndjson' },
    })
    const { sendApiRequest } = await import('../../../../src/utils/api.mts')

    await expect(
      sendApiRequest<string>('orgs/my-org/purl?licenseattrib=true', {
        body: { components: [{ purl: 'pkg:npm/pkg@1.0.0' }] },
        method: 'POST',
        responseFormat: 'text',
      }),
    ).resolves.toEqual({ ok: true, data: ndjson })

    const [url, options] = mockHttpsRequest.mock.calls[0]!
    expect(url).toBe(
      'https://api.socket.dev/v0/orgs/my-org/purl?licenseattrib=true',
    )
    expect(options.method).toBe('POST')
    expect(mockHttpsRequest.mock.results[0]?.value.write).toHaveBeenCalledWith(
      '{"components":[{"purl":"pkg:npm/pkg@1.0.0"}]}',
    )
  })

  it('includes the server error and endpoint when a write is rejected', async () => {
    stubHttpsResponse({
      body: JSON.stringify({ error: { message: 'write permission required' } }),
      headers: { 'content-type': 'application/json' },
      statusCode: 403,
      statusMessage: 'Forbidden',
    })
    const { sendApiRequest } = await import('../../../../src/utils/api.mts')

    await expect(
      sendApiRequest('scans', { method: 'POST' }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Socket API error',
      cause: expect.stringContaining(
        'Forbidden: write permission required (reason:',
      ),
    })
  })

  it('reports invalid JSON from a successful write response with the endpoint path', async () => {
    stubHttpsResponse({ body: 'not-json' })
    const { sendApiRequest } = await import('../../../../src/utils/api.mts')

    await expect(
      sendApiRequest('scans/result', { method: 'PUT' }),
    ).resolves.toEqual({
      ok: false,
      message: 'API request failed',
      cause: 'Unexpected error parsing response JSON (path: scans/result)',
    })
  })

  it('returns authentication failures for writes before making an HTTP request', async () => {
    mockResolveDefaultApiToken.mockRejectedValueOnce(
      new Error('credential store unavailable'),
    )
    const { sendApiRequest } = await import('../../../../src/utils/api.mts')

    await expect(sendApiRequest('scans', { method: 'POST' })).resolves.toEqual({
      ok: false,
      message: 'Authentication Error',
      cause: 'credential store unavailable',
    })
    expect(mockHttpsRequest).not.toHaveBeenCalled()

    mockResolveDefaultApiToken.mockResolvedValueOnce(undefined)
    await expect(
      sendApiRequest('scans', { method: 'PUT' }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Authentication Error',
      cause: expect.stringContaining('Run `socket login`'),
    })
    expect(mockHttpsRequest).not.toHaveBeenCalled()
  })

  it('returns a path-specific failure when a write request cannot connect', async () => {
    const handlers: Record<string, Function> = {}
    const request = {
      end: vi.fn(),
      on: vi.fn((event: string, handler: Function) => {
        handlers[event] = handler
        return request
      }),
      write: vi.fn(),
    }
    mockHttpsRequest.mockImplementationOnce(() => {
      queueMicrotask(() =>
        handlers['error']?.(
          Object.assign(new Error('connection refused'), {
            code: 'ECONNREFUSED',
          }),
        ),
      )
      return request
    })
    const { sendApiRequest } = await import('../../../../src/utils/api.mts')

    await expect(
      sendApiRequest('scans/new', {
        description: 'scan creation',
        method: 'POST',
      }),
    ).resolves.toEqual({
      ok: false,
      message: 'API request failed',
      cause: 'Error: connection refused (path: scans/new)',
      data: { code: 'ECONNREFUSED' },
    })
    const constants = await import('../../../../src/constants.mts')
    expect(constants.default.spinner.failAndStop).toHaveBeenCalledWith(
      'An error was thrown while requesting scan creation.',
    )
  })

  it('logs command permissions for an HTTP 403 write response', async () => {
    mockGetRequirements.mockReturnValue({
      api: { 'scan create': { permissions: ['scan:write'] } },
    })
    mockGetRequirementsKey.mockReturnValue('scan create')
    stubHttpsResponse({
      body: JSON.stringify({ error: { message: 'permission denied' } }),
      headers: { 'content-type': 'application/json' },
      statusCode: 403,
      statusMessage: 'Forbidden',
    })
    const { logger } = await import('../../../../src/utils/logger.mts')
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {})
    const { sendApiRequest } = await import('../../../../src/utils/api.mts')

    await expect(
      sendApiRequest('scans', {
        commandPath: 'scan create',
        method: 'POST',
      }),
    ).resolves.toMatchObject({ ok: false, data: { code: 403 } })
    expect(errorSpy).toHaveBeenCalledWith(
      'This command requires the following API permissions:',
    )
    expect(errorSpy).toHaveBeenCalledWith('  - scan:write')
  })

  it('logs command permissions for a forbidden text query', async () => {
    mockGetRequirements.mockReturnValue({
      api: { 'scan create': { permissions: ['scan:write'] } },
    })
    mockGetRequirementsKey.mockReturnValue('scan create')
    stubHttpsResponse({
      body: JSON.stringify({ error: { code: 'missing_scope' } }),
      headers: { 'content-type': 'application/json' },
      statusCode: 403,
      statusMessage: 'Forbidden',
    })
    const { logger } = await import('../../../../src/utils/logger.mts')
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {})
    const { queryApiSafeTextWithStatus } = await import(
      '../../../../src/utils/api.mts'
    )

    await expect(
      queryApiSafeTextWithStatus('scans', undefined, 'scan create'),
    ).resolves.toMatchObject({ ok: false, data: { code: 403 } })
    expect(errorSpy).toHaveBeenCalledWith(
      'This command requires the following API permissions:',
    )
    expect(errorSpy).toHaveBeenCalledWith('  - scan:write')
  })

  it('returns a path-specific result when the API response stream times out while reading', async () => {
    const responseHandlers: Record<string, Function> = {}
    const request = { end: vi.fn(), on: vi.fn(), write: vi.fn() }
    mockHttpsRequest.mockImplementationOnce(
      (_url: string, _opts: unknown, callback: RequestCallback) => {
        const response = {
          pause: vi.fn(),
          resume: vi.fn(),
          headers: {},
          on: vi.fn((event: string, handler: Function) => {
            responseHandlers[event] = handler
            return response
          }),
          statusCode: 200,
          statusMessage: 'OK',
        }
        callback(response)
        responseHandlers['error']?.(
          Object.assign(new Error('response read timed out'), {
            code: 'ETIMEDOUT',
          }),
        )
        return request
      },
    )
    const { queryApiSafeTextWithStatus } = await import(
      '../../../../src/utils/api.mts'
    )

    await expect(
      queryApiSafeTextWithStatus('scans/stream'),
    ).resolves.toMatchObject({
      ok: false,
      message: 'API request failed',
      cause: 'response read timed out (path: scans/stream)',
    })
  })

  it('starts and completes the spinner for a successful described write', async () => {
    stubHttpsResponse({ body: '{"created":true}' })
    const { sendApiRequest } = await import('../../../../src/utils/api.mts')
    const constants = await import('../../../../src/constants.mts')

    await expect(
      sendApiRequest('scans', {
        description: 'scan creation',
        method: 'POST',
      }),
    ).resolves.toEqual({ ok: true, data: { created: true } })
    expect(constants.default.spinner.start).toHaveBeenCalledWith(
      'Requesting scan creation from API...',
    )
    expect(constants.default.spinner.successAndStop).toHaveBeenCalledWith(
      'Received Socket API response (after requesting scan creation).',
    )
  })
})

describe('Socket SDK result handling', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
    mockGetConfigValueOrUndef.mockReturnValue(undefined)
    mockIsOAuthLoginActive.mockReturnValue(false)
  })

  it('stops the supplied spinner after a successful SDK request', async () => {
    const { handleApiCall } = await import('../../../../src/utils/api.mts')
    const spinner = { start: vi.fn(), stop: vi.fn() }

    await expect(
      handleApiCall(
        Promise.resolve({ success: true, status: 200, data: { id: 'org-1' } }),
        { description: 'organization list', spinner },
      ),
    ).resolves.toEqual({ ok: true, data: { id: 'org-1' } })
    expect(spinner.start).toHaveBeenCalledWith(
      'Requesting organization list from API...',
    )
    expect(spinner.stop).toHaveBeenCalledOnce()
  })

  it('preserves SDK status and cause when a no-spinner request fails', async () => {
    const { handleApiCallNoSpinner } = await import(
      '../../../../src/utils/api.mts'
    )

    await expect(
      handleApiCallNoSpinner(
        Promise.resolve({
          success: false,
          status: 403,
          error: 'missing_scope',
          cause: 'write operation denied',
          url: 'https://api.socket.dev/scans',
        }),
        'scan creation',
      ),
    ).resolves.toEqual({
      ok: false,
      message: 'Socket API error',
      cause:
        'missing_scope (reason: write operation denied) (url: https://api.socket.dev/scans)',
      data: { code: 403 },
    })
  })

  it('returns a readable error when the SDK promise rejects', async () => {
    const { handleApiCallNoSpinner } = await import(
      '../../../../src/utils/api.mts'
    )

    await expect(
      handleApiCallNoSpinner(
        Promise.reject(new Error('connection reset')),
        'scan status',
      ),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Socket API error',
      cause: 'Error: connection reset',
    })
  })

  it('uses configured API URLs and falls back to the public endpoint', async () => {
    const constants = await import('../../../../src/constants.mts')
    const { getDefaultApiBaseUrl } = await import(
      '../../../../src/utils/api.mts'
    )

    constants.default.ENV.SOCKET_CLI_API_BASE_URL = ''
    mockGetConfigValueOrUndef.mockReturnValue('https://staging.socket.dev/v0')
    expect(getDefaultApiBaseUrl()).toBe('https://staging.socket.dev/v0')

    mockGetConfigValueOrUndef.mockReturnValue('')
    expect(getDefaultApiBaseUrl()).toBe('https://api.socket.dev/v0/')
  })

  it('explains common HTTP failures and preserves the generic fallback', async () => {
    const { getErrorMessageForHttpStatusCode } = await import(
      '../../../../src/utils/api.mts'
    )

    await expect(getErrorMessageForHttpStatusCode(400)).resolves.toMatch(
      /options passed.*incorrect/i,
    )
    await expect(getErrorMessageForHttpStatusCode(401)).resolves.toMatch(
      /token.*invalid.*expired.*revoked/i,
    )
    await expect(getErrorMessageForHttpStatusCode(404)).resolves.toMatch(
      /not found/i,
    )
    await expect(getErrorMessageForHttpStatusCode(500)).resolves.toMatch(
      /unknown server side problem/i,
    )
    await expect(getErrorMessageForHttpStatusCode(418)).resolves.toMatch(
      /status code 418/i,
    )
  })

  it('reports SDK failures with no error text and with OAuth-specific 403 guidance', async () => {
    const { handleApiCall } = await import('../../../../src/utils/api.mts')
    const spinner = { start: vi.fn(), stop: vi.fn() }

    await expect(
      handleApiCall(
        Promise.resolve({ success: false, status: 500, error: '' }),
        { description: 'scan result', spinner },
      ),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Socket API error',
      cause: 'No error message returned',
      data: { code: 500 },
    })

    mockIsOAuthLoginActive.mockReturnValue(true)
    await expect(
      handleApiCall(
        Promise.resolve({
          success: false,
          status: 403,
          error: 'missing_scope',
          cause: 'write denied',
        }),
        { commandPath: 'repository del' },
      ),
    ).resolves.toMatchObject({
      ok: false,
      cause:
        'missing_scope (reason: write denied) (reason: This sign-in lacks a permission for this command. Check what access the command needs.)',
    })
  })

  it('reports a forbidden SDK response without a command permission lookup', async () => {
    const { handleApiCall } = await import('../../../../src/utils/api.mts')
    const reads = mockGetRequirements.mock.calls.length

    await expect(
      handleApiCall(
        Promise.resolve({ success: false, status: 403, error: 'forbidden' }),
      ),
    ).resolves.toMatchObject({ ok: false, data: { code: 403 } })
    expect(mockGetRequirements).toHaveBeenCalledTimes(reads)
  })

  it('logs permissions for command-specific 403 errors and handles rejected SDK calls', async () => {
    mockGetRequirements.mockReturnValue({
      api: { 'scan create': { permissions: ['scan:write', 'package:read'] } },
    })
    mockGetRequirementsKey.mockReturnValue('scan create')
    const { handleApiCall, handleApiCallNoSpinner } = await import(
      '../../../../src/utils/api.mts'
    )
    const { logger } = await import('../../../../src/utils/logger.mts')
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {})

    await handleApiCall(
      Promise.resolve({
        success: false,
        status: 403,
        error: 'forbidden',
      }),
      { commandPath: 'scan create' },
    )
    expect(errorSpy).toHaveBeenCalledWith(
      'This command requires the following API permissions:',
    )
    expect(errorSpy).toHaveBeenCalledWith('  - scan:write')
    expect(errorSpy).toHaveBeenCalledWith('  - package:read')
    expect(errorSpy).toHaveBeenCalledWith(
      'Please ensure your API token has the required permissions.',
    )

    await expect(
      handleApiCall(Promise.reject(new Error('SDK unavailable')), {
        description: 'repository list',
      }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Socket API error',
      cause: expect.stringContaining('SDK unavailable'),
    })
    await expect(
      handleApiCallNoSpinner(
        Promise.resolve({ success: false, status: 500, error: '' }),
        'scan status',
      ),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Socket API error',
      cause: 'No error message returned',
    })

    await expect(
      handleApiCallNoSpinner(
        Promise.resolve({ success: true, status: 200, data: ['scan-1'] }),
        'scan list',
      ),
    ).resolves.toEqual({ ok: true, data: ['scan-1'] })
  })
})
