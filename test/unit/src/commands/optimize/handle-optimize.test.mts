import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { SemVer } from 'semver'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { isSeaBuild } from '../../../../../src/build-target.mts'
import { cmdOptimize } from '../../../../../src/commands/optimize/cmd-optimize.mts'
import { handleOptimize } from '../../../../../src/commands/optimize/handle-optimize.mts'
import { listPnpmLockfileNames } from '../../../../../src/commands/optimize/package-managers/pnpm/dependency-graph.mts'
import { optimizeNative } from '../../../../../src/commands/optimize/sea/optimize.mts'
import { NPM, PNPM, VLT } from '../../../../../src/constants.mts'
import { runAgentInstall } from '../../../../../src/utils/agent.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import { detectAndValidatePackageEnvironment } from '../../../../../src/utils/package-environment.mts'
import { readPackageJson } from '../../../../../src/utils/packages.mts'

import type { EnvDetails } from '../../../../../src/utils/package-environment.mts'

vi.mock('../../../../../src/build-target.mts', () => ({ isSeaBuild: vi.fn() }))
vi.mock('../../../../../src/commands/optimize/sea/optimize.mts', () => ({
  optimizeNative: vi.fn(),
}))
vi.mock(import('../../../../../src/utils/agent.mts'), async original => ({
  ...(await original()),
  runAgentInstall: vi.fn(),
}))
vi.mock(
  import('../../../../../src/utils/package-environment.mts'),
  async original => ({
    ...(await original()),
    detectAndValidatePackageEnvironment: vi.fn(),
  }),
)

vi.mock(
  import(
    '../../../../../src/commands/optimize/package-managers/pnpm/dependency-graph.mts'
  ),
  async original => ({
    ...(await original()),
    listPnpmLockfileNames: vi.fn(),
  }),
)

const lockSrc = '{"gopd":"1"}'
const manifestSrc = '{"name":"fixture","private":true}\n'
let cwd: string
let env: EnvDetails
let originalExitCode: typeof process.exitCode

beforeEach(async () => {
  originalExitCode = process.exitCode
  process.exitCode = 0
  vi.resetAllMocks()
  cwd = await mkdtemp(path.join(tmpdir(), 'socket-optimize-handler-'))
  const lockPath = path.join(cwd, 'package-lock.json')
  await Promise.all([
    writeFile(path.join(cwd, 'package.json'), manifestSrc),
    writeFile(lockPath, lockSrc),
  ])
  const editor = await readPackageJson(cwd, { editable: true })
  if (!editor) {
    throw new Error('Missing fixture package manifest')
  }
  env = {
    agent: NPM,
    agentExecPath: 'npm',
    agentSupported: true,
    agentVersion: new SemVer('12.0.0'),
    editablePkgJson: editor,
    features: { npmBuggyOverrides: false },
    lockName: 'package-lock.json',
    lockPath,
    lockSrc,
    nodeSupported: true,
    nodeVersion: new SemVer('24.0.0'),
    npmExecPath: 'npm',
    pkgPath: cwd,
    pkgRequirements: { agent: '*', node: '*' },
    pkgSupports: { agent: true, node: true },
  }
  vi.mocked(detectAndValidatePackageEnvironment).mockResolvedValue({
    ok: true,
    data: env,
  })
  for (const method of ['fail', 'info', 'log', 'success'] as const) {
    vi.spyOn(logger, method).mockReturnValue(logger)
  }
})

afterEach(async () => {
  process.exitCode = originalExitCode
  vi.restoreAllMocks()
  await rm(cwd, { force: true, recursive: true })
})

const options = {
  dryRun: false,
  outputKind: 'text',
  pin: false,
  prod: false,
} as const

it('previews overrides without editing the manifest or running the installer', async () => {
  await handleOptimize({ ...options, cwd, dryRun: true })

  expect(logger.log).toHaveBeenCalledWith(
    expect.stringContaining('overrides.gopd'),
  )
  expect(await readFile(path.join(cwd, 'package.json'), 'utf8')).toBe(
    manifestSrc,
  )
  expect(runAgentInstall).not.toHaveBeenCalled()
})

