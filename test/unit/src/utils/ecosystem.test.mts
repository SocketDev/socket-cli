import { describe, expect, it } from 'vitest'

import {
  ALL_ECOSYSTEMS,
  REACHABILITY_SUPPORTED_ECOSYSTEMS,
  getEcosystemChoicesForMeow,
  getReachabilityEcosystemChoices,
  isValidEcosystem,
  parseEcosystemChoices,
  parseEcosystems,
  parseReachEcosystems,
} from '../../../../src/utils/ecosystem.mts'

describe('ecosystem choices', () => {
  it('provides all command choices and the narrower reachability choices', () => {
    expect(getEcosystemChoicesForMeow()).toEqual([...ALL_ECOSYSTEMS])
    expect(getReachabilityEcosystemChoices()).toEqual([
      ...REACHABILITY_SUPPORTED_ECOSYSTEMS,
    ])
  })

  it('validates ecosystem names against the supported set', () => {
    expect(isValidEcosystem('npm')).toBe(true)
    expect(isValidEcosystem('golang')).toBe(true)
    expect(isValidEcosystem('not-an-ecosystem')).toBe(false)
  })
})

describe('ecosystem input parsing', () => {
  it('normalizes comma-separated and array inputs while dropping unknown values', () => {
    expect(parseEcosystems(undefined)).toEqual([])
    expect(parseEcosystems('')).toEqual([])
    expect(parseEcosystems(' NPM, Cargo,not-real,npm ')).toEqual([
      'npm',
      'cargo',
      'npm',
    ])
    expect(parseEcosystems(['NPM', 'NuGet', 'not-real'])).toEqual([
      'npm',
      'nuget',
    ])
  })

  it('deduplicates explicit choices and reports values outside the allowed list', () => {
    expect(
      parseEcosystemChoices(['NPM', 'cargo', 'npm'], ['npm', 'cargo']),
    ).toEqual(['npm', 'cargo'])
    expect(() =>
      parseEcosystemChoices(['npm', 'invalid'], ['npm', 'cargo']),
    ).toThrow('Invalid ecosystem: "invalid". Valid values are: npm and cargo')
  })

  it('accepts reachability-supported ecosystems and rejects unsupported types', () => {
    expect(parseReachEcosystems(['NPM', 'cargo'])).toEqual(['npm', 'cargo'])
    expect(() => parseReachEcosystems(['docker'])).toThrow(
      'Invalid ecosystem: "docker"',
    )
  })
})
