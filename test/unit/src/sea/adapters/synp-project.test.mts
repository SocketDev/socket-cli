import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import synp from 'synp'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { writeCdxgenFixture } from '../../../../../scripts/sea/build/cdxgen-fixture.mts'
import { validateCdxgenNpmProject } from '../../../../../src/sea/adapters/cdxgen-npm-project.mts'
import { convertSynpProject } from '../../../../../src/sea/adapters/synp-project.mts'

let root: string
let project: string
let output: string

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'socket-cdxgen-api-test-'))
  project = path.join(root, 'project')
  output = path.join(root, 'package-lock.json')
  await writeCdxgenFixture(project, 'yarn')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

it('converts installed Yarn dependencies and keeps production and development entries distinct', async () => {
  const version = '1.0.0'
  const manifest = {
    name: 'fixture',
    version,
    dependencies: { 'is-number': '7.0.0' },
    devDependencies: { tool: version },
  }
  const modules = path.join(project, 'node_modules')
  await mkdir(path.join(modules, 'tool'))
  await Promise.all([
    writeFile(path.join(project, 'package.json'), JSON.stringify(manifest)),
    writeFile(
      path.join(modules, 'tool', 'package.json'),
      JSON.stringify({
        name: 'tool',
        version,
        dependencies: { 'is-number': '7.0.0' },
        optionalDependencies: { platform: version },
        peerDependencies: { peer: version },
      }),
    ),
    writeFile(
      path.join(project, 'yarn.lock'),
      `${await readFile(path.join(project, 'yarn.lock'), 'utf8')}\ntool@1.0.0:\n  version "1.0.0"\n  resolved "https://registry.npmjs.org/tool/-/tool-1.0.0.tgz"\n  dependencies:\n    is-number "7.0.0"\n`,
    ),
  ])

  await convertSynpProject(project, output)
  const lock = JSON.parse(await readFile(output, 'utf8'))
  expect(lock).toMatchObject({
    lockfileVersion: 1,
    dependencies: {
      'is-number': { version: '7.0.0', dev: false },
      tool: {
        version,
        dev: true,
        _socketOptionalDependencies: ['platform'],
        _socketPeerDependencies: ['peer'],
      },
    },
  })
  expect(() => validateCdxgenNpmProject(manifest, lock)).not.toThrow()
  await expect(
    readFile(path.join(project, 'package-lock.json')),
  ).rejects.toHaveProperty('code', 'ENOENT')
})

it('preserves an existing output file', async () => {
  await writeFile(output, 'existing output')
  await expect(convertSynpProject(project, output)).rejects.toHaveProperty(
    'code',
    'EEXIST',
  )
  await expect(readFile(output, 'utf8')).resolves.toBe('existing output')
})

it('rejects modern Yarn lockfiles', async () => {
  await writeFile(
    path.join(project, 'yarn.lock'),
    '__metadata:\n  version: 8\n',
  )
  await expect(convertSynpProject(project, output)).rejects.toThrow(
    'supports Yarn Classic lockfile v1 only',
  )
})

it.each([
  [{ workspaces: ['packages/*'] }, 'does not support workspaces'],
  [
    { devDependencies: { tool: 'workspace:*' } },
    'does not support Yarn workspace dependencies',
  ],
] as const)(
  'rejects unsupported Yarn project manifests (%#)',
  async (manifest, message) => {
    await writeFile(
      path.join(project, 'package.json'),
      JSON.stringify(manifest),
    )
    await expect(convertSynpProject(project, output)).rejects.toThrow(message)
  },
)

it('requires an installed node_modules directory', async () => {
  const modules = path.join(project, 'node_modules')
  await rm(modules, { recursive: true })
  await writeFile(modules, '')
  await expect(convertSynpProject(project, output)).rejects.toThrow(
    'requires an existing node_modules directory',
  )
})

it.each([
  [{ lockfileVersion: 3 }, 'unsupported package-lock format'],
  [{ lockfileVersion: 1, dependencies: [] }, 'malformed dependencies map'],
  [
    { lockfileVersion: 1, dependencies: { 'is-number': { requires: [] } } },
    "malformed requires map for 'is-number'",
  ],
  [
    { lockfileVersion: 1, dependencies: { missing: {} } },
    "lock entry 'missing' has no matching installed package manifest",
  ],
] as const)(
  'refuses to write an invalid conversion response (%#)',
  async (converted, diagnostic) => {
    const invoke = vi
      .spyOn(synp, 'yarnToNpm')
      .mockReturnValueOnce(JSON.stringify(converted))
    try {
      await expect(convertSynpProject(project, output)).rejects.toThrow(
        diagnostic,
      )
      await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      invoke.mockRestore()
    }
  },
)
