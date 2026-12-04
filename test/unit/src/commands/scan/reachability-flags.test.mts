import { describe, expect, it } from 'vitest'

import { parseDynamicSbomInferenceFlags } from '../../../../../src/commands/scan/reachability-flags.mts'

describe('parseDynamicSbomInferenceFlags', () => {
  it.for([
    { flags: {}, expected: undefined },
    {
      flags: { dynamicSbomInference: true },
      expected: { ignoreUnresolved: undefined, purlTypes: ['maven', 'nuget'] },
    },
    {
      flags: {
        dynamicSbomInference: true,
        dynamicSbomInferenceEcosystems: ['NuGet,nuget'],
      },
      expected: { ignoreUnresolved: undefined, purlTypes: ['nuget'] },
    },
    {
      flags: {
        dynamicSbomInference: true,
        dynamicSbomInferenceEcosystems: ['maven', 'Maven,NUGET'],
      },
      expected: { ignoreUnresolved: undefined, purlTypes: ['maven', 'nuget'] },
    },
    {
      flags: {
        dynamicSbomInference: true,
        dynamicSbomInferenceIgnoreUnresolved: true,
      },
      expected: { ignoreUnresolved: true, purlTypes: ['maven', 'nuget'] },
    },
    {
      flags: {
        dynamicSbomInference: true,
        dynamicSbomInferenceIgnoreUnresolved: false,
      },
      expected: { ignoreUnresolved: false, purlTypes: ['maven', 'nuget'] },
    },
  ])('reads $flags', ({ expected, flags }) => {
    expect(parseDynamicSbomInferenceFlags(flags)).toEqual(expected)
  })

  it.for([
    {
      flags: { dynamicSbomInferenceEcosystems: ['maven'] },
      error:
        '--dynamic-sbom-inference-ecosystems requires --dynamic-sbom-inference',
    },
    {
      flags: { dynamicSbomInferenceIgnoreUnresolved: true },
      error:
        '--dynamic-sbom-inference-ignore-unresolved requires --dynamic-sbom-inference',
    },
    {
      flags: { dynamicSbomInferenceIgnoreUnresolved: false },
      error:
        '--dynamic-sbom-inference-ignore-unresolved requires --dynamic-sbom-inference',
    },
    {
      flags: {
        dynamicSbomInference: true,
        dynamicSbomInferenceEcosystems: ['maven,npm'],
      },
      error: 'Invalid ecosystem: "npm". Valid values are: maven and nuget',
    },
  ])('rejects $flags', ({ error, flags }) => {
    expect(() => parseDynamicSbomInferenceFlags(flags)).toThrow(error)
  })
})
