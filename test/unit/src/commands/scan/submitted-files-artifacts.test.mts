import { promises as fs } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { extract } from 'tar'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  stageSubmittedFiles,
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

it('rejects generated files on a different volume before opening them', async () => {
  const cwd = await makeDirectory()
  const output = await makeDirectory()
  const source = path.join(cwd, 'generated-facts.json')
  const relative = path.relative
  const root = path.parse(cwd).root
  vi.spyOn(path, 'relative').mockImplementation((from, to) =>
    to === source && (from === root || from === cwd)
      ? source
      : relative(from, to),
  )

  await expect(
    stageSubmittedFiles([source], cwd, new Set([source]), output),
  ).rejects.toThrow('A submitted file is on another volume.')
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
      [path.resolve(cwd, '../build/socket-facts.json')],
      cwd,
      output,
      new Set([path.resolve(cwd, '../build/socket-facts.json')]),
    )

    const contents = await readFile(output, 'utf8')
    expect(contents).toContain('socket-facts.json')
    expect(JSON.parse(contents)).toEqual({ files: ['socket-facts.json'] })
  })

  it('rejects the scan root itself as a submitted member', async () => {
    const cwd = await makeDirectory()
    await expect(
      writeSubmittedFilesList(['.'], cwd, path.join(cwd, 'out.json')),
    ).rejects.toThrow('portable relative path')
  })

  it('rejects paths outside the root unless the scan generated them', async () => {
    const cwd = await makeDirectory()
    const output = path.join(cwd, 'list.json')
    await expect(
      writeSubmittedFilesList(['../package.json'], cwd, output),
    ).rejects.toThrow('outside the scan root')
    await expect(fs.stat(output)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects ambiguous member names without publishing a partial list', async () => {
    const cwd = await makeDirectory()
    const output = path.join(cwd, 'list.json')
    const external = path.resolve(cwd, '../elsewhere/package.json')
    await expect(
      writeSubmittedFilesList(
        ['package.json', external],
        cwd,
        output,
        new Set([external]),
      ),
    ).rejects.toThrow('Multiple submitted files')
    await expect(fs.stat(output)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('does not overwrite an existing destination', async () => {
    const cwd = await makeDirectory()
    const output = path.join(cwd, 'submitted.json')
    await writeFile(output, 'keep')

    await expect(writeSubmittedFilesList([], cwd, output)).rejects.toThrow()
    expect(await readFile(output, 'utf8')).toBe('keep')
  })

  it('rejects external generated paths that collide after privacy-safe naming', async () => {
    const cwd = await makeDirectory()
    const output = path.join(cwd, 'submitted.json')

    const files = ['a', 'b'].map(name =>
      path.resolve(cwd, '..', name, 'facts.json'),
    )
    await expect(
      writeSubmittedFilesList(files, cwd, output, new Set(files)),
    ).rejects.toThrow('Multiple submitted files map to path facts.json')
  })
})

async function saveArchive(files: string[], cwd: string, output: string) {
  const snapshot = await stageSubmittedFiles(
    files,
    cwd,
    new Set(),
    await makeDirectory(),
  )
  await writeManifestArchive(
    snapshot,
    new Set(files.map(file => path.resolve(cwd, file))),
    output,
  )
}

describe('writeManifestArchive', () => {
  it('refuses to stage a directory or a file colliding with compressed facts', async () => {
    const cwd = await makeDirectory()
    const stage = await makeDirectory()
    await mkdir(path.join(cwd, 'folder'))
    await expect(
      stageSubmittedFiles(['folder'], cwd, new Set(), stage),
    ).rejects.toThrow('not a regular file')
    await writeFile(path.join(cwd, '.socket.facts.json.br'), 'archive')
    await expect(
      stageSubmittedFiles(
        ['.socket.facts.json', '.socket.facts.json.br'],
        cwd,
        new Set(),
        stage,
      ),
    ).rejects.toThrow('conflicts with the compressed facts')
  })

  it('archives submitted files with their original paths and contents even when the archive is named files', async () => {
    const cwd = await makeDirectory()
    const nested = path.join(cwd, '@scope', 'api', 'package-lock.json')
    const generated = path.join(cwd, 'generated.cdx.json')
    await mkdir(path.dirname(nested), { recursive: true })
    await writeFile(nested, 'lock data')
    await writeFile(generated, 'sbom data')
    const archive = path.join(cwd, 'files')
    const secondArchive = path.join(cwd, 'submitted-copy.tar.gz')
    const extracted = path.join(cwd, 'extracted')

    await saveArchive([generated, nested], cwd, archive)
    await saveArchive([nested, generated], cwd, secondArchive)
    expect(await readFile(archive)).toEqual(await readFile(secondArchive))
    await mkdir(extracted)
    await extract({ cwd: extracted, file: archive })

    expect(
      await readFile(path.join(extracted, 'generated.cdx.json'), 'utf8'),
    ).toBe('sbom data')
    expect(
      await readFile(
        path.join(extracted, '@scope/api/package-lock.json'),
        'utf8',
      ),
    ).toBe('lock data')
  })

  it('removes temporary output and preserves an existing archive on failure', async () => {
    const cwd = await makeDirectory()
    const archive = path.join(cwd, 'submitted.tar.gz')
    await writeFile(archive, 'keep')

    await expect(saveArchive(['missing'], cwd, archive)).rejects.toThrow()
    expect(await readFile(archive, 'utf8')).toBe('keep')
  })

  it('keeps generated upload names and archives only accepted inputs', async () => {
    const cwd = await makeDirectory()
    const outside = path.join(await makeDirectory(), 'generated.json')
    const omitted = path.join(cwd, 'ignored.json')
    const archive = path.join(cwd, 'archive')
    await writeFile(outside, 'generated')
    await writeFile(omitted, 'skipped')
    const snapshot = await stageSubmittedFiles(
      [outside, omitted],
      cwd,
      new Set([outside]),
      await makeDirectory(),
    )
    expect(path.relative(snapshot.cwd, snapshot.paths[0]!)).toBe(
      path.relative(cwd, outside),
    )
    await writeManifestArchive(snapshot, new Set([outside]), archive)
    const extracted = await makeDirectory()
    await extract({ cwd: extracted, file: archive })
    expect(await fs.readdir(extracted)).toEqual(['generated.json'])
    expect(await readFile(path.join(extracted, 'generated.json'), 'utf8')).toBe(
      'generated',
    )
  })

  it('rejects a directory link pointing outside the scan root', async () => {
    const cwd = await makeDirectory()
    const outside = await makeDirectory()
    await writeFile(path.join(outside, 'package.json'), 'outside')
    await fs.symlink(outside, path.join(cwd, 'link'), 'junction')
    await expect(
      saveArchive(['link/package.json'], cwd, path.join(cwd, 'archive')),
    ).rejects.toThrow('outside the scan root')
  })
})
