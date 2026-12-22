import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'

import { create } from 'tar'
import { expect, it } from 'vitest'

import { stageCoana } from '../../../../../src/sea/stage/coana.mts'
import { withTmpDir } from '../../../../../src/utils/fs.mts'

async function fixture(root: string, names: string[]) {
  await Promise.all(
    names.map(filename => fs.writeFile(path.join(root, filename), filename)),
  )
  const archive = path.join(root, 'cli.tar.gz')
  await create({ cwd: root, file: archive, gzip: true }, names)
  const bytes = await fs.readFile(archive)
  const pin = {
    version: '15.16.0',
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length,
  }
  return { archive, pin, stage: path.join(root, 'stage') }
}

it('stages both files from the pinned Coana core', async () => {
  await withTmpDir('sea-coana-stage-', async root => {
    const { archive, pin, stage } = await fixture(root, [
      'cli.mjs',
      'cli-wrapper.mjs',
    ])
    const result = await stageCoana(stage, archive, pin)
    expect(result).toMatchObject({
      version: pin.version,
      archiveSha256: pin.sha256,
      archiveSize: pin.size,
      entrypoint: 'tools/coana/cli-wrapper.mjs',
      source: `https://storage.googleapis.com/socket-coana-cli/objects/${pin.sha256}.tar.gz`,
    })
    expect(await fs.readFile(path.join(stage, result.entrypoint), 'utf8')).toBe(
      'cli-wrapper.mjs',
    )
    expect(
      await fs.readFile(path.join(stage, 'tools/coana/cli.mjs'), 'utf8'),
    ).toBe('cli.mjs')
  })
})

it('rejects a mismatched archive before extracting files', async () => {
  await withTmpDir('sea-coana-stage-', async root => {
    const { archive, pin, stage } = await fixture(root, ['cli.mjs'])
    await expect(
      stageCoana(stage, archive, { ...pin, size: pin.size + 1 }),
    ).rejects.toThrow('size')
    await expect(
      stageCoana(stage, archive, { ...pin, sha256: '0'.repeat(64) }),
    ).rejects.toThrow('does not match')
    await expect(fs.stat(stage)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

it('requires the Coana launcher and the core file', async () => {
  await withTmpDir('sea-coana-stage-', async root => {
    const { archive, pin, stage } = await fixture(root, ['cli.mjs'])
    await expect(stageCoana(stage, archive, pin)).rejects.toThrow(
      'Missing Coana core files: cli-wrapper.mjs',
    )
  })
})

it('rejects extra files in a core archive', async () => {
  await withTmpDir('sea-coana-stage-', async root => {
    const { archive, pin, stage } = await fixture(root, [
      'cli.mjs',
      'cli-wrapper.mjs',
      'extra.mjs',
    ])
    await expect(stageCoana(stage, archive, pin)).rejects.toThrow(
      'Unexpected entry in the Coana core archive: extra.mjs',
    )
  })
})
