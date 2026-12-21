import { describe, expect, it } from 'vitest'

import { selectReachabilityInputs } from '../../../../../src/commands/scan/filter-to-pregenerated-sboms.mts'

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
        [...sboms, 'package.json', 'app/requirements.txt', 'java/pom.xml'],
        {
          cdx: { json: { pattern: 'bom.json' }, xml: { pattern: 'bom.xml' } },
          npm: { manifest: { pattern: 'package.json' } },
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
