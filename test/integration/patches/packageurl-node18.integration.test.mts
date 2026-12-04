import { spawnSync } from 'node:child_process'

import { describe, expect, it } from 'vitest'

describe('Node 18 dependency startup compatibility', () => {
  it('loads the package URL and SDK dependencies without Array.prototype.toSorted', () => {
    const result = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
          Object.defineProperty(Array.prototype, 'toSorted', {
            configurable: true,
            value: undefined,
          })
          const { PackageURL } = await import('@socketregistry/packageurl-js')
          await import('@socketsecurity/sdk')
          const purl = new PackageURL('npm', '', 'example', '1.0.0', {
            z: 'last',
            a: 'first',
          })
          if (purl.toString() !== 'pkg:npm/example@1.0.0?a=first&z=last') {
            throw new Error('PackageURL qualifiers were not sorted')
          }
          if (Array.prototype.toSorted !== undefined) {
            throw new Error('The compatibility fallback modified the global')
          }
        `,
      ],
      { encoding: 'utf8' },
    )

    expect(result.status, result.stderr).toBe(0)
  })
})
