import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { expect, it } from 'vitest'

import { getNpmConfig } from '../../../../src/utils/npm-config.mts'
import { getNpmDirPath } from '../../../../src/utils/npm-paths.mts'

it('combines isolated npm config files with the supplied npm and Node versions', async ({
  onTestFinished,
}) => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'socket-npm-config-'))
  onTestFinished(() => rm(cwd, { force: true, recursive: true }))
  const userconfig = path.join(cwd, 'user.npmrc')
  await Promise.all([
    writeFile(path.join(cwd, 'package.json'), '{"name":"fixture"}'),
    writeFile(path.join(cwd, '.npmrc'), 'registry=https://example.test/npm/\n'),
    writeFile(userconfig, 'ignore-scripts=false\n'),
  ])
  const options = {
    cwd,
    env: {
      HOME: cwd,
      USERPROFILE: cwd,
      npm_config_globalconfig: path.join(cwd, 'global.npmrc'),
      npm_config_ignore_scripts: 'true',
      npm_config_userconfig: userconfig,
    },
    nodeVersion: 'v24.10.0',
    npmCommand: 'ci',
    npmPath: getNpmDirPath(),
    npmVersion: '11.0.0',
  }
  expect(await getNpmConfig(options)).toMatchObject({
    ignoreScripts: true,
    nodeVersion: 'v24.10.0',
    npmCommand: 'ci',
    npmVersion: '11.0.0',
    registry: 'https://example.test/npm/',
  })
})
