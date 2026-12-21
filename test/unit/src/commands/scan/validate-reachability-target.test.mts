import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { expect, it } from 'vitest'

import { validateReachabilityTarget } from '../../../../../src/commands/scan/validate-reachability-target.mts'

it('accepts an in-tree directory beginning with two dots', async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'socket-reach-target-'))
  try {
    await mkdir(path.join(cwd, '..fixtures'))
    expect(await validateReachabilityTarget(['..fixtures'], cwd)).toEqual({
      isDirectory: true,
      isInsideCwd: true,
      isValid: true,
      targetExists: true,
    })
    expect(await validateReachabilityTarget(['..'], cwd)).toMatchObject({
      isInsideCwd: false,
    })
  } finally {
    await rm(cwd, { force: true, recursive: true })
  }
})

it.each([{ targets: [] }, { targets: ['app', 'lib'] }])(
  'rejects an invalid number of reachability targets ($targets)',
  async ({ targets }) => {
    expect(await validateReachabilityTarget(targets, process.cwd())).toEqual({
      isDirectory: false,
      isInsideCwd: false,
      isValid: false,
      targetExists: false,
    })
  },
)
