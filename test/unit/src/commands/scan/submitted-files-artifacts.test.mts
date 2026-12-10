import { existsSync, promises as fs } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { extract } from 'tar'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  writeManifestArchive,
  writeSubmittedFilesList,
} from '../../../../../src/commands/scan/submitted-files-artifacts.mts'
import { logger } from '../../../../../src/utils/logger.mts'

const temporaryDirectories: string[] = []

async function makeDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'submitted-files-'))
  temporaryDirectories.push(directory)
  return directory
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map(directory => rm(directory, { recursive: true, force: true })),
  )
})

describe('writeSubmittedFilesList', () => {
  it('writes sorted, unique repository relative paths, including generated files', async () => {
    const cwd = await makeDirectory()
    await writeFile(path.join(cwd, 'package-lock.json'), '{}')
    await writeFile(path.join(cwd, 'Pipfile.lock'), '{}')
    await writeFile(path.join(cwd, 'generated.cdx.json'), '{}')
    const output = path.join(cwd, 'submitted.json')

    await writeSubmittedFilesList(
      [
        path.join(cwd, 'generated.cdx.json'),
        path.join(cwd, 'package-lock.json'),
        path.join(cwd, 'Pipfile.lock'),
        path.join(cwd, 'generated.cdx.json'),
      ],
      cwd,
      output,
    )

    expect(JSON.parse(await readFile(output, 'utf8'))).toEqual({
      files: ['Pipfile.lock', 'generated.cdx.json', 'package-lock.json'],
    })
  })

  it('keeps the write result if temporary file cleanup fails', async () => {
    const cwd = await makeDirectory()
    const output = path.join(cwd, 'submitted.json')
    const warning = vi.spyOn(logger, 'warn')
    vi.spyOn(fs, 'rm').mockRejectedValue(new Error('file is busy'))

    await writeSubmittedFilesList([], cwd, output)
    expect(JSON.parse(await readFile(output, 'utf8'))).toEqual({ files: [] })
    await expect(
      writeSubmittedFilesList([], cwd, output),
    ).rejects.toMatchObject({ code: 'EEXIST' })
    expect(warning).toHaveBeenCalledWith(
      expect.stringContaining('file is busy'),
    )
  })

  it('uses only a basename for generated files outside the repository', async () => {
    const cwd = await makeDirectory()
    const output = path.join(cwd, 'submitted.json')

    await writeSubmittedFilesList(
      ['/private/build/socket-facts.json'],
      cwd,
      output,
    )

    const contents = await readFile(output, 'utf8')
    expect(contents).toContain('socket-facts.json')
    expect(contents).not.toContain('/private/build')
  })

  it('does not overwrite an existing destination', async () => {
    const cwd = await makeDirectory()
    const output = path.join(cwd, 'submitted.json')
    await writeFile(output, 'keep')

    await expect(writeSubmittedFilesList([], cwd, output)).rejects.toThrow()
    expect(await readFile(output, 'utf8')).toBe('keep')
  })
})

describe('writeManifestArchive', () => {
  it('archives submitted files with their original paths and contents even when the archive is named files', async () => {
    const cwd = await makeDirectory()
    const nested = path.join(cwd, 'packages', 'api', 'package-lock.json')
    const generated = path.join(cwd, 'generated.cdx.json')
    await mkdir(path.dirname(nested), { recursive: true })
    await writeFile(nested, 'lock data')
    await writeFile(generated, 'sbom data')
    const archive = path.join(cwd, 'files')
    const secondArchive = path.join(cwd, 'submitted-copy.tar.gz')
    const extracted = path.join(cwd, 'extracted')

    await writeManifestArchive([generated, nested], cwd, archive)
    await writeManifestArchive([nested, generated], cwd, secondArchive)
    expect(await readFile(archive)).toEqual(await readFile(secondArchive))
    await mkdir(extracted)
    await extract({ cwd: extracted, file: archive })

    expect(
      await readFile(path.join(extracted, 'generated.cdx.json'), 'utf8'),
    ).toBe('sbom data')
    expect(
      await readFile(
        path.join(extracted, 'packages/api/package-lock.json'),
        'utf8',
      ),
    ).toBe('lock data')
  })

  it('removes temporary output and preserves an existing archive on failure', async () => {
    const cwd = await makeDirectory()
    const archive = path.join(cwd, 'submitted.tar.gz')
    await writeFile(archive, 'keep')

    await expect(
      writeManifestArchive([path.join(cwd, 'missing.json')], cwd, archive),
    ).rejects.toThrow()
    expect(await readFile(archive, 'utf8')).toBe('keep')
  })

  it('rejects external files with colliding archive basenames', async () => {
    const cwd = await makeDirectory()
    const left = path.join(cwd, 'left', 'generated.json')
    const right = path.join(cwd, 'right', 'generated.json')
    await mkdir(path.dirname(left), { recursive: true })
    await mkdir(path.dirname(right), { recursive: true })
    await writeFile(left, 'left')
    await writeFile(right, 'right')
    const archive = path.join(cwd, 'submitted.tar.gz')

    await expect(
      writeManifestArchive([left, right], path.join(cwd, 'elsewhere'), archive),
    ).rejects.toThrow('Multiple submitted files map to path generated.json')
    expect(existsSync(archive)).toBe(false)
  })
})
