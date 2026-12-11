import { describe, expect, it } from 'vitest'

import { parseReleasePin } from '../../../../../scripts/release/coana/inputs.mts'

describe('Coana release manifest', () => {
  it('rejects an unsupported schema before reading its components', () => {
    expect(() => parseReleasePin('{"schemaVersion":2}')).toThrow(
      'Expected a Coana release manifest with schemaVersion 1',
    )
  })

  it('requires a checksum for the CLI component even when another component has one', () => {
    const contents = JSON.stringify({
      schemaVersion: 1,
      version: '1.0.0',
      components: { cli: { size: 42 }, other: { sha256: 'a'.repeat(64) } },
    })
    expect(() => parseReleasePin(contents)).toThrow(
      'Coana release manifest sha256 must be a lowercase SHA-256 digest',
    )
  })
})
