import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import semver from 'semver'
import { expect, it, onTestFinished, vi } from 'vitest'

import { serializeOverrideLedger } from '../../../../../src/commands/optimize/override-ledger.mts'
import {
  planArchives,
  regularFile,
  selection,
  vendorDirectory,
  vendorPath,
} from '../../../../../src/commands/optimize/sea/catalog.mts'
import {
  explicitNpmSources,
  isRegistry,
  rewriteBunLock,
  rewriteClassicLock,
  rewriteNpmLock,
} from '../../../../../src/commands/optimize/sea/locks.mts'
import {
  cleanUpArchives,
  optimizeNative,
  planNativeOptimization,
  pnpmProductionGraph,
  readProductionGraph,
  yarnProductionVersions,
} from '../../../../../src/commands/optimize/sea/optimize.mts'
import {
  lockedSelectors,
  planSettings,
} from '../../../../../src/commands/optimize/sea/settings.mts'
import {
  BUN,
  NPM,
  PNPM,
  VLT,
  YARN_BERRY,
  YARN_CLASSIC,
} from '../../../../../src/constants.mts'
import { runAgentInstall } from '../../../../../src/utils/agent.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import { readPackageJson } from '../../../../../src/utils/packages.mts'
import { spawn } from '../../../../../src/utils/spawn.mts'

import type { EnvDetails } from '../../../../../src/utils/package-environment.mts'

vi.mock('../../../../../src/utils/agent.mts', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../../src/utils/agent.mts')
  >()),
  runAgentInstall: vi.fn(),
}))

vi.mock('../../../../../src/utils/spawn.mts', async importOriginal => {
  const original =
    await importOriginal<typeof import('../../../../../src/utils/spawn.mts')>()
  return { ...original, spawn: vi.fn(original.spawn) }
})

function listResult(stdout: string) {
  return { cmd: 'list', args: [], code: 0, signal: null, stdout, stderr: '' }
}

