import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'

import crossSpawn from 'cross-spawn'
import { extract } from 'tar'
import { expect, it, onTestFinished } from 'vitest'

import { packageTarballPath } from '../../../src/paths/package-contents.mts'

it('packs Blessed and Blessed Contrib in the v1 npm CLI', async () => {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), 'socket-terminal-pack-'),
  )
  onTestFinished(() => rm(directory, { recursive: true, force: true }))

  const { name, version } = JSON.parse(
    await readFile(new URL('../../../package.json', import.meta.url), 'utf8'),
  ) as { name: string; version: string }
  const packed = crossSpawn.sync(
    'pnpm',
    ['pack', '--config.ignore-scripts=true', '--pack-destination', directory],
    { encoding: 'utf8' },
  )
  if (packed.error) {
    throw packed.error
  }
  if (packed.status !== 0) {
    throw new Error(`Could not pack the npm CLI: ${packed.stderr}`)
  }

  const files: string[] = []
  await extract({
    cwd: directory,
    file: packageTarballPath(directory, name, version),
    filter: filename => {
      files.push(filename)
      return filename.startsWith('package/external/')
    },
  })
  expect(files).toEqual(
    expect.arrayContaining([
      'package/external/blessed/lib/widgets/screen.js',
      'package/external/blessed-contrib/lib/widget/table.js',
    ]),
  )
  // Loading from the tarball catches missing shared chunks and broken paths.
  const require = createRequire(path.join(directory, 'package/package.json'))
  for (const widget of [
    'layout/grid',
    'widget/table',
    'widget/charts/bar',
    'widget/charts/line',
  ]) {
    expect(require(`./external/blessed-contrib/lib/${widget}.js`)).toBeTypeOf(
      'function',
    )
  }
  expect(files.some(file => file.startsWith('package/dist/opentui/'))).toBe(
    false,
  )
}, 30_000)
