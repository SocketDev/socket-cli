import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  rmdir,
  stat,
  writeFile,
} from 'node:fs/promises'
import { Server } from 'node:http'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'

import nock from 'nock'
import { afterEach, describe, expect, it, vi } from 'vitest'

const requestOverride = vi.hoisted(() => vi.fn())

vi.mock(import('node:https'), async original => {
  const https = await original()
  return {
    ...https,
    request: (...args: unknown[]) =>
      requestOverride(...args) ?? Reflect.apply(https.request, undefined, args),
  }
})

vi.mock('open', () => ({
  default: vi.fn().mockRejectedValue(new Error('browser unavailable')),
}))

import {
  OAUTH_ISSUER,
  OAUTH_RESOURCE,
  beginOAuthLogin,
  logoutOAuth,
  oauthCancellationError,
  readOAuthCredentials,
  resolveOAuthAccessToken,
  saveOAuthCredentials,
} from '../../../../src/utils/oauth.mts'

import type { OAuthCredentials } from '../../../../src/utils/oauth.mts'

const requiredScopes = ['packages:list', 'alerts:list', 'threat-feed:list']
const credentials = (expiresAt = Date.now() + 60_000): OAuthCredentials => ({
  version: 1,
  issuer: OAUTH_ISSUER,
  resource: OAUTH_RESOURCE,
  apiOrigin: OAUTH_ISSUER,
  clientId: 'public-client',
  accessToken: 'access-one',
  refreshToken: 'refresh-one',
  expiresAt,
  scopes: requiredScopes,
  tokenEndpoint: `${OAUTH_ISSUER}/v1/oauth2/token`,
  revocationEndpoint: `${OAUTH_ISSUER}/v1/oauth2/revoke`,
})
function mockResourceMetadata(extra: Record<string, unknown> = {}) {
  return nock('https://mcp.socket.dev')
    .get('/.well-known/oauth-protected-resource')
    .reply(200, {
      resource: OAUTH_RESOURCE,
      authorization_servers: [OAUTH_ISSUER],
      scopes_supported: requiredScopes,
      ...extra,
    })
}

function issuerMetadata(overrides: Record<string, unknown> = {}) {
  return {
    issuer: OAUTH_ISSUER,
    authorization_endpoint: `${OAUTH_ISSUER}/v1/oauth2/authorize`,
    token_endpoint: `${OAUTH_ISSUER}/v1/oauth2/token`,
    registration_endpoint: `${OAUTH_ISSUER}/v1/oauth2/register`,
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    ...overrides,
  }
}

const scanResource = `${OAUTH_ISSUER}/`
const scanScopes = [
  ...requiredScopes,
  'repo:list',
  'full-scans:create',
  'full-scans:list',
  'diff-scans:create',
  'diff-scans:list',
]
const scanTokenResponse = {
  access_token: 'scan-access',
  refresh_token: 'scan-refresh',
  token_type: 'Bearer',
  expires_in: 900,
  scope: scanScopes.join(' '),
}

function mockScanIssuer() {
  return nock(OAUTH_ISSUER)
    .get('/.well-known/oauth-authorization-server')
    .reply(200, issuerMetadata({ registration_endpoint: undefined }))
}

function finishAuthorization(authorization: URL) {
  const callback = new URL(authorization.searchParams.get('redirect_uri')!)
  callback.searchParams.set('state', authorization.searchParams.get('state')!)
  callback.searchParams.set('code', 'test-code')
  setTimeout(() => void fetch(callback), 0)
}

function mockDiscoveryAndRegistration(
  registrationBody: Record<string, unknown> = {
    client_id: 'test-client',
    token_endpoint_auth_method: 'none',
  },
) {
  mockDiscoveryWithIssuerMetadata({
    revocation_endpoint: `${OAUTH_ISSUER}/v1/oauth2/revoke`,
  })
  nock(OAUTH_ISSUER).post('/v1/oauth2/register').reply(201, registrationBody)
}

function mockDiscoveryWithIssuerMetadata(
  overrides: Record<string, unknown>,
  status = 200,
) {
  mockResourceMetadata()
  nock(OAUTH_ISSUER)
    .get('/.well-known/oauth-authorization-server')
    .reply(status, issuerMetadata(overrides))
}

