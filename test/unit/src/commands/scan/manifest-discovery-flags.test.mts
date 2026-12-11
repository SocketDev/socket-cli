import { expect, it } from 'vitest'

import { parseManifestDiscoveryFlags } from '../../../../../src/commands/scan/manifest-discovery-flags.mts'

it('reads repeated flags, comma-separated names and Python JSON arrays', () => {
  expect(
    parseManifestDiscoveryFlags({
      excludedEcosystems: ['["npm", "pypi"]', 'CDX,npm'],
    }),
  ).toEqual({ excludedEcosystems: ['npm', 'pypi', 'cdx'] })
  expect(parseManifestDiscoveryFlags({})).toEqual({})
})

it.each(['[invalid', '[2]', 'npm,,pypi'])(
  'rejects malformed ecosystem list %s',
  value => {
    expect(() =>
      parseManifestDiscoveryFlags({ excludedEcosystems: value }),
    ).toThrow('--excluded-ecosystems')
  },
)

it('merges directory names and rejects paths and the Git database', () => {
  expect(
    parseManifestDiscoveryFlags({
      includeDirs: ['coverage,node_modules', 'coverage'],
    }),
  ).toEqual({ includeDirs: ['coverage', 'node_modules'] })
  for (const name of ['../escape', 'nested/dir', '.git', 'C:\\temp']) {
    expect(() => parseManifestDiscoveryFlags({ includeDirs: name })).toThrow(
      '--include-dirs',
    )
  }
})
