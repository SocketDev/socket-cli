import { describe, expect, it } from 'vitest'

import {
  MANIFEST_BUILD_TIMEOUT_KEY,
  buildTimeoutFlags,
  hasReachModifiers,
  parseBuildTimeout,
  parseDynamicSbomInferenceFlags,
  parseReachFlags,
  parseReachMinSeverity,
} from '../../../../../src/commands/scan/reachability-flags.mts'

const DSI_FLAG = '--dynamic-sbom-inference-build-timeout'

const DEFAULTS = {
  buildTimeout: { flag: DSI_FLAG, source: 'default' },
  continueOnResolutionErrors: false,
  ignoreUnresolved: undefined,
  skipTooling: undefined,
  purlTypes: ['maven', 'nuget'],
}

const EXPECTED_FORMAT =
  'Expected a whole number of seconds (e.g. 1800), optionally followed by s, m or h.'

describe('parseReachMinSeverity', () => {
  it.each(['info', 'low', 'moderate', 'high', 'critical'])(
    'accepts %s regardless of case',
    severity => {
      expect(parseReachMinSeverity(severity.toUpperCase())).toBe(severity)
    },
  )

  it.each(['unknown', 'medium', '', 'high,low'])('rejects "%s"', value => {
    expect(() => parseReachMinSeverity(value)).toThrow(
      'Use info, low, moderate, high, critical.',
    )
  })

  it('leaves the severity unset by default', () => {
    expect(parseReachMinSeverity(undefined)).toBeUndefined()
  })
})

describe('parseDynamicSbomInferenceFlags', () => {
  it.for([
    { name: 'off', flags: {}, expected: undefined },
    {
      name: 'every ecosystem by default',
      flags: { dynamicSbomInference: true },
      expected: DEFAULTS,
    },
    {
      name: 'one ecosystem, deduplicated',
      flags: {
        dynamicSbomInference: true,
        dynamicSbomInferenceEcosystems: ['NuGet,nuget'],
      },
      expected: { ...DEFAULTS, purlTypes: ['nuget'] },
    },
    {
      name: 'ecosystems across flags',
      flags: {
        dynamicSbomInference: true,
        dynamicSbomInferenceEcosystems: ['maven', 'Maven,NUGET'],
      },
      expected: DEFAULTS,
    },
    {
      name: 'ignoring unresolved dependencies',
      flags: {
        dynamicSbomInference: true,
        dynamicSbomInferenceIgnoreUnresolved: true,
      },
      expected: { ...DEFAULTS, ignoreUnresolved: true },
    },
    {
      name: 'failing on unresolved dependencies',
      flags: {
        dynamicSbomInference: true,
        dynamicSbomInferenceIgnoreUnresolved: false,
      },
      expected: { ...DEFAULTS, ignoreUnresolved: false },
    },
    {
      name: 'skipping tooling',
      flags: {
        dynamicSbomInference: true,
        dynamicSbomInferenceSkipTooling: true,
      },
      expected: { ...DEFAULTS, skipTooling: true },
    },
    {
      name: 'not skipping tooling',
      flags: {
        dynamicSbomInference: true,
        dynamicSbomInferenceSkipTooling: false,
      },
      expected: { ...DEFAULTS, skipTooling: false },
    },
    {
      name: 'continuing on resolution errors',
      flags: {
        dynamicSbomInference: true,
        dynamicSbomInferenceContinueOnResolutionErrors: true,
      },
      expected: { ...DEFAULTS, continueOnResolutionErrors: true },
    },
    {
      name: 'a build timeout',
      flags: {
        dynamicSbomInference: true,
        dynamicSbomInferenceBuildTimeout: '900',
      },
      expected: {
        ...DEFAULTS,
        buildTimeout: { flag: DSI_FLAG, seconds: 900, source: 'flag' },
      },
    },
    {
      name: 'no build timeout',
      flags: {
        dynamicSbomInference: true,
        dynamicSbomInferenceBuildTimeout: '0',
      },
      expected: { ...DEFAULTS, buildTimeout: undefined },
    },
  ])('reads $name', ({ expected, flags }) => {
    expect(parseDynamicSbomInferenceFlags(flags)).toEqual(expected)
  })

  it.for([
    {
      name: 'ecosystems without --dynamic-sbom-inference',
      flags: { dynamicSbomInferenceEcosystems: ['maven'] },
      error:
        '--dynamic-sbom-inference-ecosystems requires --dynamic-sbom-inference',
    },
    {
      name: 'ignoring unresolved dependencies without --dynamic-sbom-inference',
      flags: { dynamicSbomInferenceIgnoreUnresolved: true },
      error:
        '--dynamic-sbom-inference-ignore-unresolved requires --dynamic-sbom-inference',
    },
    {
      name: 'failing on unresolved dependencies without --dynamic-sbom-inference',
      flags: { dynamicSbomInferenceIgnoreUnresolved: false },
      error:
        '--dynamic-sbom-inference-ignore-unresolved requires --dynamic-sbom-inference',
    },
    {
      name: 'skipping tooling without --dynamic-sbom-inference',
      flags: { dynamicSbomInferenceSkipTooling: true },
      error:
        '--dynamic-sbom-inference-skip-tooling requires --dynamic-sbom-inference',
    },
    {
      name: 'continuing on resolution errors without --dynamic-sbom-inference',
      flags: { dynamicSbomInferenceContinueOnResolutionErrors: true },
      error:
        '--dynamic-sbom-inference-continue-on-resolution-errors requires --dynamic-sbom-inference',
    },
    {
      name: 'a build timeout without --dynamic-sbom-inference',
      flags: { dynamicSbomInferenceBuildTimeout: '0' },
      error: `${DSI_FLAG} requires --dynamic-sbom-inference`,
    },
    {
      name: 'an unknown ecosystem',
      flags: {
        dynamicSbomInference: true,
        dynamicSbomInferenceEcosystems: ['maven,npm'],
      },
      error: 'Invalid ecosystem: "npm". Valid values are: maven and nuget',
    },
    {
      name: 'a build timeout that is no whole number',
      flags: {
        dynamicSbomInference: true,
        dynamicSbomInferenceBuildTimeout: '1.5',
      },
      error: `Invalid ${DSI_FLAG} value "1.5". ${EXPECTED_FORMAT}`,
    },
  ])('rejects $name', ({ error, flags }) => {
    expect(() => parseDynamicSbomInferenceFlags(flags)).toThrow(error)
  })
})

