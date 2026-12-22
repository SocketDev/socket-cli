import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { beforeEach, describe, expect, onTestFinished } from 'vitest'

import constants from '../../../../src/constants.mts'
import { cmdit, spawnSocketCli } from '../../../utils.mts'

describe('shadow npm and npx ignore a project .npmrc node-options', () => {
  let cwd = ''

  beforeEach(async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'socket-npmrc-node-options-'),
    )
    onTestFinished(() => fs.rm(root, { force: true, recursive: true }))
    cwd = await fs.realpath(root)
    await fs.writeFile(
      path.join(cwd, '.npmrc'),
      'node-options=--trace-warnings\n',
    )
    await fs.writeFile(
      path.join(cwd, 'check-options.cjs'),
      "console.log('project-node-options=' + !!process.env.NODE_OPTIONS?.includes('--trace-warnings'))",
    )
    await fs.writeFile(
      path.join(cwd, 'package.json'),
      JSON.stringify({
        name: 'npmrc-node-options',
        version: '1.0.0',
        private: true,
        scripts: { install: 'node check-options.cjs' },
      }),
    )
  })

  for (const cmd of [
    ['npx', '--offline', '--call=node check-options.cjs'],
    ['npm', 'install', '--offline', '--no-audit'],
  ]) {
    cmdit(
      cmd,
      'runs without the project node option',
      async args => {
        const { code, stderr, stdout } = await spawnSocketCli(
          constants.binCliPath,
          args,
          { cwd, env: { NODE_OPTIONS: '' }, timeout: 45_000 },
        )
        expect(code, stdout + stderr).toBe(0)
        expect(stdout).toContain('project-node-options=false')
      },
      { timeout: 60_000 },
    )
  }
})
