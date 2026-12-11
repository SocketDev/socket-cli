import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { expect, it, onTestFinished, vi } from 'vitest'

import { planOptimization } from '../../../../../src/commands/optimize/apply-optimization.mts'
import constants, {
  NPM,
  PACKAGE_JSON,
  PACKAGE_LOCK_JSON,
  PNPM_LOCK_YAML,
  PNPM_WORKSPACE_YAML,
} from '../../../../../src/constants.mts'
import { readPackageJson } from '../../../../../src/utils/packages.mts'

import type { EnvDetails } from '../../../../../src/utils/package-environment.mts'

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
