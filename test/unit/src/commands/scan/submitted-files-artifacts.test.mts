import { promises as fs } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { extract } from 'tar'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  assertSubmittedFilesInsideRoot,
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

describe('assertSubmittedFilesInsideRoot', () => {
  it('rejects a file link that resolves outside the scan root', async () => {
    const cwd = await makeDirectory()
    const outside = path.join(await makeDirectory(), 'secret.txt')
    await writeFile(outside, 'outside')
    await fs.symlink(outside, path.join(cwd, 'package.json'))
    await expect(
      assertSubmittedFilesInsideRoot(['package.json'], cwd),
    ).rejects.toThrow('package.json resolves outside the scan root.')
  })

  it('checks links under an explicit scan target outside cwd', async () => {
    const cwd = await makeDirectory()
    const project = await makeDirectory()
    const other = await makeDirectory()
    const outside = path.join(other, 'package.json')
    await writeFile(outside, '{}')
    await fs.symlink(other, path.join(project, 'linked'), 'junction')
    const files = [path.join(project, 'linked', 'package.json')]
    await expect(
      assertSubmittedFilesInsideRoot(files, cwd, [project]),
    ).rejects.toThrow('resolves outside the scan root')
    await expect(
      assertSubmittedFilesInsideRoot(files, cwd, [
        path.join(project, '**', 'package.json'),
      ]),
    ).rejects.toThrow('resolves outside the scan root')
    await writeFile(path.join(project, 'real.json'), '{}')
    const inside = path.join(project, 'package.json')
    await fs.symlink(path.join(project, 'real.json'), inside)
    await expect(
      assertSubmittedFilesInsideRoot([inside], cwd, [project]),
    ).resolves.toBeUndefined()
  })

  it('checks each batch even when the last file is a link outside the root', async () => {
    const cwd = await makeDirectory()
    const other = path.join(await makeDirectory(), 'package.json')
    await writeFile(other, '{}')
    await fs.symlink(other, path.join(cwd, 'package.json'))
    const files = Array.from({ length: 64 }, (_, i) => `missing-${i}.json`)
    await expect(
      assertSubmittedFilesInsideRoot([...files, 'package.json'], cwd),
    ).rejects.toThrow('outside the scan root')
  })

  it('fails when the file system cannot verify a path', async () => {
    const cwd = await makeDirectory()
    const realCwd = await fs.realpath(cwd)
    vi.spyOn(fs, 'realpath')
      .mockResolvedValueOnce(realCwd)
      .mockRejectedValueOnce(
        Object.assign(new Error('File system error'), {
          code: 'EIO',
        }),
      )
    await expect(
      assertSubmittedFilesInsideRoot(['package.json'], cwd),
    ).rejects.toThrow('File system error')
  })

  it('accepts links inside the root, missing files and generated outside files', async () => {
    const cwd = await makeDirectory()
    const outside = path.join(await makeDirectory(), 'generated.json')
    await writeFile(outside, 'generated')
    await mkdir(path.join(cwd, 'real'))
    await writeFile(path.join(cwd, 'real', 'package.json'), '{}')
    await fs.symlink(
      path.join(cwd, 'real', 'package.json'),
      path.join(cwd, 'package.json'),
    )
    await fs.symlink(path.join(cwd, 'real'), path.join(cwd, 'linked'))
    await expect(
      assertSubmittedFilesInsideRoot(
        ['package.json', 'linked/package.json', 'missing.json', outside],
        cwd,
      ),
    ).resolves.toBeUndefined()
  })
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
  it('archives the contents of an internal link under its manifest name', async () => {
    const cwd = await makeDirectory()
    const manifest = path.join(cwd, 'package.json')
    const target = path.join(cwd, 'real.json')
    await writeFile(target, '{}')
    await fs.symlink(target, manifest)
    const archive = path.join(cwd, 'inputs.tar.gz')
    await saveArchive([manifest], cwd, archive)
    const output = await makeDirectory()
    await extract({ cwd: output, file: archive })
    const saved = path.join(output, 'package.json')
    expect((await fs.lstat(saved)).isFile()).toBe(true)
    expect(await readFile(saved, 'utf8')).toBe('{}')
  })

  it('refuses a manifest link to a file outside the project', async () => {
    const cwd = await makeDirectory()
    const outside = path.join(await makeDirectory(), 'real.json')
    await writeFile(outside, '{}')
    await fs.symlink(outside, path.join(cwd, 'package.json'))
    await expect(
      saveArchive(['package.json'], cwd, path.join(cwd, 'archive')),
    ).rejects.toThrow('outside the scan root')
  })

  it('does not follow a link in place of an external generated file', async () => {
    const cwd = await makeDirectory()
    const external = path.join(await makeDirectory(), 'generated.json')
    const target = path.join(cwd, 'real.json')
    await writeFile(target, '{}')
    await fs.symlink(target, external)
    await expect(
      stageSubmittedFiles(
        [external],
        cwd,
        new Set([external]),
        await makeDirectory(),
      ),
    ).rejects.toThrow('not a regular file')
  })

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
