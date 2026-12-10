import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { expect, it, onTestFinished, vi } from 'vitest'

import {
  readOverrideLedger,
  serializeOverrideLedger,
} from '../../../../../src/commands/optimize/override-ledger.mts'
import {
  evaluatePruneCandidates,
  pruneOverrides,
  readPruneLock,
} from '../../../../../src/commands/optimize/prune-overrides.mts'
import constants, {
  PACKAGE_JSON,
  PNPM_LOCK_YAML,
  PNPM_WORKSPACE_YAML,
} from '../../../../../src/constants.mts'
import { detectAndValidatePackageEnvironment } from '../../../../../src/utils/package-environment.mts'
import { spawn } from '../../../../../src/utils/spawn.mts'
import { spawnSocketCli } from '../../../../utils.mts'

import type { EnvDetails } from '../../../../../src/utils/package-environment.mts'

it('retains overrides when removing them changes a workspace resolution or its integrity', () => {
  const source =
    'importers: {".": {}, lib: {dependencies: {example: "1.0.0"}}}\npackages: {example: {resolution: {integrity: original}}}\n'
  const { graph } = readPruneLock(source)
  expect(readPruneLock(source + 'overrides: {unused: "1"}\n').graph).toEqual(
    graph,
  )
  const multiDocument = '---\nmetadata: original\n---\n' + source
  expect(readPruneLock(multiDocument).graph).not.toEqual(
    readPruneLock(multiDocument.replace('original', 'edited')).graph,
  )
  expect(readPruneLock(source.replace('1.0.0', '0.9.0')).graph).not.toEqual(
    graph,
  )
  expect(
    readPruneLock(source.replace('original', 'changed')).graph,
  ).not.toEqual(graph)
})

async function prepareWorkspace() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-test-prune-'))
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }))
  const workspacePath = path.join(root, PNPM_WORKSPACE_YAML)
  await fs.writeFile(
    path.join(root, PACKAGE_JSON),
    '{"name":"test","private":true}',
  )
  const workspace =
    'packages: []\noverrides:\n  abab: 1.0.0\n  gopd: 1.0.0\n  user-pin: 1.0.0\n'
  await fs.writeFile(workspacePath, workspace)
  const ledger = await readOverrideLedger(root)
  await fs.writeFile(
    ledger.filename,
    serializeOverrideLedger(
      ['abab', 'gopd'].map(selector => ({
        path: PNPM_WORKSPACE_YAML,
        field: 'overrides',
        selector,
        value: '1.0.0',
        reason: 'Optimize dependency',
      })),
    ),
  )
  await spawn(
    'pnpm',
    ['install', '--lockfile-only', '--ignore-scripts', '--offline'],
    { cwd: root, stdio: 'pipe' },
  )
  const lockPath = path.join(root, PNPM_LOCK_YAML)
  const lock = await fs.readFile(lockPath, 'utf8')
  const env = await detectAndValidatePackageEnvironment(root)
  if (!env.ok) {
    throw new Error(env.message)
  }
  if (!env.data) {
    throw new Error('Expected pnpm project')
  }
  return { root, workspacePath, workspace, lockPath, lock, env: env.data }
}

it('previews and removes only unused owned pins after resolving them together', async () => {
  const { env, lock, lockPath, root, workspace, workspacePath } =
    await prepareWorkspace()
  const { code, stderr, stdout } = await spawnSocketCli(
    constants.binCliPath,
    [
      'optimize',
      root,
      '--prune',
      '--dry-run',
      '--json',
      '--config',
      '{"apiToken":"fake-token"}',
    ],
    { cwd: root },
  )
  expect(code, stderr).toBe(0)
  const preview: Awaited<ReturnType<typeof pruneOverrides>> =
    JSON.parse(stdout).data.overrides
  expect(preview.map(row => [row.selector, row.status])).toEqual([
    ['user-pin', 'retained'],
    ['abab', 'would remove'],
    ['gopd', 'would remove'],
  ])
  expect(await fs.readFile(workspacePath, 'utf8')).toBe(workspace)
  expect(await fs.readFile(lockPath, 'utf8')).toBe(lock)
  await pruneOverrides(env, false)
  expect(await fs.readFile(workspacePath, 'utf8')).toContain('user-pin: 1.0.0')
  expect(await fs.readFile(workspacePath, 'utf8')).not.toContain('abab')
  expect((await readOverrideLedger(root)).entries).toEqual([])
  expect(readPruneLock(await fs.readFile(lockPath, 'utf8')).graph).toEqual(
    readPruneLock(lock).graph,
  )
})

