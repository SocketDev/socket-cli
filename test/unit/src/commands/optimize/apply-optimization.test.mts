import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { expect, it, onTestFinished, vi } from 'vitest'

import {
  applyOptimization,
  planOptimization,
} from '../../../../../src/commands/optimize/apply-optimization.mts'
import { listOverrideInventory } from '../../../../../src/commands/optimize/override-ledger.mts'
import constants, {
  NPM,
  PACKAGE_JSON,
  PACKAGE_LOCK_JSON,
  PNPM_LOCK_YAML,
  PNPM_WORKSPACE_YAML,
} from '../../../../../src/constants.mts'
import { runAgentInstall } from '../../../../../src/utils/agent.mts'
import { readPackageJson } from '../../../../../src/utils/packages.mts'
import { spawn } from '../../../../../src/utils/spawn.mts'

import type { EnvDetails } from '../../../../../src/utils/package-environment.mts'

vi.mock('../../../../../src/utils/agent.mts', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../../src/utils/agent.mts')
  >()),
  runAgentInstall: vi.fn(),
}))
vi.mock('../../../../../src/utils/spawn.mts', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../../src/utils/spawn.mts')
  >()),
  spawn: vi.fn(),
}))

it('plans against the current manifest and lockfile after environment detection', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-optimize-plan-'))
  onTestFinished(() => fs.rm(cwd, { force: true, recursive: true }))
  const filename = path.join(cwd, PACKAGE_JSON)
  const lockPath = path.join(cwd, PACKAGE_LOCK_JSON)
  await fs.writeFile(filename, '{}\n')
  const env = {
    agent: NPM,
    agentVersion: { major: 11 },
    pkgPath: cwd,
    lockName: PACKAGE_LOCK_JSON,
    lockPath,
    lockSrc: '{"abab":"2"}',
    editablePkgJson: await readPackageJson(cwd, { editable: true }),
  } as EnvDetails
  const source = '{"private":true,"description":"user edit"}\n'
  await Promise.all([
    fs.writeFile(filename, source),
    fs.writeFile(lockPath, '{"gopd":"1"}'),
  ])
  const plan = await planOptimization(env, { pin: false, prod: false })
  expect(plan.changes.map(change => change.selector)).toEqual(['gopd'])
  expect(plan.files[0]?.before).toBe(source)
  expect(JSON.parse(plan.files[0]!.after)).toMatchObject({
    description: 'user edit',
  })
  expect(await fs.readFile(filename, 'utf8')).toBe(source)
})

it('previews an older pnpm workspace without starting the CLI spinner', async () => {
  const cwd = await fs.mkdtemp(
    path.join(os.tmpdir(), 'socket-optimize-preview-'),
  )
  onTestFinished(() => fs.rm(cwd, { recursive: true, force: true }))
  const member = path.join(cwd, 'member')
  await fs.mkdir(member)
  const lockPath = path.join(cwd, PNPM_LOCK_YAML)
  await Promise.all([
    fs.writeFile(path.join(cwd, PACKAGE_JSON), '{"private":true}'),
    fs.writeFile(path.join(member, PACKAGE_JSON), '{"name":"member"}'),
    fs.writeFile(path.join(cwd, PNPM_WORKSPACE_YAML), 'packages: [member]\n'),
    fs.writeFile(lockPath, 'lockfileVersion: "9.0"\n'),
  ])
  const start = vi.spyOn(constants.spinner, 'start')
  onTestFinished(() => {
    constants.spinner.stop()
    start.mockRestore()
  })
  const plan = await planOptimization(
    {
      agent: 'pnpm',
      agentVersion: { major: 10 },
      npmExecPath: 'npm',
      pkgPath: cwd,
      lockPath,
      lockName: PNPM_LOCK_YAML,
      lockSrc: 'lockfileVersion: "9.0"\n',
    } as EnvDetails,
    { pin: false, prod: false },
  )
  expect(plan.files).toEqual([])
  expect(start).not.toHaveBeenCalled()
})

