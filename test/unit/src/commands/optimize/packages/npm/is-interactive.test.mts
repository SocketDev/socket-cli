/**
 * @file Tests for is-interactive NPM package override.
 */

import process from 'node:process'

import { describe, expect, it, vi } from 'vitest'

import { setupNpmPackageTest } from '../../../../../../utils/npm-package.mts'

const {
  eco,
  module: isInteractive,
  skip,
  sockRegPkgName,
} = setupNpmPackageTest(import.meta.url)

describe(`${eco} > ${sockRegPkgName}`, { skip }, () => {
  it('should return a boolean', () => {
    const result = isInteractive()
    expect(typeof result).toBe('boolean')
  })

  it('should accept stream parameter', () => {
    const result = isInteractive({ stream: process.stdout })
    expect(typeof result).toBe('boolean')
  })

  it('should return false for non-TTY streams', () => {
    const nonTtyStream = {
      isTTY: false,
    }
    const result = isInteractive({ stream: nonTtyStream })
    expect(result).toBe(false)
  })

  it.each([
    { term: 'xterm', ci: undefined, interactive: true },
    { term: 'dumb', ci: undefined, interactive: false },
    { term: 'xterm', ci: '', interactive: false },
  ])(
    'returns $interactive for TTY streams with TERM=$term and CI=$ci',
    ({ ci, interactive, term }) => {
      vi.stubEnv('TERM', term)
      vi.stubEnv('CI', ci)
      try {
        expect(isInteractive({ stream: { isTTY: true } })).toBe(interactive)
      } finally {
        vi.unstubAllEnvs()
      }
    },
  )
})
