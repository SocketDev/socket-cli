import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { validateOutputBase } from '../../../../../../src/commands/manifest/bazel/output-base-check.mts'

describe('validateOutputBase', () => {
  let tmp: string

  beforeEach(() => {
    tmp = mkdtempSync(path.join(os.tmpdir(), 'output-base-check-'))
  })

  afterEach(() => {
    // Restore permissions before cleanup in case a test made a dir read-only.
    try {
      chmodSync(tmp, 0o755)
    } catch {
      // Ignore errors.
    }
    rmSync(tmp, { recursive: true, force: true })
  })

  it('accepts an existing writable directory without throwing', () => {
    expect(() => validateOutputBase(tmp, '/anywhere')).not.toThrow()
  })

  it('accepts a nonexistent path under a writable parent and creates it', () => {
    const child = path.join(tmp, 'new-output-base')
    expect(() => validateOutputBase(child, '/anywhere')).not.toThrow()
  })

  it('reports the output path when a parent is a file', () => {
    const parent = path.join(tmp, 'cache')
    writeFileSync(parent, '')
    expect(() => validateOutputBase(path.join('cache', 'bazel'), tmp)).toThrow(
      'could not be created at ' + path.join(parent, 'bazel'),
    )
  })

  it('throws InputError when path contains `..` segments', () => {
    expect(() => validateOutputBase('../../etc', tmp)).toThrow(/'\.\.'/)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'throws InputError when existing path is not writable',
    () => {
      const ro = path.join(tmp, 'readonly')
      mkdirSync(ro)
      chmodSync(ro, 0o555)
      try {
        expect(() => validateOutputBase(ro, '/anywhere')).toThrow(
          /not writable/,
        )
      } finally {
        chmodSync(ro, 0o755)
      }
    },
  )
})
