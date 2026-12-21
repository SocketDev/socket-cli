/**
 * @file Tests for indent-string NPM package override.
 */

import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { setupNpmPackageTest } from '../../../../../../utils/npm-package.mts'

const {
  eco,
  module: indentString,
  pkgPath,
  skip,
  sockRegPkgName,
} = setupNpmPackageTest(import.meta.url)

describe(`${eco} > ${sockRegPkgName}`, { skip }, () => {
  it('should indent string with default 1 space', () => {
    const result = indentString('test', 1)
    expect(result).toBe(' test')
  })

  it('should indent string with multiple spaces', () => {
    const result = indentString('test', 4)
    expect(result).toBe('    test')
  })

  it('should indent multiline strings', () => {
    const result = indentString('line1\nline2\nline3', 2)
    expect(result).toBe('  line1\n  line2\n  line3')
  })

  it('should handle empty string', () => {
    const result = indentString('', 2)
    expect(result).toBe('')
  })

  it('should handle zero indent', () => {
    const result = indentString('test', 0)
    expect(result).toBe('test')
  })

  it('should allow custom indent character', () => {
    const result = indentString('test', 2, { indent: '\t' })
    expect(result).toBe('\t\ttest')
  })

  it('should handle includeEmptyLines option', () => {
    const result = indentString('line1\n\nline3', 2, {
      includeEmptyLines: true,
    })
    expect(result).toBe('  line1\n  \n  line3')
  })

  it('should not indent empty lines by default', () => {
    const result = indentString('line1\n\nline3', 2)
    expect(result).toBe('  line1\n\n  line3')
  })

  it('defaults count to 1 like every upstream major', () => {
    expect(indentString('a\nb')).toBe(' a\n b')
  })

  it('supports the v1/v2 two-arg (input, indent) form', () => {
    expect(indentString('a', '>')).toBe('>a')
  })

  it('validates count and indent before returning unchanged zero-count input', () => {
    expect(() => indentString('example', 'invalid', {})).toThrow(TypeError)
    expect(() => indentString('example', -1, { indent: null })).toThrow(
      RangeError,
    )
    expect(() => indentString('example', 0, { indent: null })).toThrow(
      TypeError,
    )
  })

  it.each(['index.cjs', 'index.js'])(
    'reads option getters before validating input through %s',
    entry => {
      const indentEntry = require(path.join(pkgPath, entry))
      const reads: string[] = []
      const options = {
        get includeEmptyLines() {
          reads.push('includeEmptyLines')
          return true
        },
        get indent() {
          reads.push('indent')
          return '>'
        },
      }
      expect(() => indentEntry(null, 1, options)).toThrow(TypeError)
      expect(reads).toStrictEqual(['includeEmptyLines', 'indent'])
    },
  )
})

it.skipIf(skip).each([
  ['v2', ['>', 2]],
  ['v3', [2, '>']],
] as const)(
  'preserves the %s argument order in the CommonJS entry',
  (_version, args) => {
    const indentEntry = require(path.join(pkgPath, 'index.cjs'))
    expect(indentEntry('first\n\nlast', ...args)).toBe('>>first\n\n>>last')
  },
)