it('applies npm overrides and logs what changed', async () => {
  await handleOptimize({ ...options, cwd })

  expect(
    JSON.parse(await readFile(path.join(cwd, 'package.json'), 'utf8')),
  ).toMatchObject({
    overrides: { gopd: expect.stringContaining('@socketregistry/gopd') },
  })
  expect(runAgentInstall).toHaveBeenCalledOnce()
  expect(logger.log).toHaveBeenCalledWith(
    expect.stringContaining('Added 1 Socket.dev optimized override'),
  )
})

it('uses the native optimizer and explains how to retain and install replacements', async () => {
  vi.mocked(isSeaBuild).mockReturnValue(true)
  vi.mocked(optimizeNative).mockResolvedValue({
    ok: true,
    data: {
      addedCount: 1,
      updatedCount: 2,
      pkgJsonChanged: true,
      addedInWorkspaces: 0,
      updatedInWorkspaces: 1,
    },
  })

  await handleOptimize({ ...options, cwd, prod: true })

  expect(optimizeNative).toHaveBeenCalledExactlyOnceWith(env, true, false)
  expect(runAgentInstall).not.toHaveBeenCalled()
  expect(logger.log).toHaveBeenCalledWith(
    expect.stringContaining(
      'Updated 2 Socket.dev optimized overrides in 1 workspace',
    ),
  )
  expect(logger.log).toHaveBeenCalledWith(
    expect.stringContaining('Commit .socket/vendor/optimize/'),
  )
})

it('reports unsupported package managers and environment failures', async () => {
  vi.mocked(detectAndValidatePackageEnvironment)
    .mockResolvedValueOnce({ ok: true, data: { ...env, agent: VLT } })
    .mockResolvedValueOnce({
      ok: false,
      code: 3,
      message: 'Invalid environment',
    })

  await handleOptimize({ ...options, cwd })
  expect(process.exitCode).toBe(1)
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('does not support overrides'),
  )

  await handleOptimize({ ...options, cwd, outputKind: 'json' })
  expect(process.exitCode).toBe(3)
  expect(JSON.parse(vi.mocked(logger.log).mock.lastCall![0])).toMatchObject({
    ok: false,
    message: 'Invalid environment',
  })
  expect(runAgentInstall).not.toHaveBeenCalled()
})

it('converts planning exceptions to a CLI error', async () => {
  await rm(env.lockPath)
  await handleOptimize({ ...options, cwd, dryRun: true })
  expect(process.exitCode).toBe(1)
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('Could not plan dependency changes'),
  )
  expect(runAgentInstall).not.toHaveBeenCalled()
})

it('rejects prune combined with another optimization operation', async () => {
  await handleOptimize({ ...options, cwd, prune: true, pin: true })
  expect(process.exitCode).toBe(1)
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('Use --prune on its own'),
  )
})

it('lists configured pnpm overrides in JSON and explains an unsupported npm inventory', async () => {
  vi.mocked(listPnpmLockfileNames).mockResolvedValue(new Set(['example']))
  const pnpmLock = 'lockfileVersion: "9.0"\nimporters: {".": {}}\n'
  const lockPath = path.join(cwd, 'pnpm-lock.yaml')
  await Promise.all([
    writeFile(lockPath, pnpmLock),
    writeFile(
      path.join(cwd, 'pnpm-workspace.yaml'),
      'packages: []\noverrides:\n  example: 1.0.0\n',
    ),
  ])
  vi.mocked(detectAndValidatePackageEnvironment)
    .mockResolvedValueOnce({
      ok: true,
      data: {
        ...env,
        agent: PNPM,
        lockName: 'pnpm-lock.yaml',
        lockPath,
        lockSrc: pnpmLock,
      },
    })
    .mockResolvedValueOnce({ ok: true, data: env })

  await handleOptimize({
    ...options,
    cwd,
    listOverrides: true,
    outputKind: 'json',
  })
  expect(JSON.parse(vi.mocked(logger.log).mock.lastCall![0])).toMatchObject({
    ok: true,
    data: {
      overrides: [{ selector: 'example', value: '1.0.0', owner: 'untracked' }],
    },
  })

  await handleOptimize({ ...options, cwd, listOverrides: true })
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('Cannot list pnpm overrides'),
  )
})

it('reports missing package details from detection', async () => {
  vi.mocked(detectAndValidatePackageEnvironment).mockResolvedValueOnce({
    ok: true,
    data: undefined,
  })
  await handleOptimize({ ...options, cwd })
  expect(process.exitCode).toBe(1)
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('No package found'),
  )
})

