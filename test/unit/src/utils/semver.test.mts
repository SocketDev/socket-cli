import { describe, expect, it } from 'vitest'

import { getMajor, getMinVersion } from '../../../../src/utils/semver.mts'

describe('semantic version helpers', () => {
  it('coerces major versions from version-like input', () => {
    expect(getMajor('v3.7.2')).toBe(3)
    expect(getMajor('release 12.4')).toBe(12)
    expect(getMajor('no version')).toBeUndefined()
    expect(getMajor(Symbol('invalid'))).toBeUndefined()
  })

  it('returns no major version when given an invalidated value', () => {
    const { proxy, revoke } = Proxy.revocable({}, {})
    revoke()
    expect(getMajor(proxy)).toBeUndefined()
  })

  it('returns the minimum version admitted by a range', () => {
    expect(getMinVersion('^2.5.0')).toMatchObject({
      major: 2,
      minor: 5,
      patch: 0,
    })
    expect(getMinVersion('>=1.4.0 <2')).toMatchObject({
      major: 1,
      minor: 4,
      patch: 0,
    })
    expect(getMinVersion('not a range')).toBeUndefined()
    expect(getMinVersion(Symbol('invalid'))).toBeUndefined()
  })
})
