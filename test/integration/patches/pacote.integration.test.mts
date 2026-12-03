import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'

import { expect, it } from 'vitest'

import { withTmpDir } from '../../../src/utils/fs.mts'

const require = createRequire(import.meta.url)
const Arborist = require('@npmcli/arborist')
const pacote = createRequire(require.resolve('@npmcli/arborist'))('pacote')

it('packs and extracts a local package without shipping its local patches', async () => {
  await withTmpDir('socket-pacote-', async dir => {
    const source = path.join(dir, 'source')
    const archive = path.join(dir, 'package.tgz')
    const extracted = path.join(dir, 'extracted')
    const published = { name: 'fixture', version: '1.0.0', description: 'café' }
    const local = { ...published, patchedDependencies: { dep: 'dep.patch' } }
    await mkdir(source)
    await writeFile(path.join(source, 'package.json'), JSON.stringify(local))
    await writeFile(path.join(source, 'index.js'), 'module.exports = 42\n')

    const options = { Arborist, cache: path.join(dir, 'cache'), offline: true }
    await pacote.tarball.file(source, archive, options)
    await pacote.extract(archive, extracted, options)

    expect(
      JSON.parse(await readFile(path.join(extracted, 'package.json'), 'utf8')),
    ).toEqual(published)
    expect(await readFile(path.join(extracted, 'index.js'), 'utf8')).toBe(
      'module.exports = 42\n',
    )
    expect(
      JSON.parse(await readFile(path.join(source, 'package.json'), 'utf8')),
    ).toEqual(local)
  })
})
