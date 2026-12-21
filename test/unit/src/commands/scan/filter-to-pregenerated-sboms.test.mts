import { describe, expect, it } from 'vitest'

import { filterToPregeneratedSboms } from '../../../../../src/commands/scan/filter-to-pregenerated-sboms.mts'

describe('filterToPregeneratedSboms', () => {
  it('keeps only supported SBOM inputs in a mixed project', () => {
    const sboms = [
      'bom.json',
      'app/BOM.XML',
      'app/image.spdx.json',
      'java/pom.xml.socket.facts.json',
    ]
    expect(
      filterToPregeneratedSboms(
        [...sboms, 'package.json', 'app/requirements.txt', 'java/pom.xml'],
        {
          cdx: { json: { pattern: 'bom.json' }, xml: { pattern: 'bom.xml' } },
          npm: { manifest: { pattern: 'package.json' } },
          socket: { facts: { pattern: '*.socket.facts.json' } },
          spdx: { json: { pattern: '*.spdx.json' } },
        },
      ),
    ).toEqual(sboms)
  })

  it('does not fall back to project manifests without SBOM patterns', () => {
    expect(filterToPregeneratedSboms(['package.json'], {})).toEqual([])
  })
})