function beginLoginWithTokenResponse(
  tokenBody: unknown,
  status = 200,
): Promise<OAuthCredentials> {
  mockDiscoveryAndRegistration()
  nock(OAUTH_ISSUER).post('/v1/oauth2/token').reply(status, tokenBody)
  return beginOAuthLogin({
    openBrowser: false,
    onAuthorizationUrl: url => {
      const authorization = new URL(url)
      const callback = new URL(authorization.searchParams.get('redirect_uri')!)
      callback.searchParams.set(
        'state',
        authorization.searchParams.get('state')!,
      )
      callback.searchParams.set('code', 'test-code')
      setTimeout(() => void fetch(callback), 0)
    },
  })
}
function sendMalformedCallback(redirectUri: string): Promise<number> {
  const redirect = new URL(redirectUri)
  return new Promise((resolve, reject) => {
    const socket = createConnection(Number(redirect.port), '127.0.0.1')
    let response = ''
    socket.on('connect', () => {
      socket.write(
        'GET http://[ HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n',
      )
    })
    socket.on('data', chunk => {
      response += chunk.toString('utf8')
    })
    socket.on('end', () =>
      resolve(Number(response.match(/^HTTP\/1\.1 (\d+)/)?.[1])),
    )
    socket.on('error', reject)
  })
}
let dir: string
afterEach(async () => {
  requestOverride.mockReset()
  nock.cleanAll()
  vi.restoreAllMocks()
  if (dir) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('OAuth credential storage and rotation', () => {
  it('registers a loopback redirect and exchanges an authorization code with PKCE', async () => {
    const resource = nock('https://mcp.socket.dev')
      .get('/.well-known/oauth-protected-resource')
      .reply(200, {
        resource: OAUTH_RESOURCE,
        authorization_servers: [OAUTH_ISSUER],
        scopes_supported: requiredScopes,
      })
    const issuer = nock(OAUTH_ISSUER)
      .get('/.well-known/oauth-authorization-server')
      .reply(200, {
        issuer: OAUTH_ISSUER,
        authorization_endpoint: `${OAUTH_ISSUER}/v1/oauth2/authorize`,
        token_endpoint: `${OAUTH_ISSUER}/v1/oauth2/token`,
        registration_endpoint: `${OAUTH_ISSUER}/v1/oauth2/register`,
        revocation_endpoint: `${OAUTH_ISSUER}/v1/oauth2/revoke`,
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
      })
    let redirect = ''
    let registrationBody = ''
    const registration = nock(OAUTH_ISSUER)
      .post('/v1/oauth2/register')
      .reply(201, (_uri, body) => {
        registrationBody = JSON.stringify(body)
        return { client_id: 'test-client' }
      })
    let tokenBody = ''
    const token = nock(OAUTH_ISSUER)
      .post('/v1/oauth2/token')
      .reply(200, (_uri, body) => {
        tokenBody = String(body)
        return {
          access_token: 'oauth-access',
          token_type: 'Bearer',
          expires_in: 900,
          refresh_token: 'oauth-refresh',
          scope: requiredScopes.join(' '),
        }
      })
    let callbackTask: Promise<void> | undefined
    let codeChallenge = ''
    const resultPromise = beginOAuthLogin({
      openBrowser: false,
      onAuthorizationUrl: url => {
        const auth = new URL(url)
        redirect = auth.searchParams.get('redirect_uri')!
        codeChallenge = auth.searchParams.get('code_challenge')!
        expect(auth.searchParams.get('resource')).toBe(OAUTH_RESOURCE)
        expect(auth.searchParams.get('scope')).toBe(requiredScopes.join(' '))
        expect(auth.searchParams.get('code_challenge_method')).toBe('S256')
        callbackTask = new Promise<void>((resolve, reject) =>
          setTimeout(() => {
            const callback = new URL(redirect)
            void (async () => {
              expect(await sendMalformedCallback(redirect)).toBe(400)
              expect(
                (await fetch(new URL('/not-callback', redirect))).status,
              ).toBe(404)
              expect(
                (
                  await fetch(redirect, {
                    method: 'POST',
                    body: 'ignored',
                  })
                ).status,
              ).toBe(404)
              callback.searchParams.set('state', 'wrong')
              callback.searchParams.set('code', 'ignored')
              expect((await fetch(callback)).status).toBe(400)
              callback.searchParams.set(
                'state',
                auth.searchParams.get('state')!,
              )
              const accepted = fetch(callback)
              const duplicate = fetch(callback)
              expect((await accepted).status).toBe(200)
              expect((await duplicate).status).toBe(410)
            })().then(resolve, reject)
          }, 0),
        )
      },
    })
    const result = await resultPromise
    await callbackTask
    expect(JSON.parse(registrationBody)).toEqual({
      client_name: 'Socket CLI',
      redirect_uris: [redirect],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    })
    const verifier = new URLSearchParams(tokenBody).get('code_verifier')!
    expect(new URLSearchParams(tokenBody).get('resource')).toBe(OAUTH_RESOURCE)
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(
      codeChallenge,
    )
    expect(result.accessToken).toBe('oauth-access')
    expect(
      resource.isDone() &&
        issuer.isDone() &&
        registration.isDone() &&
        token.isDone(),
    ).toBe(true)
  })

  it('requests scan access from the registered CLI client and keeps its audience on refresh', async () => {
    const issuer = mockScanIssuer()
    let exchange = new URLSearchParams()
    const token = nock(OAUTH_ISSUER)
      .post('/v1/oauth2/token')
      .reply(200, (_uri, body) => {
        exchange = new URLSearchParams(String(body))
        return scanTokenResponse
      })
    let authorization: URL | undefined
    const result = await beginOAuthLogin({
      scanAccess: true,
      openBrowser: false,
      onAuthorizationUrl(url) {
        authorization = new URL(url)
        finishAuthorization(authorization)
      },
    })

    expect(authorization?.searchParams.get('client_id')).toBe('socket-cli-scan')
    expect(authorization?.searchParams.get('resource')).toBe(scanResource)
    expect(authorization?.searchParams.get('scope')).toBe(scanScopes.join(' '))
    expect(authorization?.searchParams.get('code_challenge_method')).toBe(
      'S256',
    )
    expect(exchange.get('grant_type')).toBe('authorization_code')
    expect(exchange.get('client_id')).toBe('socket-cli-scan')
    expect(exchange.get('resource')).toBe(scanResource)
    expect(exchange.get('code_verifier')).toBeTruthy()
    expect(result.scopes).toEqual(scanScopes)
    expect(result.resource).toBe(scanResource)
    expect(issuer.isDone() && token.isDone()).toBe(true)

    dir = await mkdtemp(path.join(tmpdir(), 'socket-oauth-'))
    await saveOAuthCredentials(dir, { ...result, expiresAt: Date.now() - 1 })
    let refreshRequest = new URLSearchParams()
    const refresh = nock(OAUTH_ISSUER)
      .post('/v1/oauth2/token')
      .reply(200, (_uri, body) => {
        refreshRequest = new URLSearchParams(String(body))
        return {
          ...scanTokenResponse,
          access_token: 'refreshed-access',
          refresh_token: 'rotated-refresh',
        }
      })

    await expect(resolveOAuthAccessToken(dir)).resolves.toBe('refreshed-access')
    expect(Object.fromEntries(refreshRequest)).toEqual({
      grant_type: 'refresh_token',
      client_id: 'socket-cli-scan',
      refresh_token: 'scan-refresh',
      resource: scanResource,
    })
    expect(readOAuthCredentials(dir)?.scopes).toEqual(scanScopes)
    expect(readOAuthCredentials(dir)?.refreshToken).toBe('rotated-refresh')
    expect(refresh.isDone()).toBe(true)
  })

  it.each([
    ['read-only token', requiredScopes, 'did not grant the required'],
    [
      'wider token',
      [...scanScopes, 'full-scans:delete'],
      'unsupported permissions',
    ],
  ] as const)(
    'rejects a %s for scan sign-in',
    async (_name, scopes, message) => {
      mockScanIssuer()
      nock(OAUTH_ISSUER)
        .post('/v1/oauth2/token')
        .reply(200, { ...scanTokenResponse, scope: scopes.join(' ') })

      await expect(
        beginOAuthLogin({
          scanAccess: true,
          openBrowser: false,
          onAuthorizationUrl: url => finishAuthorization(new URL(url)),
        }),
      ).rejects.toThrow(message)
    },
  )

  it.each([
    { clientId: 'dynamically-registered-client' },
    { scopes: requiredScopes },
    { scopes: [...scanScopes, 'full-scans:delete'] },
  ])(
    'rejects scan credentials with a mismatched client or scope',
    async overrides => {
      dir = await mkdtemp(path.join(tmpdir(), 'socket-oauth-'))
      await expect(
        saveOAuthCredentials(dir, {
          ...credentials(),
          resource: scanResource,
          clientId: 'socket-cli-scan',
          scopes: scanScopes,
          ...overrides,
        }),
      ).rejects.toThrow(/invalid OAuth credentials/i)
    },
  )

  it('stores credentials atomically with private permissions', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'socket-oauth-'))
    await saveOAuthCredentials(dir, credentials())
    expect(readOAuthCredentials(dir)?.accessToken).toBe('access-one')
    if (process.platform !== 'win32') {
      expect((await stat(path.join(dir, 'oauth.json'))).mode & 0o777).toBe(
        0o600,
      )
    }
  })

  it.each([null, []])(
    'rejects malformed saved credentials with %s as the top-level value',
    async value => {
      dir = await mkdtemp(path.join(tmpdir(), 'socket-oauth-'))
      await writeFile(path.join(dir, 'oauth.json'), JSON.stringify(value))
      expect(() => readOAuthCredentials(dir)).toThrow(
        'Saved OAuth credentials are invalid',
      )
    },
  )

  it.each([
    ['an unsupported scope', { scopes: ['packages:list', 'unknown:scope'] }],
    ['an empty refresh token', { refreshToken: '' }],
    ['a non-finite expiry', { expiresAt: Number.NaN }],
  ])('rejects credentials with %s', async (_scenario, overrides) => {
    dir = await mkdtemp(path.join(tmpdir(), 'socket-oauth-'))
    await writeFile(
      path.join(dir, 'oauth.json'),
      JSON.stringify({ ...credentials(), ...overrides }),
    )

    expect(() => readOAuthCredentials(dir)).toThrow(
      'Saved OAuth credentials are invalid',
    )
  })

  it('reports syntactically corrupt credentials with a login recovery hint', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'socket-oauth-'))
    await writeFile(path.join(dir, 'oauth.json'), '{not valid JSON')

    expect(() => readOAuthCredentials(dir)).toThrow(
      'Saved OAuth credentials are corrupt. Run `socket login` again.',
    )
  })

  it.each([null, []])(
    'rejects malformed resource metadata with %s as the top-level value',
    async body => {
      nock('https://mcp.socket.dev')
        .get('/.well-known/oauth-protected-resource')
        .reply(200, body)
      await expect(
        beginOAuthLogin({ openBrowser: false, onAuthorizationUrl: () => {} }),
      ).rejects.toThrow('resource metadata could not be verified')
    },
  )

  it('rejects oversized discovery metadata before starting browser login', async () => {
    const resource = mockResourceMetadata({ padding: 'x'.repeat(256 * 1024) })
    const issuer = nock(OAUTH_ISSUER)
      .get('/.well-known/oauth-authorization-server')
      .reply(200, {})
    const onAuthorizationUrl = vi.fn()
    await expect(
      beginOAuthLogin({ openBrowser: false, onAuthorizationUrl }),
    ).rejects.toThrow()
    expect(resource.isDone()).toBe(true)
    expect(issuer.isDone()).toBe(false)
    expect(onAuthorizationUrl).not.toHaveBeenCalled()
  })

  it.each([
    ['aborted', 'OAuth response ended unexpectedly.'],
    ['error', 'OAuth response could not be read.'],
  ])(
    'reports an interrupted discovery response (%s)',
    async (event, message) => {
      const response = new EventEmitter()
      requestOverride.mockImplementationOnce((_url, _options, receive) => {
        return Object.assign(new EventEmitter(), {
          end() {
            receive(response)
            response.emit(event, new Error('Interrupted response body'))
          },
        })
      })
      const onAuthorizationUrl = vi.fn()
      await expect(
        beginOAuthLogin({ openBrowser: false, onAuthorizationUrl }),
      ).rejects.toThrow(message)
      expect(onAuthorizationUrl).not.toHaveBeenCalled()
    },
  )

  it('cancels an in-flight discovery request before returning a browser URL', async () => {
    const controller = new AbortController()
    nock('https://mcp.socket.dev')
      .get('/.well-known/oauth-protected-resource')
      .reply(() => {
        controller.abort()
        return [200, {}]
      })
    const onAuthorizationUrl = vi.fn()
    await expect(
      beginOAuthLogin({
        openBrowser: false,
        onAuthorizationUrl,
        signal: controller.signal,
      }),
    ).rejects.toThrow(/cancelled/)
    expect(onAuthorizationUrl).not.toHaveBeenCalled()
  })

  it('does not bind a loopback listener if cancellation follows issuer discovery', async () => {
    const controller = new AbortController()
    const reason = new Error('cancelled after discovery')
    const listen = vi.spyOn(Server.prototype, 'listen')
    mockResourceMetadata()
    requestOverride
      .mockImplementationOnce(() => undefined)
      .mockImplementationOnce((_url, _options, receive) => {
        return Object.assign(new EventEmitter(), {
          end() {
            const response = Object.assign(new EventEmitter(), {
              statusCode: 200,
            })
            receive(response)
            response.emit('data', Buffer.from(JSON.stringify(issuerMetadata())))
            response.emit('end')
            queueMicrotask(() => controller.abort(reason))
          },
        })
      })

    try {
      await expect(
        beginOAuthLogin({
          openBrowser: false,
          onAuthorizationUrl: () => {},
          signal: controller.signal,
        }),
      ).rejects.toBe(reason)
      expect(listen).not.toHaveBeenCalled()
    } finally {
      listen.mockRestore()
    }
  })

  it('uses the supplied Error cancellation reason and prefixes other reasons', () => {
    const reason = new Error('stopped by caller')
    const controller = new AbortController()
    controller.abort(reason)
    expect(oauthCancellationError(controller.signal)).toBe(reason)

    const nonErrorController = new AbortController()
    nonErrorController.abort('stopped')
    expect(oauthCancellationError(nonErrorController.signal).message).toBe(
      'Socket browser sign-in: Sign-in was cancelled.',
    )
  })

  it('rejects issuer strings that only contain the trusted issuer as a prefix', async () => {
    nock('https://mcp.socket.dev')
      .get('/.well-known/oauth-protected-resource')
      .reply(200, {
        resource: OAUTH_RESOURCE,
        authorization_servers: [`${OAUTH_ISSUER}.evil.example`],
        scopes_supported: requiredScopes,
      })
    await expect(
      beginOAuthLogin({ openBrowser: false, onAuthorizationUrl: () => {} }),
    ).rejects.toThrow('resource metadata could not be verified')
  })

  it.for([
    {
      scenario: 'a missing endpoint',
      endpoint: undefined,
      expected: 'metadata is invalid',
    },
    {
      scenario: 'a malformed URL',
      endpoint: 'not a URL',
      expected: 'metadata is invalid',
    },
    {
      scenario: 'an untrusted origin',
      endpoint: 'https://evil.example/authorize',
      expected: 'untrusted endpoint',
    },
  ] as const)(
    'rejects issuer metadata containing $scenario',
    async ({ endpoint, expected }) => {
      mockDiscoveryWithIssuerMetadata({ authorization_endpoint: endpoint })

      await expect(
        beginOAuthLogin({ openBrowser: false, onAuthorizationUrl: () => {} }),
      ).rejects.toThrow(expected)
    },
  )

  it('rejects issuer metadata that does not advertise the required OAuth grants', async () => {
    mockDiscoveryWithIssuerMetadata({
      grant_types_supported: ['authorization_code'],
    })

    await expect(
      beginOAuthLogin({ openBrowser: false, onAuthorizationUrl: () => {} }),
    ).rejects.toThrow('issuer metadata is invalid')
  })

  it('rejects malformed JSON from the protected-resource metadata endpoint', async () => {
    nock('https://mcp.socket.dev')
      .get('/.well-known/oauth-protected-resource')
      .reply(200, '{invalid json')

    await expect(
      beginOAuthLogin({ openBrowser: false, onAuthorizationUrl: () => {} }),
    ).rejects.toThrow('OAuth server returned an invalid response')
  })

  it.for([
    {
      scenario: 'redirect URIs that exclude the loopback callback',
      registration: { redirect_uris: ['http://127.0.0.1:1/wrong'] },
    },
    {
      scenario: 'grant types that omit refresh tokens',
      registration: { grant_types: ['authorization_code'] },
    },
    {
      scenario: 'response types that omit authorization codes',
      registration: { response_types: ['token'] },
    },
  ] as const)(
    'rejects a dynamic client registration with $scenario',
    async ({ registration }) => {
      mockDiscoveryAndRegistration({
        client_id: 'test-client',
        ...registration,
      })

      await expect(
        beginOAuthLogin({ openBrowser: false, onAuthorizationUrl: () => {} }),
      ).rejects.toThrow('OAuth client could not be registered')
    },
  )

  it('rejects an OAuth login that starts with an already-aborted signal before making requests', async () => {
    const controller = new AbortController()
    controller.abort(new Error('login canceled before discovery'))

    await expect(
      beginOAuthLogin({
        signal: controller.signal,
        openBrowser: false,
        onAuthorizationUrl: () => {},
      }),
    ).rejects.toThrow('login canceled before discovery')
    expect(nock.pendingMocks()).toEqual([])
  })

  it.for([
    {
      scenario: 'an invalid grant',
      status: 400,
      body: { error: 'invalid_grant' },
      message: 'session expired or was revoked',
    },
    {
      scenario: 'a non-Bearer token',
      status: 200,
      body: {
        access_token: 'access-token',
        token_type: 'Basic',
        expires_in: 900,
        scope: requiredScopes.join(' '),
      },
      message: 'Token exchange failed',
    },
    {
      scenario: 'a non-string scope value',
      status: 200,
      body: {
        access_token: 'access-token',
        token_type: 'Bearer',
        expires_in: 900,
        scope: 42,
      },
      message: 'invalid permissions',
    },
    {
      scenario: 'an unsupported scope',
      status: 200,
      body: {
        access_token: 'access-token',
        token_type: 'Bearer',
        expires_in: 900,
        scope: [...requiredScopes, 'admin:write'].join(' '),
      },
      message: 'unsupported permissions',
    },
    {
      scenario: 'a missing required scope',
      status: 200,
      body: {
        access_token: 'access-token',
        token_type: 'Bearer',
        expires_in: 900,
        scope: 'packages:list',
      },
      message: 'did not grant the required',
    },
  ] as const)(
    'rejects a token response with $scenario',
    async ({ body, message, status }) => {
      await expect(beginLoginWithTokenResponse(body, status)).rejects.toThrow(
        message,
      )
    },
  )

  it('reports a loopback bind error before registering the OAuth client', async () => {
    mockDiscoveryWithIssuerMetadata({})
    vi.spyOn(Server.prototype, 'listen').mockImplementationOnce(function (
      this: Server,
    ) {
      queueMicrotask(() => this.emit('error', new Error('cannot bind')))
      return this
    })
    const onAuthorizationUrl = vi.fn()

    await expect(
      beginOAuthLogin({ openBrowser: false, onAuthorizationUrl }),
    ).rejects.toThrow('Could not start the local callback listener.')
    expect(onAuthorizationUrl).not.toHaveBeenCalled()
  })

  it('reports a loopback listener without an address before registration', async () => {
    mockDiscoveryWithIssuerMetadata({})
    vi.spyOn(Server.prototype, 'address').mockReturnValueOnce(null)
    const onAuthorizationUrl = vi.fn()

    await expect(
      beginOAuthLogin({ openBrowser: false, onAuthorizationUrl }),
    ).rejects.toThrow('Could not start the local callback listener.')
    expect(onAuthorizationUrl).not.toHaveBeenCalled()
  })

  it('rejects authorization denial and closes the loopback listener', async () => {
    mockDiscoveryAndRegistration()
    let callbackUrl = ''
    let state = ''
    const flow = beginOAuthLogin({
      openBrowser: false,
      onAuthorizationUrl: url => {
        const authorization = new URL(url)
        state = authorization.searchParams.get('state')!
        callbackUrl = authorization.searchParams.get('redirect_uri')!
        setTimeout(() => {
          const callback = new URL(callbackUrl)
          callback.searchParams.set('state', state)
          callback.searchParams.set('error', 'access_denied')
          void fetch(callback)
        }, 0)
      },
    })
    await expect(flow).rejects.toThrow('Authorization was declined')
    const after = new URL(callbackUrl)
    after.searchParams.set('state', state)
    after.searchParams.set('code', 'late')
    await expect(fetch(after)).rejects.toThrow()
  })

  it('cancels after binding and closes the loopback listener', async () => {
    mockDiscoveryAndRegistration()
    const controller = new AbortController()
    let callbackUrl = ''
    const flow = beginOAuthLogin({
      signal: controller.signal,
      openBrowser: false,
      onAuthorizationUrl: url => {
        callbackUrl = new URL(url).searchParams.get('redirect_uri')!
        controller.abort(new Error('user cancelled'))
      },
    })
    await expect(flow).rejects.toThrow('user cancelled')
    const callback = new URL(callbackUrl)
    callback.searchParams.set('state', 'late')
    callback.searchParams.set('code', 'late')
    await expect(fetch(callback)).rejects.toThrow()
  })

  it('accepts manual completion after the browser opener fails', async () => {
    mockDiscoveryAndRegistration()
    nock(OAUTH_ISSUER)
      .post('/v1/oauth2/token')
      .reply(200, {
        access_token: 'oauth-access',
        token_type: 'Bearer',
        expires_in: 900,
        refresh_token: 'oauth-refresh',
        scope: requiredScopes.join(' '),
      })
    let callbackTask: Promise<Response> | undefined
    const result = await beginOAuthLogin({
      onAuthorizationUrl: url => {
        const authorization = new URL(url)
        const callback = new URL(
          authorization.searchParams.get('redirect_uri')!,
        )
        callback.searchParams.set(
          'state',
          authorization.searchParams.get('state')!,
        )
        callback.searchParams.set('code', 'manual-code')
        callbackTask = new Promise(resolve =>
          setTimeout(() => resolve(fetch(callback)), 0),
        )
      },
    })
    expect((await callbackTask)?.status).toBe(200)
    expect(result.accessToken).toBe('oauth-access')
  })

  it('times out a pending browser flow and closes the callback listener', async () => {
    mockDiscoveryAndRegistration()
    vi.useFakeTimers()
    try {
      let callbackUrl = ''
      let announce!: () => void
      const announced = new Promise<void>(resolve => {
        announce = resolve
      })
      const flow = beginOAuthLogin({
        openBrowser: false,
        onAuthorizationUrl: url => {
          callbackUrl = new URL(url).searchParams.get('redirect_uri')!
          announce()
        },
      })
      await announced
      const rejected = expect(flow).rejects.toThrow('Sign-in timed out')
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      await rejected
      const callback = new URL(callbackUrl)
      callback.searchParams.set('state', 'late')
      callback.searchParams.set('code', 'late')
      await expect(fetch(callback)).rejects.toThrow()
    } finally {
      vi.useRealTimers()
    }
  })

  it('coordinates refresh and persists the rotated token before returning', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'socket-oauth-'))
    await saveOAuthCredentials(dir, credentials(Date.now() - 1))
    let refreshBody = ''
    let receivedRefresh!: () => void
    const refreshReceived = new Promise<void>(resolve => {
      receivedRefresh = resolve
    })
    let releaseResponse!: () => void
    const responseReleased = new Promise<void>(resolve => {
      releaseResponse = resolve
    })
    const refresh = nock(OAUTH_ISSUER)
      .post('/v1/oauth2/token')
      .reply(200, async (_uri, body) => {
        refreshBody = String(body)
        receivedRefresh()
        await responseReleased
        return {
          access_token: 'access-two',
          token_type: 'Bearer',
          expires_in: 900,
          refresh_token: 'refresh-two',
          scope: requiredScopes.join(' '),
        }
      })
    const first = resolveOAuthAccessToken(dir)
    await refreshReceived
    const second = resolveOAuthAccessToken(dir)
    releaseResponse()
    const tokens = await Promise.all([first, second])
    expect(tokens).toEqual(['access-two', 'access-two'])
    expect(new URLSearchParams(refreshBody).get('resource')).toBe(
      OAUTH_RESOURCE,
    )
    expect(readOAuthCredentials(dir)?.refreshToken).toBe('refresh-two')
    expect(refresh.isDone()).toBe(true)
  })

  it('does not replay a rotating refresh token after an ambiguous failure', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'socket-oauth-'))
    await saveOAuthCredentials(dir, credentials(Date.now() - 1))
    nock(OAUTH_ISSUER)
      .post('/v1/oauth2/token')
      .replyWithError('connection reset')
    await expect(resolveOAuthAccessToken(dir)).rejects.toThrow(
      'OAuth request failed',
    )
    expect(readOAuthCredentials(dir)?.refreshToken).toBeUndefined()
    await expect(resolveOAuthAccessToken(dir)).rejects.toThrow(
      'session expired',
    )
  })

  it('preserves the refresh token when resolution starts pre-aborted', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'socket-oauth-'))
    await saveOAuthCredentials(dir, credentials(Date.now() - 1))
    const before = await readFile(path.join(dir, 'oauth.json'), 'utf8')
    const controller = new AbortController()
    controller.abort(new Error('cancelled before start'))
    await expect(
      resolveOAuthAccessToken(dir, { signal: controller.signal }),
    ).rejects.toThrow('cancelled before start')
    expect(await readFile(path.join(dir, 'oauth.json'), 'utf8')).toBe(before)
  })

  it('asks the user to sign in again when an expired session has no refresh token', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'socket-oauth-'))
    const expiredWithoutRefresh = credentials(Date.now() - 1)
    delete (expiredWithoutRefresh as Partial<OAuthCredentials>).refreshToken
    await saveOAuthCredentials(dir, expiredWithoutRefresh)

    await expect(resolveOAuthAccessToken(dir)).rejects.toThrow(
      'The saved session expired. Run `socket login` again.',
    )
    expect(readOAuthCredentials(dir)?.refreshToken).toBeUndefined()
  })

  it('does not refresh after the saved session is removed while waiting for its lock', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'socket-oauth-'))
    await saveOAuthCredentials(dir, credentials(Date.now() - 1))
    const lock = path.join(dir, 'oauth.json.lock')
    await mkdir(lock)
    const pending = resolveOAuthAccessToken(dir)
    await new Promise(resolve => setTimeout(resolve, 0))
    await rm(path.join(dir, 'oauth.json'))
    await rmdir(lock)

    await expect(pending).rejects.toThrow(
      'The saved session was removed. Run `socket login` again.',
    )
    expect(nock.pendingMocks()).toEqual([])
  })

  it('cancels while waiting for the refresh lock without consuming the refresh token', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'socket-oauth-'))
    await saveOAuthCredentials(dir, credentials(Date.now() - 1))
    await mkdir(path.join(dir, 'oauth.json.lock'))
    const controller = new AbortController()
    const pending = resolveOAuthAccessToken(dir, { signal: controller.signal })
    controller.abort(new Error('cancelled while waiting'))
    await expect(pending).rejects.toThrow('cancelled while waiting')
    expect(readOAuthCredentials(dir)?.refreshToken).toBe('refresh-one')
    expect((await stat(path.join(dir, 'oauth.json.lock'))).isDirectory()).toBe(
      true,
    )
  })

  it('retains the refresh token if cancelled while acquiring an available lock', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'socket-oauth-'))
    await saveOAuthCredentials(dir, credentials(Date.now() - 1))
    const controller = new AbortController()
    const pending = resolveOAuthAccessToken(dir, { signal: controller.signal })
    const cancellation = new Error('cancelled while acquiring lock')
    controller.abort(cancellation)

    await expect(pending).rejects.toBe(cancellation)
    expect(readOAuthCredentials(dir)?.refreshToken).toBe('refresh-one')
    await expect(stat(path.join(dir, 'oauth.json.lock'))).rejects.toMatchObject(
      { code: 'ENOENT' },
    )
  })

  it('releases an acquired refresh lock when cancellation arrives before use', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'socket-oauth-'))
    await saveOAuthCredentials(dir, credentials(Date.now() - 1))
    const controller = new AbortController()
    const reason = new Error('cancelled just after acquiring lock')
    const lock = path.join(dir, 'oauth.json.lock')
    const makeDirectory = fs.mkdir.bind(fs)
    const makeLock = vi
      .spyOn(fs, 'mkdir')
      .mockImplementationOnce((...args) => makeDirectory(...args))
      .mockImplementationOnce(async (target, options) => {
        expect(target).toBe(lock)
        await makeDirectory(target, options)
        controller.abort(reason)
        return undefined
      })

    try {
      await expect(
        resolveOAuthAccessToken(dir, { signal: controller.signal }),
      ).rejects.toBe(reason)
      expect(readOAuthCredentials(dir)?.refreshToken).toBe('refresh-one')
      await expect(stat(lock)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      makeLock.mockRestore()
    }
  })

  it('handles cancellation that arrives during a refresh-lock wait', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'socket-oauth-'))
    await saveOAuthCredentials(dir, credentials(Date.now() - 1))
    await mkdir(path.join(dir, 'oauth.json.lock'))
    const controller = new AbortController()
    const pending = resolveOAuthAccessToken(dir, { signal: controller.signal })
    const cancellation = new Error('cancelled during lock wait')
    setTimeout(() => controller.abort(cancellation), 10)

    await expect(pending).rejects.toBe(cancellation)
    expect(readOAuthCredentials(dir)?.refreshToken).toBe('refresh-one')
    expect((await stat(path.join(dir, 'oauth.json.lock'))).isDirectory()).toBe(
      true,
    )
  })

  it('rejects a storage error while acquiring the credential lock', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'socket-oauth-'))
    await saveOAuthCredentials(dir, credentials(Date.now() - 1))
    const original = await readFile(path.join(dir, 'oauth.json'), 'utf8')
    const lock = path.join(dir, 'oauth.json.lock')
    const createDirectory = vi.spyOn(fs, 'mkdir')
    const error = Object.assign(new Error('Storage full'), { code: 'ENOSPC' })
    createDirectory
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(error)
    try {
      await expect(resolveOAuthAccessToken(dir)).rejects.toBe(error)
      expect(await readFile(path.join(dir, 'oauth.json'), 'utf8')).toBe(
        original,
      )
      expect(createDirectory).toHaveBeenCalledWith(lock, { mode: 0o700 })
    } finally {
      createDirectory.mockRestore()
    }
  })

  it('preserves credentials and the existing lock after logout lock timeout', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'socket-oauth-'))
    await saveOAuthCredentials(dir, credentials())
    const original = await readFile(path.join(dir, 'oauth.json'), 'utf8')
    const lock = path.join(dir, 'oauth.json.lock')
    await mkdir(lock)
    let clock = 0
    const now = vi.spyOn(Date, 'now').mockImplementation(() => {
      clock += 61_000
      return clock
    })

    try {
      await expect(logoutOAuth(dir)).rejects.toThrow(
        'After confirming no other Socket CLI process is running, remove this lock directory and retry.',
      )
      expect(await readFile(path.join(dir, 'oauth.json'), 'utf8')).toBe(
        original,
      )
      expect((await stat(lock)).isDirectory()).toBe(true)
    } finally {
      now.mockRestore()
    }
  })

  it('clears corrupt credentials during logout', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'socket-oauth-'))
    await writeFile(path.join(dir, 'oauth.json'), '{bad json')
    const result = await logoutOAuth(dir)
    expect(result.warning).toContain('invalid')
    await expect(readFile(path.join(dir, 'oauth.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('removes local credentials when remote sign-out starts cancelled', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'socket-oauth-'))
    await saveOAuthCredentials(dir, credentials())
    const response = await logoutOAuth(dir, { signal: AbortSignal.abort() })
    expect(response).toEqual({
      revoked: false,
      warning: 'Remote session revocation was not confirmed.',
    })
    expect(readOAuthCredentials(dir)).toBeUndefined()
    expect(requestOverride).not.toHaveBeenCalled()
  })

  it('removes local credentials even when remote revocation fails', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'socket-oauth-'))
    await saveOAuthCredentials(dir, credentials())
    nock(OAUTH_ISSUER).post('/v1/oauth2/revoke').reply(503, '')
    const result = await logoutOAuth(dir)
    expect(result.revoked).toBe(false)
    expect(result.warning).toContain('not confirmed')
    expect(readOAuthCredentials(dir)).toBeUndefined()
  })

  it('removes local credentials when the remote revocation request cannot connect', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'socket-oauth-'))
    await saveOAuthCredentials(dir, credentials())
    nock(OAUTH_ISSUER)
      .post('/v1/oauth2/revoke')
      .replyWithError('connection refused')

    await expect(logoutOAuth(dir)).resolves.toEqual({
      revoked: false,
      warning: 'Remote session revocation was not confirmed.',
    })
    expect(readOAuthCredentials(dir)).toBeUndefined()
  })

  it('removes a saved session locally when it has no remote revocation endpoint', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'socket-oauth-'))
    const saved = credentials()
    delete (saved as Partial<OAuthCredentials>).revocationEndpoint
    await saveOAuthCredentials(dir, saved)

    await expect(logoutOAuth(dir)).resolves.toEqual({
      revoked: false,
      warning: 'Remote session revocation was not confirmed.',
    })
    expect(readOAuthCredentials(dir)).toBeUndefined()
    expect(nock.pendingMocks()).toEqual([])
  })

  it('does not resolve an access token when there is no saved session', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'socket-oauth-'))

    await expect(resolveOAuthAccessToken(dir)).resolves.toBeUndefined()
  })

  it('returns a saved access token while it remains valid without refreshing', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'socket-oauth-'))
    await saveOAuthCredentials(dir, credentials(Date.now() + 60_000))

    await expect(resolveOAuthAccessToken(dir)).resolves.toBe('access-one')
    expect(nock.pendingMocks()).toEqual([])
  })

  it('refuses to save a session with an untrusted token endpoint', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'socket-oauth-'))
    const invalid = {
      ...credentials(),
      tokenEndpoint: 'https://evil.example/token',
    }

    await expect(saveOAuthCredentials(dir, invalid)).rejects.toThrow(
      'Refusing to save invalid OAuth credentials',
    )
    await expect(readFile(path.join(dir, 'oauth.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })
})