const bytes = Buffer.from('test archive')
const pkg = {
  name: 'hasown',
  version: '1.0.0',
  license: 'MIT',
  file: 'hasown-1.0.0-0123456789abcdef0123.tgz',
  integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}`,
  sha1: createHash('sha1').update(bytes).digest('hex'),
}
const local = vendorPath(pkg)
const resolved = 'https://registry.npmjs.org/hasown/-/hasown-2.0.0.tgz'
const upstream = {
  version: '2.0.0',
  resolved,
  integrity: 'sha512-old',
  hasInstallScript: true,
  dependencies: { other: '1' },
}
const key = 'node_modules/hasown'
const npmLock = JSON.stringify({
  lockfileVersion: 3,
  packages: { [key]: upstream },
})
const pnpmLock =
  "lockfileVersion: '9.0'\npackages:\n  hasown@2.0.0:\n    resolution: {integrity: sha512-old}\n"
const berryLock = '"hasown@npm:^2":\n  resolution: "hasown@npm:2.0.0"\n'
function plan() {
  return selection(new Map([[pkg.name, pkg]]))
}

async function project(agent: EnvDetails['agent'] = NPM, manifest = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-vendor-'))
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }))
  const resources = path.join(root, 'resources')
  await fs.mkdir(resources)
  const lockName =
    agent === NPM
      ? 'package-lock.json'
      : agent === PNPM
        ? 'pnpm-lock.yaml'
        : 'yarn.lock'
  const lockPath = path.join(root, lockName)
  const lockSrc =
    agent === NPM ? npmLock : agent === PNPM ? pnpmLock : berryLock
  const filename = path.join(root, 'package.json')
  await fs.writeFile(filename, JSON.stringify(manifest))
  await fs.writeFile(lockPath, lockSrc)
  await fs.writeFile(path.join(resources, 'index.json'), JSON.stringify([pkg]))
  await fs.writeFile(path.join(resources, pkg.file), bytes)
  const env = {
    agent,
    agentVersion: semver.parse('12.0.0')!,
    lockName,
    lockPath,
    lockSrc,
    pkgPath: root,
    editablePkgJson: await readPackageJson(root, { editable: true }),
  } as EnvDetails
  const run = async (dryRun = false, prod = false) =>
    await optimizeNative(
      {
        ...env,
        editablePkgJson: (await readPackageJson(root, { editable: true }))!,
        lockSrc: await fs.readFile(lockPath, 'utf8'),
      },
      prod,
      dryRun,
      resources,
    )
  return {
    root,
    filename,
    lockPath,
    archive: path.join(root, local),
    env,
    resources,
    run,
  }
}

it('previews without writes, applies once, repairs missing archives and rejects changed bytes', async () => {
  const { archive, filename, lockPath, root, run } = await project()
  expect(await run(true)).toMatchObject({
    ok: true,
    data: {
      addedCount: 1,
      changes: [{ field: 'archive' }, { field: 'resolved' }],
    },
  })
  await expect(fs.stat(path.join(root, '.socket'))).rejects.toMatchObject({
    code: 'ENOENT',
  })
  expect(await fs.readFile(lockPath, 'utf8')).toBe(npmLock)
  expect(await run()).toMatchObject({ ok: true, data: { addedCount: 1 } })
  expect(await fs.readFile(filename, 'utf8')).toBe('{}')
  expect(await fs.readFile(archive)).toEqual(bytes)
  const lock = JSON.parse(await fs.readFile(lockPath, 'utf8'))
  expect(lock.packages[key]).toEqual({
    version: '2.0.0',
    resolved: `file:${local}`,
    integrity: pkg.integrity,
    license: pkg.license,
  })
  expect(await run(true)).toMatchObject({ ok: true, data: { changes: [] } })
  await fs.unlink(archive)
  expect(await run()).toMatchObject({ ok: true, data: { updatedCount: 1 } })
  await fs.writeFile(archive, 'changed')
  await expect(run()).rejects.toThrow('Hash mismatch')
  expect(await fs.readFile(archive, 'utf8')).toBe('changed')
})

it('rolls back a batch of archives without replacing a concurrent write', async () => {
  const { archive, lockPath, resources, root, run } = await project()
  const other = {
    ...pkg,
    name: 'other',
    file: 'other-1.0.0-0123456789abcdef0123.tgz',
  }
  const otherArchive = path.join(root, vendorPath(other))
  await fs.writeFile(
    path.join(resources, 'index.json'),
    JSON.stringify([pkg, other]),
  )
  await fs.writeFile(path.join(resources, other.file), bytes)
  const lock = JSON.stringify({
    lockfileVersion: 3,
    packages: {
      [key]: upstream,
      'node_modules/other': {
        version: '2.0.0',
        resolved: 'https://registry.npmjs.org/other/-/other-2.0.0.tgz',
      },
    },
  })
  await fs.writeFile(lockPath, lock)

  const link = fs.link
  const linking = vi
    .spyOn(fs, 'link')
    .mockImplementation(async (source, target) => {
      if (target === otherArchive) {
        await fs.writeFile(target, 'concurrent write', { flag: 'wx' })
      }
      await link(source, target)
    })
  try {
    await expect(run()).rejects.toMatchObject({ code: 'EEXIST' })
    expect(linking).toHaveBeenCalledTimes(2)
    expect(await fs.readFile(lockPath, 'utf8')).toBe(lock)
    expect(await fs.readFile(otherArchive, 'utf8')).toBe('concurrent write')
    expect(await fs.readdir(path.dirname(archive))).toEqual([other.file])
  } finally {
    linking.mockRestore()
  }
})

it('cleans up a staged file when its first removal fails', async () => {
  const { archive, run } = await project()
  const unlink = vi
    .spyOn(fs, 'unlink')
    .mockRejectedValueOnce(
      Object.assign(new Error('Temporary cleanup failure'), { code: 'EBUSY' }),
    )
  try {
    await expect(run()).resolves.toMatchObject({ ok: true })
    expect(unlink).toHaveBeenCalledOnce()
    expect(await fs.readdir(path.dirname(archive))).toEqual([pkg.file])
    expect(await fs.readFile(archive)).toEqual(bytes)
  } finally {
    unlink.mockRestore()
  }
})

it('refuses to write through a project symlink', async () => {
  const { lockPath, root, run } = await project()
  await fs.symlink(
    path.join(root, 'resources'),
    path.join(root, '.socket'),
    'junction',
  )
  await expect(run()).rejects.toThrow('Expected a directory')
  expect(await fs.readFile(lockPath, 'utf8')).toBe(npmLock)
})

it.each([
  { overrides: { hasown: '2' } },
  { overrides: { 'outer@^1': { parent: { 'hasown@^2': '2.0.0' } } } },
  { resolutions: { 'parent/hasown@^2': '2.0.0' } },
  { dependencies: { hasown: 'file:../mine' } },
  { dependencies: { hasown: 'npm:mine@1' } },
])('respects user choices %j', async manifest => {
  const { run } = await project(NPM, manifest)
  expect(await run(true)).toMatchObject({ ok: true, data: { changes: [] } })
})

it('updates both npm v2 trees and skips links, aliases and dev-only packages', () => {
  const source = JSON.stringify({
    lockfileVersion: 2,
    packages: { [key]: upstream },
    dependencies: { hasown: { ...upstream, requires: { other: '1' } } },
  })
  const lock = JSON.parse(
    rewriteNpmLock(source, 'npm-shrinkwrap.json', plan(), true),
  )
  expect(lock.dependencies.hasown.resolved).toBe(`file:${local}`)
  expect(lock.dependencies.hasown.requires).toBeUndefined()
  expect(lock.packages[key].integrity).toBe(pkg.integrity)
  for (const fields of [
    { dev: true },
    { link: true },
    { name: 'mine' },
    { resolved: 'file:mine.tgz' },
  ]) {
    const input = JSON.stringify({
      lockfileVersion: 3,
      packages: { [key]: { ...upstream, ...fields } },
    })
    expect(rewriteNpmLock(input, 'package-lock.json', plan(), true)).toBe(input)
  }
})

it('repairs an incorrect lock hash even when the archive path matches', () => {
  const input = npmLock.replace(resolved, `file:${local}`)
  const changes = plan()
  expect(rewriteNpmLock(input, 'package-lock.json', changes, false)).toContain(
    pkg.integrity,
  )
  expect(changes.changes).toMatchObject([
    { field: 'integrity', before: 'sha512-old', after: pkg.integrity },
  ])
})

it('preserves the Yarn Classic header, CRLF and unrelated entries', () => {
  const header = '# yarn lockfile v1\r\n\r\n\r\n'
  const tail = '\r\n\r\nother@1:\r\n  version "1.0.0"\r\n'
  const input = `${header}hasown@^2:\r\n  version "2.0.0"\r\n  resolved "${resolved}#old"\r\n  dependencies:\r\n    other "1"${tail}`
  const output = rewriteClassicLock(input, plan())
  expect(output).toBe(
    `${header}hasown@^2:\r\n  version "2.0.0"\r\n  resolved "file:./${local}#${pkg.sha1}"\r\n  integrity ${pkg.integrity}${tail}`,
  )
  expect(rewriteClassicLock(output, plan())).toBe(output)
})

it('only changes registry tuples in the Bun packages section', () => {
  const input =
    '{\n  // keep\n  "packages": {\n    "hasown": ["hasown@2.0.0", "", {}, "sha512-old"],\n    "mine": ["hasown@2.0.0", "", {}, "sha512-old"],\n  }\n}'
  const output = rewriteBunLock(input, plan())
  expect(output).toBe(
    input.replace(
      '["hasown@2.0.0", "", {}, "sha512-old"]',
      `["hasown@${local}", {}, "${pkg.integrity}"]`,
    ),
  )
  expect(rewriteBunLock(output, plan())).toBe(output)
})

it('reads scoped packages, peers and registry resolutions only', () => {
  expect([
    ...lockedSelectors(
      pnpmLock.replace('hasown@2.0.0', "'@scope/name@2.0.0(peer@1)'"),
      true,
    ),
  ]).toEqual([['@scope/name@2.0.0', '@scope/name']])
  expect(
    lockedSelectors(berryLock.replace('npm:2.0.0', 'workspace:.'), false).size,
  ).toBe(0)
  expect(() => lockedSelectors('lockfileVersion: 3', true)).toThrow('pnpm')
})

it.each([PNPM, YARN_BERRY])(
  'rolls back %s settings and the archive on install failure',
  async agent => {
    const { archive, filename, root, run } = await project(agent)
    vi.mocked(runAgentInstall).mockImplementationOnce(() => {
      throw new Error('install failed')
    })
    expect(await run()).toMatchObject({ ok: false, cause: 'install failed' })
    expect(await fs.readFile(filename, 'utf8')).toBe('{}')
    await Promise.all(
      [
        archive,
        path.join(root, 'pnpm-workspace.yaml'),
        path.join(root, '.socket-optimize.json'),
      ].map(
        async file =>
          await expect(fs.stat(file)).rejects.toMatchObject({ code: 'ENOENT' }),
      ),
    )
  },
)

it.each([PNPM, YARN_BERRY])(
  'restores missing archives when %s only records local paths',
  async agent => {
    const spec = `file:./${local}`
    const { archive, lockPath, root, run } = await project(
      agent,
      agent === PNPM ? {} : { resolutions: { hasown: spec } },
    )
    if (agent === PNPM) {
      await fs.writeFile(
        path.join(root, 'pnpm-workspace.yaml'),
        `overrides:\n  hasown@2.0.0: ${spec}\n`,
      )
    }
    await fs.writeFile(
      lockPath,
      agent === PNPM
        ? "lockfileVersion: '9.0'\npackages: {}\n"
        : '__metadata: {}\n',
    )
    expect(await run()).toMatchObject({ ok: true, data: { updatedCount: 1 } })
    expect(await fs.readFile(archive)).toEqual(bytes)
    expect(await run(true)).toMatchObject({ ok: true, data: { changes: [] } })
  },
)

it('retains the original error if a cleanup target disappeared', async () => {
  const { archive, run } = await project(YARN_BERRY)
  vi.mocked(runAgentInstall).mockImplementationOnce(() => {
    return fs.unlink(archive).then(() => {
      throw new Error('install failed after the archive was removed')
    }) as ReturnType<typeof runAgentInstall>
  })
  expect(await run()).toMatchObject({
    ok: false,
    cause: 'install failed after the archive was removed',
  })
})

it('keeps an archive if an edited manifest still refers to it', async () => {
  const { archive, filename, run } = await project(YARN_BERRY)
  const edited = JSON.stringify({
    resolutions: { hasown: `file:./${local}` },
    private: true,
  })
  vi.mocked(runAgentInstall).mockImplementationOnce(() => {
    return fs.writeFile(filename, edited).then(() => {
      throw new Error('install failed with a concurrent edit')
    }) as ReturnType<typeof runAgentInstall>
  })
  expect(await run()).toMatchObject({
    ok: false,
    cause: expect.stringContaining('install failed with a concurrent edit'),
  })
  expect(await fs.readFile(archive)).toEqual(bytes)
  expect(await fs.readFile(filename, 'utf8')).toBe(edited)
})

it('skips a package when its manifest changed during planning', async () => {
  const { archive, env, filename, lockPath, resources } = await project()
  const edited = JSON.stringify({ overrides: { hasown: '2' } })
  await fs.writeFile(filename, edited)
  await expect(optimizeNative(env, false, false, resources)).rejects.toThrow(
    'Changed since planning',
  )
  expect(await fs.readFile(filename, 'utf8')).toBe(edited)
  expect(await fs.readFile(lockPath, 'utf8')).toBe(npmLock)
  await expect(fs.stat(archive)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('counts a package once when a lockfile has both new and updated resolutions', () => {
  const changes = plan()
  changes.select(
    pkg,
    'package-lock.json',
    'resolved',
    'first',
    `file:${local}`,
    `file:${local}`,
    'sha512-old',
  )
  changes.select(
    pkg,
    'package-lock.json',
    'resolved',
    'second',
    resolved,
    `file:${local}`,
  )
  changes.select(
    pkg,
    'package-lock.json',
    'resolved',
    'third',
    `file:${local}`,
    `file:${local}`,
    'sha512-old',
  )
  expect([...changes.added]).toEqual(['hasown'])
  expect(changes.updated.size).toBe(0)
})

it.each([PNPM, YARN_CLASSIC])(
  'reports a failed %s production listing',
  async agent => {
    const { root, run } = await project(agent)
    vi.mocked(spawn).mockRejectedValueOnce(new Error('list failed'))
    await expect(run(true, true)).rejects.toThrow(
      `Could not read production dependencies with ${agent}`,
    )
    await expect(fs.stat(path.join(root, '.socket'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  },
)

it('accepts empty dependency trees and checks malformed output', () => {
  expect(
    yarnProductionVersions(
      JSON.stringify({ type: 'tree', data: { trees: [] } }),
    ).size,
  ).toBe(0)
  expect(() => yarnProductionVersions('{}')).toThrow(
    'Expected a production dependency tree',
  )
  expect(pnpmProductionGraph('[]').versions.size).toBe(0)
  expect(() => pnpmProductionGraph('{}')).toThrow('Expected a project list')
})

it('only plans production pnpm versions from the project document', async () => {
  const { lockPath, run } = await project(PNPM)
  const lock = `---