it('formats empty and configured override lists and reports unsupported pruning', async () => {
  const lockPath = path.join(cwd, 'pnpm-lock.yaml')
  const lockSrc = 'lockfileVersion: "9.0"\nimporters: {".": {}}\n'
  const workspace = path.join(cwd, 'pnpm-workspace.yaml')
  await writeFile(lockPath, lockSrc)
  const pnpmEnv: EnvDetails = {
    ...env,
    agent: PNPM,
    lockName: 'pnpm-lock.yaml',
    lockPath,
    lockSrc,
  }
  vi.mocked(listPnpmLockfileNames).mockResolvedValue(new Set(['fixture']))
  vi.mocked(detectAndValidatePackageEnvironment)
    .mockResolvedValueOnce({ ok: true, data: pnpmEnv })
    .mockResolvedValueOnce({ ok: true, data: pnpmEnv })
  await handleOptimize({ ...options, cwd, listOverrides: true })
  expect(logger.log).toHaveBeenCalledWith('No pnpm workspace overrides.')
  await writeFile(workspace, 'overrides:\n  fixture: 1.0.0\n')
  await handleOptimize({ ...options, cwd, listOverrides: true })
  expect(logger.log).toHaveBeenCalledWith(
    expect.stringContaining('fixture = 1.0.0 (untracked)'),
  )
  await handleOptimize({ ...options, cwd, prune: true })
  expect(process.exitCode).toBe(1)
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('Cannot prune pnpm overrides'),
  )
})

it('reports the prune operation for an empty pnpm workspace', async () => {
  const lockPath = path.join(cwd, 'pnpm-lock.yaml')
  const lockSrc = 'lockfileVersion: "9.0"\nimporters: {".": {}}\n'
  const manifest = path.join(cwd, 'pnpm-workspace.yaml')
  const contents = 'packages: []\n'
  await Promise.all([
    writeFile(lockPath, lockSrc),
    writeFile(manifest, contents),
  ])
  vi.mocked(detectAndValidatePackageEnvironment).mockResolvedValue({
    ok: true,
    data: {
      ...env,
      agent: PNPM,
      lockName: 'pnpm-lock.yaml',
      lockPath,
      lockSrc,
    },
  })
  await handleOptimize({ ...options, cwd, prune: true, dryRun: true })
  expect(logger.log).toHaveBeenCalledWith('No pnpm workspace overrides.')
  await handleOptimize({
    ...options,
    cwd,
    prune: true,
    dryRun: true,
    outputKind: 'json',
  })
  expect(
    JSON.parse(String(vi.mocked(logger.log).mock.lastCall?.[0])),
  ).toMatchObject({
    ok: true,
    data: { overrides: [] },
  })
  expect(await readFile(manifest, 'utf8')).toBe(contents)
})

it.each([true, false])(
  'reports that no overrides are needed with dry-run set to %s',
  async dryRun => {
    vi.mocked(isSeaBuild).mockReturnValue(true)
    vi.mocked(optimizeNative).mockResolvedValue({
      ok: true,
      data: {
        addedCount: 0,
        updatedCount: 0,
        pkgJsonChanged: false,
        addedInWorkspaces: 0,
        updatedInWorkspaces: 0,
        ...(dryRun ? { changes: [] } : {}),
      },
    })
    await handleOptimize({ ...options, cwd, dryRun })
    expect(logger.log).toHaveBeenCalledWith(
      dryRun
        ? 'No changes planned.'
        : 'Scan complete. No Socket.dev optimized overrides applied.',
    )
  },
)

it('forwards native CLI dry-run, production and JSON flags to the optimizer', async () => {
  vi.mocked(isSeaBuild).mockReturnValue(true)
  vi.mocked(optimizeNative).mockResolvedValue({
    ok: true,
    data: {
      addedCount: 0,
      updatedCount: 0,
      pkgJsonChanged: false,
      addedInWorkspaces: 0,
      updatedInWorkspaces: 0,
      changes: [],
    },
  })
  await cmdOptimize.run([cwd, '--dry-run', '--prod', '--json'], import.meta, {
    parentName: 'socket',
  })
  expect(optimizeNative).toHaveBeenCalledExactlyOnceWith(env, true, true)
  expect(
    JSON.parse(String(vi.mocked(logger.log).mock.lastCall?.[0])),
  ).toMatchObject({
    ok: true,
    data: { changes: [] },
  })
})
