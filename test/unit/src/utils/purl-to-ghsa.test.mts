import { expect, it } from 'vitest'

import { convertPurlToGhsas } from '../../../../src/utils/purl-to-ghsa.mts'

it.each([
  ['bad', 'Invalid PURL format: bad'],
  ['pkg:generic/widget@1', 'Unsupported PURL ecosystem: generic'],
])('explains why an advisory lookup cannot use %s', async (purl, message) => {
  await expect(convertPurlToGhsas(purl)).resolves.toEqual({
    ok: false,
    message,
  })
})