${pnpmLock.replaceAll('2.0.0', '8.0.0')}
---
${pnpmLock}  hasown@3.0.0:
    resolution: {integrity: sha512-dev}
`
  await fs.writeFile(lockPath, lock)
  expect(lockedSelectors(lock, true)).toEqual(
    new Map([
      ['hasown@2.0.0', 'hasown'],
      ['hasown@3.0.0', 'hasown'],
    ]),
  )
  expect(() =>
    lockedSelectors(
      `---
invalid: [
---
${pnpmLock}`,
      true,
    ),
  ).toThrow()
  vi.mocked(spawn).mockResolvedValueOnce(
    listResult(
      JSON.stringify([
        {
          dependencies: {
            parent: {
              version: '1.0.0',
              optionalDependencies: {
                alias: { from: 'hasown', version: '2.0.0' },
              },
            },
            tool: { from: 'hasown', version: '8.0.0' },
          },
          devDependencies: { hasown: { version: '3.0.0' } },
        },
      ]),
    ),
  )
  expect(await run(true, true)).toMatchObject({
    ok: true,
    data: { changes: [{ field: 'archive' }, { selector: 'hasown@2.0.0' }] },
  })
})

it('only rewrites the production version in Yarn Classic', async () => {
  const { lockPath, run } = await project(YARN_CLASSIC)
  await fs.writeFile(
    lockPath,
    `# yarn lockfile v1

hasown@^2:
  version "2.0.0"
  resolved "${resolved}"

hasown@^3:
  version "3.0.0"
  resolved "${resolved.replaceAll('2.0.0', '3.0.0')}"
`,
  )
  vi.mocked(spawn).mockResolvedValueOnce(
    listResult(
      JSON.stringify({
        type: 'tree',
        data: {
          trees: [
            { name: 'parent@1.0.0', children: [{ name: 'hasown@2.0.0' }] },
          ],
        },
      }),
    ),
  )
  expect(await run(true, true)).toMatchObject({
    ok: true,
    data: { changes: [{ field: 'archive' }, { selector: 'hasown@^2' }] },
  })
})

it.each([
  [PNPM, 'parent@>=1>hasown@^2'],
  [YARN_BERRY, 'parent/hasown@npm:^2'],
] as const)(
  'preserves a %s parent selector for the override package',
  async (agent, selector) => {
    const { root, run } = await project(
      agent,
      agent === PNPM ? {} : { resolutions: { [selector]: '2.0.0' } },
    )
    if (agent === PNPM) {
      await fs.writeFile(
        path.join(root, 'pnpm-workspace.yaml'),
        `overrides:
  "${selector}": 2.0.0
`,
      )
    }
    expect(await run(true)).toMatchObject({ ok: true, data: { changes: [] } })
  },
)

it.each([PNPM, YARN_BERRY])(
  'verifies current %s archives alongside a user pin',
  async agent => {
    const spec = `file:./${local}`
    const { archive, root, run } = await project(
      agent,
      agent === PNPM
        ? {}
        : { resolutions: { hasown: spec, 'parent/hasown@npm:^3': '3.0.0' } },
    )
    if (agent === PNPM) {
      await fs.writeFile(
        path.join(root, 'pnpm-workspace.yaml'),
        `overrides:
  hasown@2.0.0: ${spec}
  "parent>hasown@^3": 3.0.0
`,
      )
    }
    await fs.mkdir(path.dirname(archive), { recursive: true })
    await fs.writeFile(archive, 'modified')
    await expect(run(true)).rejects.toThrow('Hash mismatch')
  },
)

it('limits compatibility ranges to matching locked pnpm versions', async () => {
  const { env } = await project(PNPM)
  const lock = `${pnpmLock}  hasown@3.0.0:
    resolution: {integrity: sha512-v3}
`
  const catalog = new Map([[pkg.name, { ...pkg, upstreamCompatRange: '^2' }]])
  const changes = selection(catalog)
  await planSettings({ ...env, lockSrc: lock }, changes)
  expect(changes.changes).toMatchObject([{ selector: 'hasown@2.0.0' }])
})

it('skips a broad Berry resolution if any locked version is incompatible', () => {
  const catalog = new Map([[pkg.name, { ...pkg, upstreamCompatRange: '^2' }]])
  expect(lockedSelectors(berryLock, false, catalog).has('hasown')).toBe(true)
  expect(
    lockedSelectors(
      berryLock + berryLock.replaceAll('^2', '^3').replaceAll('2.0.0', '3.0.0'),
      false,
      catalog,
    ).size,
  ).toBe(0)
})

it('reports unsupported native optimization environments before writing', async () => {
  const { env, resources, root } = await project()
  await expect(
    planNativeOptimization({ ...env, agent: BUN }, true, resources),
  ).rejects.toThrow('--prod is not supported with bun')
  await expect(
    planNativeOptimization(
      { ...env, agent: BUN, lockName: 'bun.lockb' },
      false,
      resources,
    ),
  ).rejects.toThrow('Convert bun.lockb')
  await expect(
    planNativeOptimization(
      { ...env, pkgPath: path.dirname(root) },
      false,
      resources,
    ),
  ).rejects.toThrow('Run socket optimize at the project root')
  await expect(
    planNativeOptimization({ ...env, agent: VLT }, false, resources),
  ).rejects.toThrow('Unsupported lockfile')
  await expect(fs.stat(path.join(root, '.socket'))).rejects.toMatchObject({
    code: 'ENOENT',
  })
})

it('previews both npm lockfiles and applies replacements to both', async () => {
  const { env, lockPath, root, run } = await project()
  const shrinkwrap = path.join(root, 'npm-shrinkwrap.json')
  await fs.writeFile(shrinkwrap, env.lockSrc)
  expect(await run(true)).toMatchObject({
    ok: true,
    data: {
      changes: [
        { path: local },
        { path: 'npm-shrinkwrap.json' },
        { path: 'package-lock.json' },
      ],
    },
  })
  expect(await fs.readFile(shrinkwrap, 'utf8')).toBe(env.lockSrc)
  expect(await run()).toMatchObject({ ok: true })
  expect(await fs.readFile(shrinkwrap, 'utf8')).toBe(
    await fs.readFile(lockPath, 'utf8'),
  )
  expect(await fs.readFile(shrinkwrap, 'utf8')).toContain(`file:${local}`)
})

it('keeps unrelated local dependencies out of the production archive inventory', () => {
  expect(
    pnpmProductionGraph(
      JSON.stringify([
        {
          dependencies: {
            invalid: null,
            local: { resolved: 'file:./other.tgz' },
            vendored: {
              resolved: `file:./${local}`,
              dependencies: { nested: { version: '1.2.3' } },
            },
          },
        },
      ]),
    ),
  ).toEqual({ archives: new Set([local]), versions: new Set(['nested@1.2.3']) })
  expect(() =>
    yarnProductionVersions(
      JSON.stringify({ type: 'tree', data: { trees: [null] } }),
    ),
  ).toThrow('Invalid production dependency')
})

it('requires an installed tree before using legacy pnpm production listing', async () => {
  const { env, root } = await project(PNPM)
  await fs.writeFile(path.join(root, 'node_modules'), 'not a directory')
  await expect(
    readProductionGraph({ ...env, agentVersion: new semver.SemVer('10.22.0') }),
  ).rejects.toMatchObject({
    message: expect.stringContaining('Could not read production dependencies'),
    cause: expect.objectContaining({
      message: 'Expected an installed pnpm dependency tree.',
    }),
  })
})

it('retains newly written archives if planning inputs changed before cleanup', async () => {
  const { archive, filename, root, run } = await project()
  await run()
  await cleanUpArchives(
    root,
    [{ filename, before: 'older manifest' }],
    new Map([[archive, bytes]]),
  )
  expect(await fs.readFile(archive)).toEqual(bytes)
})

it('keeps archives when it cannot read a project input during rollback', async () => {
  const { archive, root, run } = await project()
  await run()
  const warn = vi.spyOn(logger, 'warn').mockReturnValue(logger)
  onTestFinished(() => {
    warn.mockRestore()
  })

  await cleanUpArchives(
    root,
    [{ filename: root, before: undefined }],
    new Map([[archive, bytes]]),
  )

  expect(await fs.readFile(archive)).toEqual(bytes)
  expect(warn).toHaveBeenCalledWith(
    expect.stringContaining('Could not check files for archive cleanup'),
  )
})

it('preserves a directory created where a temporary archive was written', async () => {
  const { archive, root } = await project()
  const log = vi.spyOn(logger, 'warn').mockReturnValue(logger)
  await fs.mkdir(archive, { recursive: true })
  try {
    await cleanUpArchives(root, [], new Map([[archive, bytes]]))
    expect((await fs.stat(archive)).isDirectory()).toBe(true)
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining(`Could not remove ${archive}`),
    )
  } finally {
    log.mockRestore()
  }
})

it('excludes packages resolved through custom tarballs and malformed selectors', () => {
  expect([
    ...lockedSelectors(
      "lockfileVersion: '9.0'\npackages:\n  one@2.0.0:\n    resolution: {integrity: sha512-fixture, tarball: https://example.test/one.tgz}\n  entry: null\n  valid@3.0.0:\n    resolution: {integrity: sha512-fixture}\n",
      true,
    ),
  ]).toEqual([['valid@3.0.0', 'valid']])
  expect(() => lockedSelectors('[]', false)).toThrow(
    'Expected a package dependency lockfile',
  )
})

it('returns an unchanged native result after applying the same catalog twice', async () => {
  const { lockPath, run } = await project()
  expect(await run()).toMatchObject({ ok: true, data: { addedCount: 1 } })
  const after = await fs.readFile(lockPath, 'utf8')
  expect(await run()).toMatchObject({
    ok: true,
    data: { addedCount: 0, updatedCount: 0 },
  })
  expect(await fs.readFile(lockPath, 'utf8')).toBe(after)
})

it('removes stale pnpm ownership without reinstalling dependencies', async () => {
  const { lockPath, root, run } = await project(PNPM)
  const lock = "lockfileVersion: '9.0'\nimporters: {'.': {}}\n"
  const workspacePath = path.join(root, 'pnpm-workspace.yaml')
  const workspace = 'packages: []\n'
  const ledger = path.join(root, '.socket-optimize.json')
  await Promise.all([
    fs.writeFile(lockPath, lock),
    fs.writeFile(workspacePath, workspace),
    fs.writeFile(
      ledger,
      serializeOverrideLedger([
        {
          path: 'pnpm-workspace.yaml',
          field: 'overrides',
          selector: 'hasown@2.0.0',
          value: `file:./${local}`,
          reason: 'Managed archive',
        },
      ]),
    ),
  ])
  vi.mocked(runAgentInstall).mockClear()

  expect(await run()).toMatchObject({
    ok: true,
    data: { addedCount: 0, updatedCount: 0 },
  })
  expect(await fs.readFile(ledger, 'utf8')).toBe(serializeOverrideLedger([]))
  expect(await fs.readFile(workspacePath, 'utf8')).toBe(workspace)
  expect(await fs.readFile(lockPath, 'utf8')).toBe(lock)
  expect(runAgentInstall).not.toHaveBeenCalled()
})

it('leaves explicit package sources and unrelated dependencies in the native plan', async () => {
  const { archive, lockPath, run } = await project(NPM, {
    dependencies: { hasown: 'file:./hasown.tgz', other: '^1' },
  })
  expect(await run()).toMatchObject({ ok: true, data: { addedCount: 0 } })
  expect(await fs.readFile(lockPath, 'utf8')).toBe(npmLock)
  await expect(fs.stat(archive)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('preserves filesystem errors when checking archives and vendor directories', async () => {
  const { root } = await project()
  const inaccessible = Object.assign(new Error('Access denied'), {
    code: 'EACCES',
  })
  const lstat = vi.spyOn(fs, 'lstat')
  try {
    lstat.mockRejectedValueOnce(inaccessible)
    await expect(regularFile(path.join(root, 'archive.tgz'))).rejects.toBe(
      inaccessible,
    )
    lstat.mockRejectedValueOnce(inaccessible)
    await expect(vendorDirectory(root, false)).rejects.toBe(inaccessible)
  } finally {
    lstat.mockRestore()
  }
})

it('rejects a catalog entry whose built-in archive name is invalid', async () => {
  const { resources, root } = await project()
  const invalid = { ...pkg, file: 'archive name.tgz' }
  const selected = selection(new Map([[invalid.name, invalid]]))
  selected.selected.add(invalid)
  await expect(planArchives(root, resources, selected)).rejects.toThrow(
    'Invalid built-in archive name.',
  )
})

it('only retains pnpm and Yarn selectors that are in the catalog', () => {
  const catalog = new Map([[pkg.name, pkg]])
  const pnpm =
    pnpmLock + '  other@3.0.0:\n    resolution: {integrity: sha512-other}\n'
  const yarn = berryLock + '"other@npm:^3":\n  resolution: "other@npm:3.0.0"\n'
  expect(lockedSelectors(pnpm, true, catalog)).toEqual(
    new Map([['hasown@2.0.0', 'hasown']]),
  )
  expect(lockedSelectors(yarn, false, catalog)).toEqual(
    new Map([['hasown', 'hasown']]),
  )
})

it('rejects settings planning when the manifest disappears', async () => {
  const { env, filename } = await project(YARN_BERRY)
  await fs.unlink(filename)
  await expect(planSettings(env, plan())).rejects.toMatchObject({
    code: 'ENOENT',
  })
})

it('ignores Yarn lock entries without a usable registry resolution', () => {
  const lock = `${berryLock}
other:
  resolution: invalid
skipped:
  resolution: "skipped@workspace:."
`
  expect(lockedSelectors(lock, false)).toEqual(new Map([['hasown', 'hasown']]))
})

it('leaves an unrecognized Yarn resolution selector alone when updating the manifest', async () => {
  const { env } = await project(YARN_BERRY, { resolutions: { '@': '1.0.0' } })
  const result = await planSettings(env, plan())
  expect(JSON.parse(result.files[0]!.after).resolutions).toEqual({
    '@': '1.0.0',
    hasown: `file:./${local}`,
  })
})

it('does not verify a previously installed archive that is outside the production graph', async () => {
  const { env } = await project(YARN_BERRY, {
    resolutions: { hasown: `file:./${local}` },
  })
  const planned = selection(new Map([[pkg.name, pkg]]), {
    archives: new Set(),
    versions: new Set(),
  })

  expect(await planSettings(env, planned)).toMatchObject({ files: [] })
  expect(planned.changes).toEqual([])
  expect(planned.selected.size).toBe(0)
})

it.each([true, false])(
  'updates an old pnpm archive only when the ledger records ownership (%s)',
  async tracked => {
    const { env, root } = await project(PNPM)
    const selector = 'hasown@2.0.0'
    const old =
      'file:./.socket/vendor/optimize/hasown-0.9.0-0123456789abcdef0123.tgz'
    const filename = 'pnpm-workspace.yaml'
    await fs.writeFile(
      path.join(root, filename),
      `overrides:\n  ${selector}: ${old}\n`,
    )
    if (tracked) {
      await fs.writeFile(
        path.join(root, '.socket-optimize.json'),
        serializeOverrideLedger([
          {
            path: filename,
            field: 'overrides',
            selector,
            value: old,
            reason: 'Managed archive',
          },
        ]),
      )
    }
    const planned = plan()
    const result = await planSettings(env, planned)
    if (tracked) {
      expect(result.files[0]?.after).toContain(`file:./${local}`)
      expect(planned.changes).toEqual([
        expect.objectContaining({
          path: filename,
          selector,
          before: old,
          after: `file:./${local}`,
        }),
      ])
    } else {
      expect(result.files).toEqual([])
      expect(planned.changes).toEqual([])
    }
  },
)

it('keeps an unresolved explicit dependency source out of the override plan', () => {
  const lock = {
    'node_modules/parent': {
      dependencies: { hasown: 'file:./local.tgz' },
    },
  }
  expect(explicitNpmSources(lock, plan())).toEqual(new Set())
  expect(isRegistry('packages/hasown.tgz', 'hasown')).toBe(false)
})

it('checks the npm lockfile schema and installs only the replacement executables', () => {
  expect(() =>
    rewriteNpmLock(
      '{"lockfileVersion":1,"packages":{}}',
      'package-lock.json',
      plan(),
      false,
    ),
  ).toThrow('Use npm to create a v2 or v3 lockfile')
  const replacement = { ...pkg, bin: { modern: 'dist/entry.js' } }
  const withBin = JSON.stringify({
    lockfileVersion: 3,
    packages: { [key]: { ...upstream, bin: { old: 'old.js' } } },
  })
  const output = JSON.parse(
    rewriteNpmLock(
      withBin,
      'package-lock.json',
      selection(new Map([[pkg.name, replacement]])),
      false,
    ),
  )
  expect(output.packages[key]?.bin).toEqual({ modern: 'dist/entry.js' })
})

it('keeps package comments and skips malformed entries in a text Bun lockfile', () => {
  const lock =
    '{\n  "packages": {\n    // keep note\n    "incomplete": [null],\n  }\n}'
  expect(rewriteBunLock(lock, plan())).toBe(lock)
})

it('preserves a concurrent manifest edit and potentially referenced archive', async () => {
  const { archive, filename, lockPath, run } = await project()
  const originalWrite = fs.writeFile.bind(fs)
  const edited = '{"private":true}'
  const write = vi
    .spyOn(fs, 'writeFile')
    .mockImplementationOnce(async (...args) => {
      await originalWrite(filename, edited)
      await originalWrite(...args)
    })
  try {
    await expect(run()).rejects.toThrow('Changed since planning')
  } finally {
    write.mockRestore()
  }
  await expect(fs.readFile(filename, 'utf8')).resolves.toBe(edited)
  await expect(fs.readFile(lockPath, 'utf8')).resolves.toBe(npmLock)
  await expect(fs.readFile(archive)).resolves.toEqual(bytes)
})

it.each([
  [PNPM, ['--lockfile-only', '--ignore-scripts']],
  [YARN_BERRY, ['--mode=update-lockfile']],
] as const)(
  'keeps the archive after %s accepts the lockfile refresh',
  async (agent, args) => {
    const { archive, env, run } = await project(agent)
    vi.mocked(runAgentInstall).mockClear()
    vi.mocked(runAgentInstall).mockResolvedValueOnce({
      args,
      code: 0,
      signal: null,
      stderr: '',
      stdout: '',
    })
    await expect(run()).resolves.toMatchObject({ ok: true })
    expect(runAgentInstall).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ pkgPath: env.pkgPath }),
      { args, stdio: 'pipe' },
    )
    await expect(fs.readFile(archive)).resolves.toEqual(bytes)
  },
)
