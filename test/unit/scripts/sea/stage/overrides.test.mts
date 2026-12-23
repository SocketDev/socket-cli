import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { list } from 'tar'
import { expect, it, onTestFinished } from 'vitest'

import { stageOverrides } from '../../../../../scripts/sea/stage/overrides.mts'
import { readCatalog } from '../../../../../src/commands/optimize/sea/catalog.mts'
import {
  SEA_OVERRIDES,
  acceptsUpstreamVersion,
} from '../../../../../src/sea/paths/overrides.mts'

async function createFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-overrides-'))
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }))
  const cwd = path.join(root, 'src/commands/optimize/packages/npm/scope__test')
  await fs.mkdir(cwd, { recursive: true })
  const manifest = {
    name: '@socketregistry/scope__test',
    version: '1.0.0',
    license: 'MIT',
    bin: { test: 'cli.js' },
    socket: { upstreamCompatRange: '^2' },
  }
  await fs.writeFile(path.join(cwd, 'package.json'), JSON.stringify(manifest))
  await fs.writeFile(path.join(cwd, 'LICENSE'), 'MIT')
  await fs.writeFile(path.join(cwd, 'cli.js'), '#!/usr/bin/env node\n')
  execFileSync('git', ['init', '-q'], { cwd: root })
  execFileSync('git', ['add', '-f', '.'], { cwd })
  execFileSync('git', ['update-index', '--chmod=+x', 'cli.js'], { cwd })
  return { cwd, manifest, root }
}

it('rejects hard-linked files in the vendored npm archive', async () => {
  const { cwd, root } = await createFixture()
  await fs.link(path.join(cwd, 'cli.js'), path.join(cwd, 'linked.js'))
  execFileSync('git', ['add', 'linked.js'], { cwd })

  expect(() => stageOverrides(root, root)).toThrow('Expected a regular file')
})

it('packs only tracked package files and preserves the executable bit', async () => {
  const { cwd, manifest, root } = await createFixture()
  await fs.writeFile(path.join(cwd, '.env'), 'local only')
  const result = stageOverrides(root, root)
  expect(result.count).toBe(1)
  const resources = path.join(root, SEA_OVERRIDES)
  const pkg = (await readCatalog(resources)).get('@scope/test')!
  expect(pkg.upstreamCompatRange).toBe('^2')
  expect(acceptsUpstreamVersion(pkg, '2.1.0')).toBe(true)
  expect(acceptsUpstreamVersion(pkg, '1.0.0')).toBe(false)
  expect(acceptsUpstreamVersion(pkg, '3.0.0')).toBe(false)
  expect(acceptsUpstreamVersion(pkg, undefined)).toBe(false)
  const { upstreamCompatRange: _range, ...unrestricted } = pkg
  expect(acceptsUpstreamVersion(unrestricted, '1.0.0')).toBe(true)
  expect(result.stagedFiles).toEqual(
    new Set([result.file, `${SEA_OVERRIDES}/${pkg.file}`]),
  )
  const file = path.join(resources, pkg.file)
  const bytes = await fs.readFile(file)
  expect(bytes[9]).toBe(255)
  expect(pkg.integrity).toBe(
    `sha512-${createHash('sha512').update(bytes).digest('base64')}`,
  )
  expect(pkg.sha1).toBe(createHash('sha1').update(bytes).digest('hex'))
  const modes: Record<string, number> = {}
  await list({
    file,
    onReadEntry(entry) {
      modes[entry.path] = entry.mode!
    },
  })
  expect(modes).toEqual({
    'package/LICENSE': 0o644,
    'package/cli.js': 0o755,
    'package/package.json': 0o644,
  })
  await fs.utimes(path.join(cwd, 'cli.js'), 10, 10)
  expect(stageOverrides(root, root)).toEqual(result)
  await fs.writeFile(
    path.join(cwd, 'package.json'),
    JSON.stringify({ ...manifest, scripts: { install: 'test' } }),
  )
  expect(() => stageOverrides(root, root)).toThrow('self-contained')
})

it('rejects invalid upstream ranges before packing', async () => {
  const { cwd, manifest, root } = await createFixture()
  await fs.writeFile(
    path.join(cwd, 'package.json'),
    JSON.stringify({
      ...manifest,
      socket: { upstreamCompatRange: 'not a range' },
    }),
  )
  expect(() => stageOverrides(root, root)).toThrow(
    'Invalid upstreamCompatRange',
  )
})

it.each(['package directory', 'nested directory'])(
  'rejects a linked %s before packing',
  async directory => {
    const { cwd, root } = await createFixture()
    const nested = path.join(cwd, 'nested')
    await fs.mkdir(nested)
    await fs.writeFile(path.join(nested, 'file.js'), '')
    execFileSync('git', ['add', '-f', 'nested/file.js'], { cwd })

    const target = path.join(root, 'outside-override')
    const link = directory === 'package directory' ? cwd : nested
    await fs.rename(link, target)
    await fs.symlink(target, link, 'junction')

    expect(() => stageOverrides(root, root)).toThrow(
      `Expected a directory: ${link}`,
    )
    await expect(fs.readdir(path.join(root, SEA_OVERRIDES))).resolves.toEqual(
      [],
    )
  },
)

it('rejects an override package with no tracked files', async () => {
  const { cwd, root } = await createFixture()
  execFileSync('git', ['read-tree', '--empty'], { cwd })
  expect(() => stageOverrides(root, root)).toThrow('No tracked npm overrides')
  await expect(fs.readdir(path.join(root, SEA_OVERRIDES))).resolves.toEqual([])
})

it('requires a tracked license even if an untracked license exists on disk', async () => {
  const { cwd, root } = await createFixture()
  execFileSync('git', ['rm', '--cached', 'LICENSE'], { cwd })
  expect(() => stageOverrides(root, root)).toThrow(
    'Expected package.json and LICENSE',
  )
  await expect(fs.readdir(path.join(root, SEA_OVERRIDES))).resolves.toEqual([])
})

it('rejects a tracked file outside any override package', async () => {
  const { cwd, root } = await createFixture()
  const parent = path.dirname(cwd)
  await fs.writeFile(path.join(parent, 'notes.txt'), 'not a package file')
  execFileSync('git', ['add', '-f', 'notes.txt'], { cwd: parent })

  expect(() => stageOverrides(root, root)).toThrow('Invalid override file')
})

it('rejects a tracked file replaced with a directory', async () => {
  const { cwd, root } = await createFixture()
  const license = path.join(cwd, 'LICENSE')
  await fs.rename(license, path.join(root, 'LICENSE.previous'))
  await fs.mkdir(license)

  expect(() => stageOverrides(root, root)).toThrow(
    `Expected a regular file: ${license}`,
  )
})
