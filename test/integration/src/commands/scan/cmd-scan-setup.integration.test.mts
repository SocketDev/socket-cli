import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { expect, it, onTestFinished } from 'vitest'

import constants from '../../../../../src/constants.mts'
import { spawnSocketCli } from '../../../../utils.mts'

it('uses imported scan defaults and lets explicit flags override them', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-config-'))
  onTestFinished(() => fs.rm(cwd, { recursive: true, force: true }))
  await fs.writeFile(
    path.join(cwd, 'config.toml'),
    'repo="shop"\nbranch="main"',
  )
  const run = (args: string[]) =>
    spawnSocketCli(constants.binCliPath, ['scan', ...args, '--config', '{}'], {
      cwd,
    })

  const setup = await run(['setup', '--from-python', 'config.toml'])
  expect(setup.code, setup.stderr).toBe(0)

  const args = ['create', '.', '--org', 'example', '--dry-run']
  const defaults = await run(args)
  expect(defaults.code, defaults.stderr).toBe(0)
  expect(defaults.stderr).toContain(
    'Using default --repo from socket.json: shop',
  )

  const override = await run([...args, '--repo', 'store'])
  expect(override.code, override.stderr).toBe(0)
  expect(override.stderr).toContain(
    'Using default --branch from socket.json: main',
  )
  expect(override.stderr).not.toContain('Using default --repo')
})
