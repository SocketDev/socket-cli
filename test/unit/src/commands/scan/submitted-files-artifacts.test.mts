import { promises as fs } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { writeSubmittedFilesList } from '../../../../../src/commands/scan/submitted-files-artifacts.mts'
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
      [path.resolve(cwd, '../build/socket-facts.json')],
      cwd,
      output,
      new Set([path.resolve(cwd, '../build/socket-facts.json')]),
    )

    const contents = await readFile(output, 'utf8')
    expect(contents).toContain('socket-facts.json')
    expect(JSON.parse(contents)).toEqual({ files: ['socket-facts.json'] })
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