it.each([PNPM_WORKSPACE_YAML, PNPM_LOCK_YAML])(
  'reports the missing required resolver input %s before pruning',
  async basename => {
    const { env, root } = await prepareWorkspace()
    const filename = path.join(root, basename)
    await fs.unlink(filename)
    await expect(pruneOverrides(env, false)).rejects.toMatchObject({
      code: 'ENOENT',
      path: filename,
    })
  },
)

it('keeps overrides when changing their YAML anchor also changes a catalog', async () => {
  const { env, lock, lockPath, workspace, workspacePath } =
    await prepareWorkspace()
  const shared =
    workspace.replace('overrides:', 'overrides: &pins') + 'catalog: *pins\n'
  await fs.writeFile(workspacePath, shared)
  const rows = await pruneOverrides(env, false)
  expect(rows.every(row => row.status === 'retained')).toBe(true)
  expect(await fs.readFile(workspacePath, 'utf8')).toBe(shared)
  expect(await fs.readFile(lockPath, 'utf8')).toBe(lock)
})

it('retires edited and deleted pins on apply so recreating the old value keeps user ownership', async () => {
  const { env, root, workspace, workspacePath } = await prepareWorkspace()
  const edited = workspace
    .replace('  abab: 1.0.0\n', '')
    .replace('gopd: 1.0.0', 'gopd: 2.0.0')
  await fs.writeFile(workspacePath, edited)
  await pruneOverrides(env, true)
  expect((await readOverrideLedger(root)).entries).toHaveLength(2)
  await pruneOverrides(env, false)
  expect((await readOverrideLedger(root)).entries).toEqual([])
  expect(await fs.readFile(workspacePath, 'utf8')).toBe(edited)
  await fs.writeFile(workspacePath, workspace)
  expect(
    (await pruneOverrides(env, false)).every(row => row.status === 'retained'),
  ).toBe(true)
  expect(await fs.readFile(workspacePath, 'utf8')).toBe(workspace)
})

it('retains every pin when a project uses a resolver hook', async () => {
  const { env, root, workspace, workspacePath } = await prepareWorkspace()
  const config = path.join(root, '.pnpmfile.cjs')
  await fs.writeFile(config, 'module.exports = {}')
  const skipped = await pruneOverrides(env, false)
  expect(skipped.every(row => row.status === 'retained')).toBe(true)
  expect(await fs.readFile(workspacePath, 'utf8')).toBe(workspace)
})

it('refuses to prune when a workspace input changes during resolution', async () => {
  const { env, lock, lockPath, root, workspace, workspacePath } =
    await prepareWorkspace()
  // Simulate a user's edit after the workspace inputs are captured.
  const writeFile = fs.writeFile.bind(fs)
  const updatedManifest = '{"name":"renamed","private":true}'
  const writer = vi
    .spyOn(fs, 'writeFile')
    .mockImplementationOnce(async (...args) => {
      await writeFile(path.join(root, PACKAGE_JSON), updatedManifest)
      await writeFile(...args)
    })
  try {
    await expect(pruneOverrides(env, false)).rejects.toThrow(
      'Workspace files changed',
    )
  } finally {
    writer.mockRestore()
  }
  expect(await fs.readFile(path.join(root, PACKAGE_JSON), 'utf8')).toBe(
    updatedManifest,
  )
  expect(await fs.readFile(workspacePath, 'utf8')).toBe(workspace)
  expect(await fs.readFile(lockPath, 'utf8')).toBe(lock)
})

it('retains failed and conflicting pins and verifies later removals with the accepted ones', async () => {
  const calls: string[][] = []
  const { accepted, resolution, retained } = await evaluatePruneCandidates(
    ['first', 'failed', 'conflict', 'last'],
    async selectors => {
      calls.push(selectors)
      if (selectors.includes('failed')) {
        throw new Error('Resolution failed')
      }
      if (selectors.includes('first') && selectors.includes('conflict')) {
        return undefined
      }
      return { workspace: selectors.join(','), lock: 'verified' }
    },
  )
  expect(calls).toEqual([
    ['first', 'failed', 'conflict', 'last'],
    ['first'],
    ['first', 'failed'],
    ['first', 'conflict'],
    ['first', 'last'],
  ])
  expect(accepted).toEqual(['first', 'last'])
  expect(retained.map(row => row.selector)).toEqual(['failed', 'conflict'])
  expect(resolution?.workspace).toBe('first,last')
})

async function writePruneInputs(workspace: string, npmrc?: string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-prune-input-'))
  onTestFinished(() => fs.rm(root, { force: true, recursive: true }))
  const workspacePath = path.join(root, PNPM_WORKSPACE_YAML)
  await Promise.all([
    fs.writeFile(workspacePath, workspace),
    fs.writeFile(path.join(root, PACKAGE_JSON), '{}'),
    fs.writeFile(path.join(root, PNPM_LOCK_YAML), 'importers: {".": {}}'),
    ...(npmrc ? [fs.writeFile(path.join(root, '.npmrc'), npmrc)] : []),
  ])
  const env = {
    agent: 'pnpm',
    agentVersion: { major: 12 },
    pkgPath: root,
  } as EnvDetails
  return { env, workspacePath }
}

