import { describe, expect, it } from 'vitest'

import { assertNextNativeVersion } from '../../../../scripts/release/native-sequence.mts'

describe('native release eligibility', () => {
  const core = '2.8.0'
  const rc = core + '-rc.'
  it('accepts RC1 on a new release track', () => {
    expect(() =>
      assertNextNativeVersion(rc + '1', core, ['2.7.0-rc.12']),
    ).not.toThrow()
  })
  it('accepts the next number after a double-digit reservation', () => {
    expect(() =>
      assertNextNativeVersion(rc + '11', core, [rc + '10', rc + '9']),
    ).not.toThrow()
  })
  it.each(['1', '2', '12'])('rejects RC%s when the next number is 3', n => {
    expect(() => assertNextNativeVersion(rc + n, core, [rc + '2'])).toThrow(
      'Next eligible native RC is ' + rc + '3',
    )
  })
  it('closes the RC track once the stable version is taken', () => {
    expect(() =>
      assertNextNativeVersion(rc + '2', core, [rc + '1', core]),
    ).toThrow('already published or reserved')
  })
})
