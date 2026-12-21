import { describe, expect, it } from 'vitest'

import {
  npmSpecToPurl,
  safeNpa,
  safeNpmSpecToPurl,
  safeParseNpmSpec,
} from '../../../../src/utils/npm-spec.mts'

describe('npm package spec parsing', () => {
  it('returns registry names and versions for bare, scoped, ranged, and tagged packages', () => {
    expect(safeParseNpmSpec('lodash')).toEqual({
      name: 'lodash',
      version: undefined,
    })
    expect(safeParseNpmSpec('lodash@^4.17.0')).toEqual({
      name: 'lodash',
      version: '^4.17.0',
    })
    expect(safeParseNpmSpec('@types/node@20.0.0')).toEqual({
      name: '@types/node',
      version: '20.0.0',
    })
    expect(safeParseNpmSpec('chalk@latest')).toEqual({
      name: 'chalk',
      version: 'latest',
    })
    expect(safeParseNpmSpec('lodash@*')).toEqual({
      name: 'lodash',
      version: undefined,
    })
  })

  it.each(['lodash@ * ', 'lodash@   ', 'alias@npm:lodash@ * '])(
    'treats a wildcard or whitespace range in %s as versionless',
    input => {
      expect(safeNpmSpecToPurl(input)).toBe('pkg:npm/lodash')
    },
  )

  it.each([
    ['my-alias@npm:real-package@1.2.3', 'real-package', '1.2.3'],
    ['my-alias@npm:real-package@^1.2.0', 'real-package', '^1.2.0'],
    ['my-alias@npm:real-package@beta', 'real-package', 'beta'],
    ['my-alias@npm:real-package', 'real-package', undefined],
    ['my-alias@npm:@scope/real-package@2.0.0', '@scope/real-package', '2.0.0'],
    ['my-alias@npm:real-package@*', 'real-package', undefined],
  ] as const)('parses %s using its target package', (input, name, version) => {
    expect(safeParseNpmSpec(input)).toEqual({ name, version })
    expect(safeNpmSpecToPurl(input)).toBe(
      `pkg:npm/${name}${version ? `@${encodeURIComponent(version)}` : ''}`,
    )
  })
  it('converts an alias using its target package with the throwing helper', () => {
    expect(npmSpecToPurl('my-alias@npm:real-package@1.2.3')).toBe(
      'pkg:npm/real-package@1.2.3',
    )
  })

  it('keeps git and remote specs as versions but makes local directory PURLs versionless', () => {
    expect(
      safeParseNpmSpec('pkg@git+https://github.com/example/pkg.git'),
    ).toEqual({
      name: 'pkg',
      version: 'git+https://github.com/example/pkg.git',
    })
    expect(safeParseNpmSpec('pkg@https://example.com/pkg.tgz')).toEqual({
      name: 'pkg',
      version: 'https://example.com/pkg.tgz',
    })
    expect(safeParseNpmSpec('pkg@file:../local-package')).toEqual({
      name: 'pkg',
      version: undefined,
    })
    expect(safeNpmSpecToPurl('pkg@file:../local-package')).toBe('pkg:npm/pkg')
  })

  it('falls back to simple parsing when npm-package-arg rejects a spec', () => {
    expect(safeNpa('pkg@npm:')).toBeUndefined()
    expect(safeParseNpmSpec('pkg@npm:')).toEqual({
      name: 'pkg',
      version: 'npm:',
    })
    expect(safeParseNpmSpec('@scope/pkg@npm:')).toEqual({
      name: '@scope/pkg',
      version: 'npm:',
    })
    expect(safeNpa('\0')).toBeUndefined()
    expect(safeParseNpmSpec('\0')).toEqual({ name: '\0', version: undefined })
    expect(safeParseNpmSpec('')).toEqual({ name: '', version: undefined })
  })
})

describe('npm package spec PURLs', () => {
  it('converts package aliases using the target name and version', () => {
    expect(safeNpmSpecToPurl('my-alias@npm:real-package@1.2.3')).toBe(
      'pkg:npm/real-package@1.2.3',
    )
    expect(npmSpecToPurl('@types/node@20.0.0')).toBe(
      'pkg:npm/@types/node@20.0.0',
    )
  })
})
