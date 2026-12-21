import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { expect, it, onTestFinished, vi } from 'vitest'

import { addOverrides } from '../../../../../src/commands/optimize/add-overrides.mts'
import { applyOptimizationFiles } from '../../../../../src/commands/optimize/optimization-transaction.mts'
import { NPM, PACKAGE_JSON } from '../../../../../src/constants.mts'
import { readPackageJson } from '../../../../../src/utils/packages.mts'
import { spawn } from '../../../../../src/utils/spawn.mts'

import type { EnvDetails } from '../../../../../src/utils/package-environment.mts'

vi.mock(
  '../../../../../src/commands/optimize/package-managers/npm-query.mts',
  async importOriginal => ({
    ...(await importOriginal<
      typeof import('../../../../../src/commands/optimize/package-managers/npm-query.mts')
    >()),
    npmQuery: () => Promise.resolve('["gopd"]'),
  }),
)

async function fixture(manifest: object) {
  const cwd = await fs.mkdtemp(
    path.join(os.tmpdir(), 'socket-optimize-workspace-'),
  )
  onTestFinished(() => fs.rm(cwd, { force: true, recursive: true }))
  await fs.writeFile(path.join(cwd, PACKAGE_JSON), JSON.stringify(manifest))
  return cwd
}

async function optimize(cwd: string, prod = false, pin = false) {
  const env = {
    agent: NPM,
    agentVersion: { major: 11 },
    npmExecPath: 'npm',
    editablePkgJson: await readPackageJson(cwd, { editable: true }),
    lockSrc: '{"gopd":"1","abab":"2","is-regex":"1"}',
    lockName: 'package-lock.json',
    pkgPath: cwd,
  } as EnvDetails
  const { files, state } = await addOverrides(env, cwd, { pin, prod })
  expect((await applyOptimizationFiles(files)).ok).toBe(true)
  return state
}

it('updates each workspace manifest once and keeps manual root overrides', async () => {
  const overrides = { 'is-regex': { '.': '1', gopd: '1' } }
  const cwd = await fixture({
    private: true,
    workspaces: ['.', 'packages/*'],
    overrides,
  })
  const memberA = path.join(cwd, 'packages', 'a')
  const memberB = path.join(cwd, 'packages', 'b')
  await Promise.all(
    [memberA, memberB].map(dir => fs.mkdir(dir, { recursive: true })),
  )
  const fileA = path.join(memberA, PACKAGE_JSON)
  const fileB = path.join(memberB, PACKAGE_JSON)
  await Promise.all([
    fs.writeFile(fileA, JSON.stringify({ dependencies: { gopd: '1' } })),
    fs.writeFile(
      fileB,
      JSON.stringify({
        dependencies: { 'is-regex': '1' },
        devDependencies: { abab: '2' },
      }),
    ),
  ])
  const result = await optimize(cwd)
  expect(result.addedInWorkspaces).toEqual(
    new Set([path.relative(cwd, memberA), path.relative(cwd, memberB)]),
  )
  expect(await readPackageJson(fileA)).toEqual({
    dependencies: { gopd: 'npm:@socketregistry/gopd@^1' },
  })
  expect(await readPackageJson(fileB)).toEqual({
    dependencies: { 'is-regex': '1' },
    devDependencies: {
      abab: expect.stringMatching(/^npm:@socketregistry\/abab@/),
    },
  })
  const root = await readPackageJson(cwd)
  expect(root?.dependencies).toBeUndefined()
  expect(root?.overrides).toMatchObject({
    ...overrides,
    gopd: 'npm:@socketregistry/gopd@^1',
  })
  const contents = () =>
    Promise.all(
      [path.join(cwd, PACKAGE_JSON), fileA, fileB].map(file =>
        fs.readFile(file, 'utf8'),
      ),
    )
  const before = await contents()
  const repeat = await optimize(cwd)
  expect(repeat.added.size + repeat.updated.size).toBe(0)
  expect(await contents()).toEqual(before)
})

it.each([
  'workspace:*',
  'file:../gopd',
  'link:../gopd',
  'catalog:',
  'npm:another-package@1',
])('preserves the direct source %s and skips its root override', async spec => {
  const manifest = { private: true, dependencies: { gopd: spec } }
  const cwd = await fixture(manifest)
  await optimize(cwd)
  const result = await readPackageJson(cwd)
  expect(result?.dependencies).toEqual(manifest.dependencies)
  expect(result?.overrides).not.toHaveProperty('gopd')
})

it('writes npm and Yarn Classic overrides for a publishable package', async () => {
  const cwd = await fixture({
    name: 'fixture-library',
    version: '1.0.0',
    dependencies: { gopd: '1.0.1' },
    resolutions: { 'existing-pin': '1.2.0' },
  })

  await optimize(cwd)

  const manifest = await readPackageJson(cwd)
  const optimized = 'npm:@socketregistry/gopd@^1'
  expect(manifest?.dependencies).toMatchObject({ gopd: optimized })
  expect(manifest?.overrides).toMatchObject({ gopd: '$gopd' })
  expect(manifest?.resolutions).toMatchObject({
    'existing-pin': '1.2.0',
    gopd: optimized,
  })
})

