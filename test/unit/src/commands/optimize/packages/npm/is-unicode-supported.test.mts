/**
 * @file Tests for is-unicode-supported NPM package override. Adapted from
 *   upstream v2.1.0 (e0373335038856c63034c8eef6ac43ee3827a601):
 *   https://github.com/sindresorhus/is-unicode-supported/blob/e0373335038856c63034c8eef6ac43ee3827a601/test.js.
 */

import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { setupNpmPackageTest } from '../../../../../../utils/npm-package.mts'

const {
  eco,
  module: isUnicodeSupported,
  skip,
  sockRegPkgName,
} = setupNpmPackageTest(import.meta.url)

describe(`${eco} > ${sockRegPkgName}`, { skip }, () => {
  const originalPlatform = process.platform

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform })
    vi.unstubAllEnvs()
  })

  it('recognizes xterm and the Linux console', () => {
    Object.defineProperty(process, 'platform', { value: 'linux' })
    vi.stubEnv('TERM', 'xterm-256color')
    expect(isUnicodeSupported()).toBe(true)
    vi.stubEnv('TERM', 'linux')
    expect(isUnicodeSupported()).toBe(false)
  })

  it('recognizes Windows Terminal in a Windows shell', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    for (const key of [
      'ConEmuTask',
      'TERMINAL_EMULATOR',
      'TERMINUS_SUBLIME',
      'TERM',
      'TERM_PROGRAM',
      'WT_SESSION',
    ]) {
      vi.stubEnv(key, undefined)
    }
    expect(isUnicodeSupported()).toBe(false)
    vi.stubEnv('WT_SESSION', '1')
    expect(isUnicodeSupported()).toBe(true)
  })
})
