import { existsSync } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { copyPackageUrl } from '../../../.config/rollup.dist.config.mjs'

describe('PackageURL build output', () => {
  let root: string
  let source: string
  let dist: string
  let destination: string

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'rollup-dist-'))
    source = path.join(root, 'source')
    dist = path.join(root, 'dist')
    destination = path.join(dist, 'packageurl-js')
    await mkdir(source)
    await writeFile(path.join(source, 'index.js'), 'source')
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('replaces only the generated package', async () => {
    await mkdir(destination, { recursive: true })
    await writeFile(path.join(destination, 'stale.js'), 'old')
    await writeFile(path.join(dist, 'cli.js'), 'cli')
    await copyPackageUrl(root, source, destination)
    expect(existsSync(path.join(destination, 'stale.js'))).toBe(false)
    expect(await readFile(path.join(destination, 'index.js'), 'utf8')).toBe(
      'source',
    )
    expect(await readFile(path.join(dist, 'cli.js'), 'utf8')).toBe('cli')
  })

  it('refuses to replace files through a linked dist folder', async () => {
    await symlink(source, dist, 'junction')
    await expect(copyPackageUrl(root, source, destination)).rejects.toThrow(
      'linked folder',
    )
    expect(existsSync(destination)).toBe(false)
  })
})
