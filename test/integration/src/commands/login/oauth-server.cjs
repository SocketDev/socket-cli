'use strict'

const path = require('node:path')

const nock = require('nock')

nock.disableNetConnect()

// test:prepare bakes VITEST into the bundle. Exercise real telemetry startup
// in this child process only, with all outbound requests blocked by Nock.
const constants = require(
  path.join(path.dirname(process.argv[1]), 'constants.js'),
)
const { ENV } = constants.default
if (ENV.VITEST) {
  constants.default = Object.create(constants.default, {
    ENV: { value: { ...ENV, VITEST: false } },
  })
}

const issuer = 'https://api.socket.dev'
const work = { id: 'work', slug: 'work', name: 'Work', plan: 'enterprise' }
const scopes = ['packages:list', 'alerts:list', 'threat-feed:list']

nock('https://mcp.socket.dev')
  .get('/.well-known/oauth-protected-resource')
  .reply(200, {
    resource: 'https://mcp.socket.dev/',
    authorization_servers: [issuer],
    scopes_supported: scopes,
  })

nock(issuer)
  .get('/.well-known/oauth-authorization-server')
  .reply(200, {
    issuer,
    authorization_endpoint: `${issuer}/v1/oauth2/authorize`,
    token_endpoint: `${issuer}/v1/oauth2/token`,
    registration_endpoint: `${issuer}/v1/oauth2/register`,
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
  })
  .post('/v1/oauth2/register')
  .reply(201, { client_id: 'test-client', token_endpoint_auth_method: 'none' })
  .post('/v1/oauth2/token', body => body.code === 'test-code')
  .reply(200, {
    access_token: 'test-access',
    refresh_token: 'test-refresh',
    token_type: 'Bearer',
    expires_in: 900,
    scope: scopes.join(' '),
  })
  .get('/v0/organizations')
  .basicAuth({ user: 'test-access', pass: '' })
  .reply(200, {
    // Socket hides SSO-only orgs from sessions without the right connection.
    organizations: process.env.SSO_SESSION === 'granted' ? { work } : {},
  })
  .get('/v0/orgs/work/telemetry/config')
  .reply(200, { telemetry: { enabled: false } })