function parse(value: string | undefined) {
  return parseBuildTimeout(
    { [MANIFEST_BUILD_TIMEOUT_KEY]: value },
    MANIFEST_BUILD_TIMEOUT_KEY,
  )
}

describe('parseBuildTimeout', () => {
  // As Coana's parseAnalysisTimeoutSeconds reads --analysis-timeout.
  it.for([
    {
      name: 'the default when unset',
      value: undefined,
      expected: { flag: '--build-timeout', source: 'default' },
    },
    { name: 'a bare number as seconds', value: '600', expected: 600 },
    { name: 'seconds', value: '90s', expected: 90 },
    { name: 'minutes', value: '10m', expected: 600 },
    { name: 'hours', value: '2h', expected: 7200 },
    { name: 'a unit in capitals', value: '10M', expected: 600 },
    { name: 'surrounding whitespace', value: ' 300 ', expected: 300 },
    { name: 'none for 0', value: '0', expected: undefined },
    { name: 'none for 0 with a unit', value: '0h', expected: undefined },
  ])('reads $name', ({ expected, value }) => {
    expect(parse(value)).toEqual(
      typeof expected === 'number'
        ? { flag: '--build-timeout', seconds: expected, source: 'flag' }
        : expected,
    )
  })

  it.for(['', '-5', '10ms', '1.5h', 'abc', 'm'])('rejects %j', value => {
    expect(() => parse(value)).toThrow(
      `Invalid --build-timeout value "${value}". ${EXPECTED_FORMAT}`,
    )
  })

  it('rejects a number too large to send', () => {
    const value = '9'.repeat(400)
    expect(() => parse(value)).toThrow(
      `--build-timeout value "${value}" is too large.`,
    )
  })

  it('shows both build time limits and how to turn them off', () => {
    const { buildTimeout } = buildTimeoutFlags(MANIFEST_BUILD_TIMEOUT_KEY)
    expect(buildTimeout?.description).toContain('600s')
    expect(buildTimeout?.description).toContain('1200s')
    expect(buildTimeout?.description).toContain('0 for no limit')
  })
})

describe('reachability option intent', () => {
  it.each([
    { reachAnalysisMemoryLimit: '4096' },
    { reachAnalysisTimeout: '120' },
    { reachAdvisories: ['GHSA-0000-0000-0000'] },
    { reachUseCdxVersions: true },
  ])('treats an explicit non-default option as a modifier (%j)', flags => {
    expect(hasReachModifiers(flags)).toBe(true)
  })

  it('treats equivalent defaults, empty lists and zero timeouts as default', () => {
    expect(
      hasReachModifiers({
        reachAnalysisMemoryLimit: '8192MB',
        reachAnalysisTimeout: '0',
        reachAdvisories: [],
      }),
    ).toBe(false)
  })

  it('requires reachability to set a minimum severity', () => {
    expect(() => parseReachFlags({ reachMinSeverity: 'high' })).toThrow(
      '--reach-min-severity requires --reach',
    )
    expect(
      parseReachFlags({ reach: true, reachMinSeverity: 'high' }),
    ).toMatchObject({
      reachMinSeverity: 'high',
      runReachabilityAnalysis: true,
    })
  })
})

describe('--reach-use-cdx-versions', () => {
  const onlySboms = { reach: true, reachUseOnlyPregeneratedSboms: true }
  const npmCdx = {
    reach: true,
    reachUseCdxVersions: true,
    reachEcosystems: ['npm'],
  }

  it('leaves the ecosystem selection alone for existing callers', () => {
    expect(parseReachFlags(onlySboms)).toMatchObject({
      reachUseCdxVersions: false,
      reachEcosystems: [],
    })
  })

  it('implies SBOM-only mode and accepts the old flag alongside it', () => {
    const options = parseReachFlags(npmCdx)
    expect(options).toMatchObject({
      reachUseCdxVersions: true,
      reachUseOnlyPregeneratedSboms: true,
      reachEcosystems: ['npm'],
    })
    expect(parseReachFlags({ ...onlySboms, ...npmCdx })).toEqual(options)
  })

  it('requires an explicit ecosystem even with the existing SBOM flag', () => {
    expect(() =>
      parseReachFlags({ ...onlySboms, reachUseCdxVersions: true }),
    ).toThrow('requires --reach-ecosystems npm')
  })

  it.each(['pypi', 'npm,pypi'])(
    'rejects --reach-ecosystems %s',
    reachEcosystems => {
      expect(() =>
        parseReachFlags({ ...npmCdx, reachEcosystems: [reachEcosystems] }),
      ).toThrow('currently supports only npm')
    },
  )

  it.each([
    ['dynamicSbomInference', '--dynamic-sbom-inference'],
    ['uvMembers', '--uv-members'],
    ['bazel', '--bazel'],
  ])('rejects generated facts from %s', (flag, name) => {
    expect(() => parseReachFlags({ ...npmCdx, [flag]: true })).toThrow(
      'cannot be combined with ' + name,
    )
  })
})
