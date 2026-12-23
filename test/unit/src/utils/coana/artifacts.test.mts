import { expect, it } from 'vitest'

import {
  coanaArtifactsRequest,
  parseCoanaArtifacts,
} from '../../../../../src/utils/coana/artifacts.mts'

const version = '15.16.7'
const url = 'https://example.invalid/coana.tar.gz'
const sha256 = 'a'.repeat(64)

it('encodes the org in the path and passes the version spec as data', () => {
  expect(coanaArtifactsRequest('org/name', '^15.0.0')).toEqual({
    path: 'orgs/org%2Fname/coana-cli/artifacts',
    body: { components: ['cli'], version: '^15.0.0' },
    method: 'POST',
  })
})

it('returns the resolved version and the HTTPS archive', () => {
  expect(
    parseCoanaArtifacts({
      version,
      components: { cli: { sha256, size: 1, url } },
    }),
  ).toEqual({ version, cli: { sha256, size: 1, url: new URL(url) } })
})

it.each([
  undefined,
  { version },
  { version: '^15.0.0', components: { cli: { sha256, size: 1, url } } },
  { version, components: { cli: { sha256: 'invalid', size: 1, url } } },
  { version, components: { cli: { sha256, size: 0, url } } },
  { version, components: { cli: { sha256, size: 1.5, url } } },
  { version, components: { cli: { sha256, size: 1, url: 'invalid' } } },
  {
    version,
    components: {
      cli: { sha256, size: 1, url: 'http://example.invalid/archive' },
    },
  },
])('rejects invalid artifact metadata %#', payload => {
  expect(parseCoanaArtifacts(payload)).toBeUndefined()
})
