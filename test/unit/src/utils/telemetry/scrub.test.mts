import { expect, it } from 'vitest'

import {
  scrubData,
  scrubText,
} from '../../../../../src/utils/telemetry/scrub.mts'

const redacted = '[REDACTED]'

it.each([
  ['current Socket token', 'sktsec_fixture-1'],
  ['legacy Socket UUID', '12345678-1234-4123-8123-123456789abc'],
  ['legacy compact Socket token', '0123456789ABCDEF0123456789ABCDEF'],
  ['GitHub personal access token', 'ghp_example'],
  ['GitHub OAuth token', 'gho_example'],
  ['GitHub user token', 'ghu_example'],
  ['GitHub installation token', 'ghs_example'],
  ['GitHub refresh token', 'ghr_example'],
  ['GitHub fine-grained token', 'github_pat_example'],
  ['GitLab token', 'glpat-example'],
  ['Slack bot token', 'xoxb-example'],
  ['npm token', 'npm_' + 'x'.repeat(36)],
  ['Bearer token with tabs and padding', 'bEaReR\tfixture.with~padding+/=='],
])('redacts a %s in text and structured data', (_name, token) => {
  expect(scrubText(`Before "${token}" and "${token}".`)).toBe(
    `Before "${redacted}" and "${redacted}".`,
  )
  expect(scrubData({ [token]: [{ note: token }] })).toEqual({
    [redacted]: [{ note: redacted }],
  })
})

it.each([
  'npm_config_prefix',
  'npm_example',
  'a'.repeat(40),
  'b'.repeat(64),
  '@example/package@1.2.3',
  'ab12cd34',
])('keeps ordinary diagnostic text (%s)', text => {
  expect(scrubText(text)).toBe(text)
})

it.each([
  'access_token',
  'api-key',
  'apiToken',
  'Authorization',
  'authToken',
  'client-secret',
  'Cookie',
  'cookies',
  'github_token',
  'jira_api_token',
  'jira_token',
  'npm_token',
  'password',
  'Proxy-Authorization',
  'refresh_token',
  'Set-Cookie',
  'socket_api_token',
  'SOCKET_CLI_API_TOKEN',
  'socket_token',
  'token',
])('redacts opaque values in %s fields', key => {
  const data = Object.freeze({ [key]: 'opaque-value', token_count: 2 })
  expect(scrubData(data)).toEqual({ [key]: redacted, token_count: 2 })
  expect(data[key]).toBe('opaque-value')
})

it('stops at the field budget in objects and leaves the input intact', () => {
  const fields = Object.fromEntries(
    Array.from({ length: 1001 }, (_, i) => ['field' + i, i]),
  )
  const clean = scrubData(fields)
  expect(Object.keys(clean)).toHaveLength(1000)
  expect(clean['field999']).toBe(999)
  expect(clean).not.toHaveProperty('field1000')
  expect(fields['field1000']).toBe(1000)
})

it('keeps sparse array positions without reading inherited values', () => {
  const values = [undefined, () => 'opaque-value']
  Reflect.deleteProperty(values, 0)
  const prototype = Object.create(Array.prototype, {
    0: {
      get: () => {
        throw new Error('inherited metadata getter')
      },
    },
  })
  Object.setPrototypeOf(values, prototype)

  expect(scrubData({ values })).toEqual({ values: [undefined, redacted] })
})
