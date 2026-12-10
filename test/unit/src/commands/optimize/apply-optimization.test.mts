import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { expect, it, onTestFinished } from 'vitest'

import { planOptimization } from '../../../../../src/commands/optimize/apply-optimization.mts'
import {
  NPM,
  PACKAGE_JSON,
  PACKAGE_LOCK_JSON,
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
