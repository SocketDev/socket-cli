import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  getManifestData,
  readPackageJson,
  resolvePackageName,
  toEditablePackageJson,
} from '../../../../src/utils/packages.mts'

const directories: string[] = []

afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map(directory => fs.rm(directory, { recursive: true, force: true })),
  )
})

async function makeProject(): Promise<string> {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'socket-package-json-test-'),
  )
  directories.push(directory)
  return directory
}

describe('package.json reading', () => {
  it('reads a project manifest from its directory or explicit file path', async () => {
    const directory = await makeProject()
    const filename = path.join(directory, 'package.json')
    await fs.writeFile(filename, '{"name":"sample","version":"1.2.3"}')

    await expect(readPackageJson(directory)).resolves.toEqual({
      name: 'sample',
      version: '1.2.3',
    })
    await expect(readPackageJson(filename)).resolves.toEqual({
      name: 'sample',
      version: '1.2.3',
    })
  })

  it('returns null for a missing non-editable package manifest when throws is false', async () => {
    await expect(
      readPackageJson('/missing/package.json', { throws: false }),
    ).resolves.toBeNull()
    await expect(
      readPackageJson('/missing/package.json'),
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('reports a missing editable manifest unless errors are suppressed', async () => {
    const directory = await makeProject()
    await expect(
      readPackageJson(directory, { editable: true }),
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('propagates a read error when initializing editable content', async () => {
    const directory = await makeProject()
    const filename = path.join(directory, 'package.json')
    await fs.mkdir(filename)
    await expect(
      toEditablePackageJson({}, { path: directory }),
    ).rejects.toMatchObject({ code: 'EISDIR' })
  })

  it('returns undefined for missing or malformed editable data when throws is false', async () => {
    const directory = await makeProject()

    await expect(
      readPackageJson(directory, { editable: true, throws: false }),
    ).resolves.toBeUndefined()

    await fs.writeFile(path.join(directory, 'package.json'), '{invalid json')
    await expect(
      readPackageJson(directory, { editable: true, throws: false }),
    ).resolves.toBeUndefined()
    await expect(
      readPackageJson(directory, { editable: true }),
    ).rejects.toBeInstanceOf(SyntaxError)
  })

  it('preserves a BOM, tab indentation, and CRLF when saving sorted edits', async () => {
    const directory = await makeProject()
    const filename = path.join(directory, 'package.json')
    const original = '\uFEFF{\r\n\t"z": 1,\r\n\t"name": "sample"\r\n}\r\n'
    await fs.writeFile(filename, original)
    const editable = await readPackageJson(directory, { editable: true })

    expect(editable).toBeDefined()
    expect(editable!.willSave()).toBe(false)
    expect(editable!.willSave({ ignoreWhitespace: true })).toBe(false)
    editable!.update({ version: '1.0.0', name: undefined })
    expect(editable!.willSave({ sort: true })).toBe(true)

    await expect(editable!.save({ sort: true })).resolves.toBe(true)
    const saved = await fs.readFile(filename, 'utf8')
    expect(saved.startsWith('\uFEFF{\r\n\t"version"')).toBe(true)
    expect(saved.includes('\n')).toBe(true)
    expect(saved.replaceAll('\r\n', '')).not.toContain('\n')
    expect(JSON.parse(saved.slice(1))).toEqual({ version: '1.0.0', z: 1 })
    expect(editable!.content).toEqual({ version: '1.0.0', z: 1 })
    expect(editable!.willSave()).toBe(false)
    await expect(editable!.save()).resolves.toBe(false)
  })

  it('replaces editable content from JSON strings and writes synchronously', async () => {
    const directory = await makeProject()
    const filename = path.join(directory, 'package.json')
    const editable = await toEditablePackageJson(
      { name: 'initial' },
      { path: directory },
    )

    expect(editable.content).toEqual({ name: 'initial' })
    expect(editable.fromJSON('{"name":"from-string","private":true}')).toBe(
      editable,
    )
    editable.fromJSON({ name: 'from-object', version: '2.0.0' })
    expect(editable.willSave()).toBe(true)
    expect(editable.saveSync({ sort: true })).toBe(true)
    expect(JSON.parse(await fs.readFile(filename, 'utf8'))).toEqual({
      name: 'from-object',
      version: '2.0.0',
    })
    expect(editable.willSave()).toBe(false)
    expect(editable.saveSync()).toBe(false)
  })

  it('creates an editable manifest from supplied content when no file exists', async () => {
    const directory = await makeProject()
    const editable = await toEditablePackageJson(
      { name: 'generated', version: '3.0.0' },
      { path: path.join(directory, 'package.json') },
    )

    expect(editable.willSave()).toBe(true)
    await expect(editable.save()).resolves.toBe(true)
    await expect(
      fs.readFile(path.join(directory, 'package.json'), 'utf8'),
    ).resolves.toContain('generated')
  })
})

describe('package metadata helpers', () => {
  it('joins a package namespace with the requested delimiter', () => {
    expect(resolvePackageName({ name: 'core', namespace: '@socket' })).toBe(
      '@socket/core',
    )
    expect(
      resolvePackageName({ name: 'core', namespace: '@socket' }, ':'),
    ).toBe('@socket:core')
    expect(resolvePackageName({ name: 'core' })).toBe('core')
  })

  it('returns registry metadata by ecosystem and package name', () => {
    const npmEntries = getManifestData('npm')
    expect(npmEntries).toBeDefined()
    expect(npmEntries!.length).toBeGreaterThan(0)
    const first = npmEntries![0]!

    expect(getManifestData('npm', first[1].package)).toEqual(first[1])
    expect(getManifestData('missing-ecosystem')).toBeUndefined()
    expect(getManifestData('npm', 'not-in-the-manifest')).toBeUndefined()
    expect(getManifestData()).toHaveProperty('npm')
  })
})
