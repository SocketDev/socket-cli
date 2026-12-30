import { describe, expect, it } from 'vitest'

import { selectReachabilityInputs } from '../../../../../src/commands/scan/filter-to-pregenerated-sboms.mts'
import { performReachabilityAnalysis } from '../../../../../src/commands/scan/perform-reachability-analysis.mts'
import { makeReachabilityOptions } from '../../../../reachability-options.mts'

describe('selectReachabilityInputs', () => {
  const onlySboms = { reachUseOnlyPregeneratedSboms: true }

  it('keeps all paths when SBOM-only mode is off', () => {
    const paths = ['package.json', 'bom.json']
    expect(
      selectReachabilityInputs(
        paths,
        {},
        { reachUseOnlyPregeneratedSboms: false },
      ),
    ).toBe(paths)
  })

  it('keeps only supported SBOM inputs in a mixed project', () => {
    const sboms = [
      'bom.json',
      '.hidden/bom.json',
      'app/BOM.XML',
      'app/image.spdx.json',
      'java/pom.xml.socket.facts.json',
    ]
    expect(
      selectReachabilityInputs(
        [
          ...sboms,
          'package.json',
          'package-lock.json',
          'app/requirements.txt',
          'java/pom.xml',
        ],
        {
          cdx: { json: { pattern: 'bom.json' }, xml: { pattern: 'bom.xml' } },
          npm: {
            manifest: { pattern: 'package.json' },
            lock: { pattern: 'package-lock.json' },
          },
          socket: { facts: { pattern: '*.socket.facts.json' } },
          spdx: { json: { pattern: '*.spdx.json' } },
        },
        onlySboms,
      ),
    ).toEqual(sboms)
  })

  it('does not fall back to project manifests without SBOM patterns', () => {
    expect(selectReachabilityInputs(['package.json'], {}, onlySboms)).toEqual(
      [],
    )
  })
})

it('treats a previous report without an input SBOM as a usage error', async () => {
  const result = await performReachabilityAnalysis({
    orgSlug: 'test-org',
    packagePaths: ['.socket.facts.json'],
    reachabilityOptions: {
      ...makeReachabilityOptions(),
      reachUseOnlyPregeneratedSboms: true,
    },
    target: '.',
  })
  expect(result).toMatchObject({
    ok: false,
    code: 2,
    usageError: true,
    message: 'No pregenerated SBOMs found for reachability analysis.',
  })
})
