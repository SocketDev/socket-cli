import { describe, expect, it } from 'vitest'

import { safeParseNpmSpec, safeNpmSpecToPurl } from './npm-spec.mts'

describe('npm aliases', () => {
  it.each([
    ['my-alias@npm:real-package@1.2.3', 'real-package', '1.2.3'],
    ['my-alias@npm:real-package@^1.2.0', 'real-package', '^1.2.0'],
    ['my-alias@npm:real-package@beta', 'real-package', 'beta'],
    ['my-alias@npm:real-package', 'real-package', undefined],
    ['my-alias@npm:@scope/real-package@2.0.0', '@scope/real-package', '2.0.0'],
    ['my-alias@npm:real-package@*', 'real-package', undefined],
  ])('parses %s using its target', (input, name, version) => {
    expect(safeParseNpmSpec(input)).toEqual({ name, version })
    expect(safeNpmSpecToPurl(input)).toBe(
      `pkg:npm/${name}${version ? `@${encodeURIComponent(version)}` : ''}`,
    )
  })
})