it('preserves an explicit npm override for a direct dependency', async () => {
  const manifest = {
    private: true,
    dependencies: { gopd: '1.2.0' },
    overrides: { gopd: '1.2.0' },
  }
  const cwd = await fixture(manifest)
  await optimize(cwd)
  const result = await readPackageJson(cwd)
  expect(result?.dependencies).toEqual(manifest.dependencies)
  expect(result?.overrides).toMatchObject(manifest.overrides)
})

it.each(['gopd', '@hyrious/bun.lockb'])(
  'keeps the version selector and direct dependency for %s',
  async name => {
    const overrides = { [`${name}@1`]: '1.2.0' }
    const dependencies = { [name]: '2' }
    const cwd = await fixture({ private: true, dependencies, overrides })
    await optimize(cwd)
    const result = await readPackageJson(cwd)
    expect(result?.dependencies).toEqual(dependencies)
    expect(result?.overrides).toMatchObject(overrides)
    expect(Object.keys(result?.overrides ?? {})).not.toContain(name)
  },
)

it('keeps npm direct dev specs compatible with overrides when they also ship in production', async () => {
  const cwd = await fixture({
    devDependencies: { abab: '2.0.6', gopd: '1.0.1' },
    overrides: { abab: '2.0.6' },
    private: true,
  })
  await optimize(cwd, true)
  const content = await readPackageJson(cwd)
  expect(content?.devDependencies).toEqual({
    abab: '2.0.6',
    gopd: 'npm:@socketregistry/gopd@^1',
  })
  expect(content?.overrides).toEqual({ abab: '2.0.6', gopd: '$gopd' })
})

it.each([false, true])(
  'aligns npm workspace aliases with their root override (pin=%s)',
  async pin => {
    const original = 'npm:@socketregistry/gopd@1.0.0'
    const cwd = await fixture({
      private: true,
      workspaces: ['packages/*'],
      dependencies: { gopd: original, '@socketregistry/gopd': '^1' },
      overrides: { gopd: '$gopd' },
    })
    const member = path.join(cwd, 'packages', 'a')
    await fs.mkdir(member, { recursive: true })
    await fs.writeFile(
      path.join(member, PACKAGE_JSON),
      JSON.stringify({ dependencies: { gopd: '1' } }),
    )
    await optimize(cwd, false, pin)
    const root = await readPackageJson(cwd)
    const spec = root?.dependencies?.gopd
    expect(root?.overrides).toMatchObject({ gopd: '$gopd' })
    expect((await readPackageJson(member))?.dependencies?.gopd).toBe(spec)
    if (pin) {
      expect(spec).not.toBe(original)
      expect(spec).toMatch(/^npm:@socketregistry\/gopd@\d+\.\d+\.\d+$/u)
    } else {
      expect(spec).toBe(original)
    }
  },
)

it.each(['pattern', 'directory link'])(
  'rejects an out-of-project member reached by %s',
  async kind => {
    const outside = await fixture({ dependencies: { gopd: '1' } })
    const cwd = await fixture({
      private: true,
      workspaces: [
        kind === 'pattern' ? `../${path.basename(outside)}` : 'member',
      ],
    })
    if (kind === 'directory link') {
      await fs.symlink(outside, path.join(cwd, 'member'), 'junction')
    }
    const filename = path.join(outside, PACKAGE_JSON)
    const original = await fs.readFile(filename)
    await expect(optimize(cwd)).rejects.toThrow('outside the project')
    expect(await fs.readFile(filename)).toEqual(original)
  },
)

vi.mock('../../../../../src/utils/spawn.mts', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../../src/utils/spawn.mts')
  >()),
  spawn: vi.fn(),
}))

it.each([
  ['"2.3.1"', '2.3.1'],
  ['["1.0.0", "2.3.1", 10, "2.0.0"]', '2.3.1'],
  ['{}', undefined],
] as const)(
  'pins the existing override major using the npm registry response %s',
  async (stdout, wanted) => {
    const cwd = await fixture({
      private: true,
      overrides: { gopd: 'npm:@socketregistry/gopd@^2' },
    })
    vi.mocked(spawn).mockResolvedValueOnce({ stdout } as never)
    await optimize(cwd, false, true)
    const override = (await readPackageJson(cwd))?.overrides?.['gopd']
    expect(override).toEqual(
      wanted
        ? 'npm:@socketregistry/gopd@' + wanted
        : expect.stringMatching(/^npm:@socketregistry\/gopd@1\./u),
    )
    expect(spawn).toHaveBeenLastCalledWith(
      expect.anything(),
      ['view', '@socketregistry/gopd@^2', 'version', '--json'],
      expect.objectContaining({ cwd }),
    )
  },
)
