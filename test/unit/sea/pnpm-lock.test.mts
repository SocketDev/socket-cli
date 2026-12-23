import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  findLockedPackageIntegrity,
  parsePnpmLock,
  readPnpmLock,
} from '../../../scripts/sea/pnpm-lock.mts'

const INTEGRITY = 'sha512-YWJj'

describe('pnpm lockfile parsing', () => {
  it.each([
    ['packages: [', /flow sequence/i],
    ['packages: []', /does not contain a packages graph/],
    [
      'packages: {}\npatchedDependencies: { sample: hash }',
      /no path for patched dependency sample/,
    ],
  ] as const)('rejects an unusable package graph %s', (lock, message) => {
    expect(() => parsePnpmLock(lock, '{}')).toThrow(message)
  })

  it('reads a standalone lockfile and surfaces unreadable workspace settings', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'pnpm-lock-test-'))
    try {
      await writeFile(
        path.join(root, 'pnpm-lock.yaml'),
        'packages: { sample@1: {} }',
      )
      expect((await readPnpmLock(root)).packages).toEqual({ 'sample@1': {} })
      await mkdir(path.join(root, 'pnpm-workspace.yaml'))
      await expect(readPnpmLock(root)).rejects.toThrow()
    } finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it('reads a single-document pnpm lockfile', () => {
    const lock = `
lockfileVersion: '9.0'
packages:
  sample@1.0.0:
    resolution: {integrity: ${INTEGRITY}}
`

    expect(findLockedPackageIntegrity(lock, 'sample', '1.0.0')).toBe(INTEGRITY)
  })

  it('selects the project graph when tooling has more packages', () => {
    const lock = `
lockfileVersion: '9.0'
importers:
  .:
    packageManagerDependencies:
      pnpm:
        specifier: 12.21.0
        version: 12.21.0
packages:
  pnpm@12.21.0: {}
  pnpm-tooling@1.0.0: {}
---
lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      sample:
        specifier: 1.0.0
        version: 1.0.0
packages:
  sample@1.0.0:
    resolution: {integrity: ${INTEGRITY}}
`

    expect(Object.keys(parsePnpmLock(lock).packages ?? {})).toEqual([
      'sample@1.0.0',
    ])
    expect(findLockedPackageIntegrity(lock, 'sample', '1.0.0')).toBe(INTEGRITY)
  })

  it('resolves pnpm 12 patch hashes to their workspace file paths', () => {
    const lock = `
lockfileVersion: '9.0'
packages:
  sample@1.0.0:
    resolution: {integrity: ${INTEGRITY}}
patchedDependencies:
  sample@1.0.0: patch-hash
`
    const workspace = `
patchedDependencies:
  sample@1.0.0: patches/sample.patch
`

    expect(parsePnpmLock(lock, workspace).patchedDependencies).toEqual({
      'sample@1.0.0': { hash: 'patch-hash', path: 'patches/sample.patch' },
    })
  })
})