it('records pnpm ownership only after the installer accepts the planned changes', async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), 'socket-optimize-apply-'),
  )
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }))
  const lockPath = path.join(root, PNPM_LOCK_YAML)
  const workspacePath = path.join(root, PNPM_WORKSPACE_YAML)
  const ownershipPath = path.join(root, '.socket-optimize.json')
  const workspace = 'packages: []\n'
  await Promise.all([
    fs.writeFile(path.join(root, PACKAGE_JSON), '{"private":true}'),
    fs.writeFile(workspacePath, workspace),
    fs.writeFile(lockPath, 'lockfileVersion: "9.0"\n'),
  ])
  const env = {
    agent: 'pnpm',
    agentExecPath: 'pnpm',
    agentVersion: { major: 12 },
    features: {},
    pkgPath: root,
    lockPath,
    lockName: PNPM_LOCK_YAML,
  } as EnvDetails
  const options = { pin: false, prod: false }
  vi.mocked(spawn).mockResolvedValue({
    stdout: JSON.stringify([{ dependencies: { gopd: {}, abab: {} } }]),
  } as never)
  vi.mocked(runAgentInstall).mockRejectedValueOnce(
    new Error('installation failed'),
  )

  const failed = await applyOptimization(env, { ...options, quiet: true })
  expect(failed).toMatchObject({
    ok: false,
    cause: expect.stringContaining('installation failed'),
  })
  expect(await fs.readFile(workspacePath, 'utf8')).toBe(workspace)
  await expect(fs.stat(ownershipPath)).rejects.toMatchObject({ code: 'ENOENT' })

  const result = await applyOptimization(env, options)
  expect(result).toMatchObject({
    ok: true,
    data: { addedCount: 2, pkgJsonChanged: true },
  })
  const ledger = JSON.parse(await fs.readFile(ownershipPath, 'utf8'))
  expect(
    ledger.entries.map((entry: { selector: string }) => entry.selector),
  ).toEqual(['abab', 'gopd'])
  expect(await listOverrideInventory(env)).toMatchObject([
    { selector: 'abab', owner: 'socket', active: true, candidate: false },
    { selector: 'gopd', owner: 'socket', active: true, candidate: false },
  ])
  await expect(listOverrideInventory({ ...env, agent: NPM })).rejects.toThrow(
    'pnpm 12 or later',
  )
  const installed = await fs.readFile(workspacePath, 'utf8')
  expect(installed).toContain('npm:@socketregistry/gopd')

  // A user-edited pin loses Socket ownership without requiring another install.
  await fs.writeFile(
    workspacePath,
    installed.replace(/npm:@socketregistry\/gopd@[^\s"']+/u, '2.0.0'),
  )
  const rename = vi
    .spyOn(fs, 'rename')
    .mockRejectedValueOnce(new Error('ownership file is busy'))
  try {
    await expect(applyOptimization(env, options)).resolves.toMatchObject({
      ok: false,
      cause: expect.stringContaining('ownership file is busy'),
    })
    expect(JSON.parse(await fs.readFile(ownershipPath, 'utf8'))).toEqual(ledger)
  } finally {
    rename.mockRestore()
  }
  const resultAfterEdit = await applyOptimization(env, options)
  expect(resultAfterEdit).toMatchObject({
    ok: true,
    data: { pkgJsonChanged: false },
  })
  expect(
    JSON.parse(await fs.readFile(ownershipPath, 'utf8')).entries,
  ).toHaveLength(1)
  expect(runAgentInstall).toHaveBeenCalledTimes(2)
})

it('rejects a binary Bun lockfile that changes while Bun is decoding it', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-bun-plan-'))
  onTestFinished(() => fs.rm(root, { force: true, recursive: true }))
  const lockPath = path.join(root, 'bun.lockb')
  await fs.writeFile(lockPath, 'old binary lockfile')
  vi.mocked(spawn).mockImplementationOnce((() =>
    fs
      .writeFile(lockPath, 'new lockfile')
      .then(() => ({ stdout: '' }))) as unknown as typeof spawn)
  await expect(
    planOptimization(
      {
        agent: 'bun',
        agentExecPath: 'bun',
        lockName: 'bun.lockb',
        lockPath,
        pkgPath: root,
      } as EnvDetails,
      { pin: false, prod: false },
    ),
  ).rejects.toThrow('Changed since planning')
  expect(await fs.readFile(lockPath, 'utf8')).toBe('new lockfile')
})