it.each([
  [
    'packages: []\nstoreDir: ../shared\n',
    undefined,
    'custom pnpm resolver paths',
  ],
  ['packages: []\n', 'node-linker=hoisted', 'custom .npmrc settings'],
  [
    'packages: []\ncatalog: { local: "file:../external" }\n',
    undefined,
    'file or link dependency',
  ],
] as const)(
  'retains overrides when the resolver inputs cannot be reproduced',
  async (settings, npmrc, reason) => {
    const workspace = settings + 'overrides: {widget: "1"}\n'
    const { env, workspacePath } = await writePruneInputs(workspace, npmrc)
    const rows = await pruneOverrides(env, false)
    expect(rows).toEqual([
      {
        selector: 'widget',
        status: 'retained',
        reason: expect.stringContaining(reason),
      },
    ])
    expect(await fs.readFile(workspacePath, 'utf8')).toBe(workspace)
  },
)

it.each([
  ['[broken', /flow|sequence/i],
  ['importers: {member: {}}', /Expected a pnpm workspace lockfile/],
])(
  'requires a valid root importer before comparing locks',
  (source, expected) => {
    expect(() => readPruneLock(source)).toThrow(expected)
  },
)

it.each([
  ['overrides: [widget]', 'Expected pnpm workspace overrides'],
  ['overrides: {widget: 1}', 'Expected a package spec for widget'],
  [
    'patchedDependencies: {widget: 42}',
    'Expected a project-relative patch path',
  ],
  ['patchedDependencies: {widget: ../outside.patch}', 'inside the workspace'],
] as const)(
  'preserves unsupported workspace data (%s)',
  async (settings, message) => {
    const workspace = 'packages: []\n' + settings + '\n'
    const { env, workspacePath } = await writePruneInputs(workspace)
    await expect(pruneOverrides(env, false)).rejects.toThrow(message)
    expect(await fs.readFile(workspacePath, 'utf8')).toBe(workspace)
  },
)

it('requires a pnpm version that tracks Socket overrides', async () => {
  await expect(
    pruneOverrides(
      { agent: 'pnpm', agentVersion: { major: 11 } } as EnvDetails,
      false,
    ),
  ).rejects.toThrow('pnpm 12 or later')
})

it('accepts workspace-relative patches and keeps the patch bytes unchanged', async () => {
  const workspace =
    'packages: []\npatchedDependencies: {widget: widget.patch}\noverrides: {widget: "1"}\n'
  const { env } = await writePruneInputs(workspace)
  const file = path.join(env.pkgPath, 'widget.patch')
  await fs.writeFile(file, 'preserved patch')
  // An external dependency makes the workspace ineligible for pruning.
  await fs.writeFile(
    path.join(env.pkgPath, PACKAGE_JSON),
    '{"dependencies":{"local":"file:../local"}}',
  )
  expect(await pruneOverrides(env, false)).toMatchObject([
    { selector: 'widget', status: 'retained' },
  ])
  expect(await fs.readFile(file, 'utf8')).toBe('preserved patch')
})

it('rejects a patch path that points to a directory', async () => {
  const { env } = await writePruneInputs(
    'patchedDependencies: {widget: patches}',
  )
  await fs.mkdir(path.join(env.pkgPath, 'patches'))
  await expect(pruneOverrides(env, false)).rejects.toThrow(
    'Cannot verify non-regular input patches',
  )
})

it('keeps the override ledger and workspace intact when offline resolution fails', async () => {
  const { env, root, workspace, workspacePath } = await prepareWorkspace()
  const ledger = await readOverrideLedger(root)
  const graph = await import(
    '../../../../../src/commands/optimize/package-managers/pnpm/dependency-graph.mts'
  )
  const list = vi
    .spyOn(graph, 'listPnpmLockfileNames')
    .mockResolvedValue(new Set())
  onTestFinished(() => list.mockRestore())
  const rows = await pruneOverrides(
    { ...env, agentExecPath: path.join(root, 'missing-pnpm') },
    false,
  )
  expect(rows.filter(row => row.selector !== 'user-pin')).toEqual([
    {
      selector: 'abab',
      status: 'retained',
      reason: 'pnpm could not resolve the workspace offline.',
    },
    {
      selector: 'gopd',
      status: 'retained',
      reason: 'pnpm could not resolve the workspace offline.',
    },
  ])
  expect(await readOverrideLedger(root)).toEqual(ledger)
  expect(await fs.readFile(workspacePath, 'utf8')).toBe(workspace)
})
