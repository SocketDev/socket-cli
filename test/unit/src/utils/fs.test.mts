import { statSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  findUp,
  isDirSync,
  readFileBinary,
  readFileUtf8,
  readJson,
  readJsonSync,
  realpathOrResolved,
  safeReadFile,
  safeReadFileSync,
  safeStatsSync,
  withTmpDir,
  writeJson,
} from '../../../../src/utils/fs.mts'

vi.mock(import('node:fs'), async original => {
  const fs = await original()
  return { ...fs, statSync: vi.fn(fs.statSync) }
})

let root = ''

afterEach(async () => {
  if (root) {
    await rm(root, { recursive: true, force: true })
    root = ''
  }
})

async function createFixture(): Promise<string> {
  root = await mkdtemp(path.join(os.tmpdir(), 'socket-fs-utils-'))
  return root
}

describe('JSON filesystem helpers', () => {
  it('reads BOM-prefixed JSON with a reviver and supports nonthrowing parse errors', async () => {
    const directory = await createFixture()
    const filename = path.join(directory, 'config.json')
    await writeFile(filename, '\uFEFF{"count":"3"}')

    await expect(
      readJson(filename, {
        reviver: (_key, value) => (value === '3' ? 3 : value),
      }),
    ).resolves.toEqual({ count: 3 })
    await expect(readJson(filename, 'utf8')).resolves.toEqual({ count: '3' })
    expect(readJsonSync(filename, 'utf8')).toEqual({ count: '3' })
    await writeFile(filename, '{broken')
    await expect(readJson(filename, { throws: false })).resolves.toBeNull()
    expect(readJsonSync(filename, { throws: false })).toBeNull()
  })

  it('adds the filename to a strict JSON parse error and can ignore missing files', async () => {
    const directory = await createFixture()
    const filename = path.join(directory, 'broken.json')
    await writeFile(filename, '{broken')

    await expect(readJson(filename)).rejects.toThrow(filename)
    expect(() => readJsonSync(filename)).toThrow(filename)
    await expect(
      readJson(path.join(directory, 'missing.json'), { throws: false }),
    ).resolves.toBeNull()
    await expect(
      readJson(path.join(directory, 'missing.json')),
    ).rejects.toMatchObject({
      code: 'ENOENT',
    })
    expect(
      readJsonSync(path.join(directory, 'missing.json'), { throws: false }),
    ).toBeNull()
    expect(() => readJsonSync(path.join(directory, 'missing.json'))).toThrow()
  })

  it('writes configured indentation, line endings, final newline, and replacer output', async () => {
    const directory = await createFixture()
    const filename = path.join(directory, 'config.json')
    await writeJson(
      filename,
      { count: 3, hidden: true },
      {
        EOL: '\r\n',
        finalEOL: false,
        replacer: (key, value) => (key === 'hidden' ? undefined : value),
        spaces: 2,
      },
    )

    await expect(readFile(filename, 'utf8')).resolves.toBe(
      '{\r\n  "count": 3\r\n}',
    )

    await writeJson(
      path.join(directory, 'plain.json'),
      { enabled: true },
      'utf8',
    )
    await expect(
      readFile(path.join(directory, 'plain.json'), 'utf8'),
    ).resolves.toBe('{"enabled":true}\n')
  })
})

describe('filesystem reads and path discovery', () => {
  it('preserves binary bytes while UTF-8 reads return text', async () => {
    const directory = await createFixture()
    const filename = path.join(directory, 'payload.bin')
    const bytes = Buffer.from([0, 0x80, 0xff])
    await writeFile(filename, bytes)

    await expect(readFileBinary(filename)).resolves.toEqual(bytes)
    await expect(readFileUtf8(filename)).resolves.toBe(bytes.toString('utf8'))
    await expect(safeReadFile(filename, 'binary')).resolves.toEqual(
      bytes.toString('binary'),
    )
    expect(safeReadFileSync(filename, 'binary')).toBe(bytes.toString('binary'))
    await expect(safeReadFile(path.join(directory, 'missing'))).resolves.toBe(
      undefined,
    )
    expect(safeReadFileSync(path.join(directory, 'missing'))).toBeUndefined()
  })

  it('reports directory stats safely and finds ancestor files and directories', async () => {
    const directory = await createFixture()
    const project = path.join(directory, 'workspace', 'packages', 'app')
    await mkdir(project, { recursive: true })
    await writeFile(path.join(directory, 'workspace', 'socket.json'), '{}')
    await mkdir(path.join(directory, 'workspace', 'cache'))
    await writeFile(path.join(project, 'package.json'), '{}')

    expect(isDirSync(path.join(directory, 'workspace'))).toBe(true)
    expect(isDirSync(path.join(project, 'package.json'))).toBe(false)
    expect(isDirSync(path.join(directory, 'missing'))).toBe(false)
    expect(isDirSync('\0')).toBe(false)
    expect(safeStatsSync(path.join(directory, 'missing'))).toBeUndefined()
    expect(safeStatsSync('\0')).toBeUndefined()
    await expect(findUp('socket.json', { cwd: project })).resolves.toBe(
      path.join(directory, 'workspace', 'socket.json'),
    )
    await expect(
      findUp(['missing', 'cache'], { cwd: project, onlyDirectories: true }),
    ).resolves.toBe(path.join(directory, 'workspace', 'cache'))
    const abort = new AbortController()
    abort.abort()
    await expect(
      findUp('package.json', { cwd: project, signal: abort.signal }),
    ).resolves.toBeUndefined()
    await expect(findUp('absent', { cwd: project })).resolves.toBeUndefined()
  })

  it('resolves existing symlinks and falls back to an absolute missing path', async () => {
    const directory = await createFixture()
    const target = path.join(directory, 'target')
    const alias = path.join(directory, 'alias')
    await mkdir(target)
    await (await import('node:fs/promises')).symlink(target, alias)

    const resolvedTarget = await (await import('node:fs/promises')).realpath(
      target,
    )
    await expect(realpathOrResolved(alias)).resolves.toBe(resolvedTarget)
    await expect(
      realpathOrResolved(path.join(directory, 'future')),
    ).resolves.toBe(path.join(directory, 'future'))
  })

  it('removes temporary directories after callbacks succeed or fail', async () => {
    const result = await withTmpDir('socket-fs-success-', async directory => {
      await writeFile(path.join(directory, 'value'), 'ok')
      return await readFile(path.join(directory, 'value'), 'utf8')
    })
    expect(result).toBe('ok')

    await expect(
      withTmpDir('socket-fs-failure-', async directory => {
        expect(isDirSync(directory)).toBe(true)
        throw new Error('callback failed')
      }),
    ).rejects.toThrow('callback failed')
  })
})

it('treats a directory that vanished between filesystem checks as missing', async () => {
  const directory = await createFixture()
  const vanished = Object.assign(new Error('Directory removed'), {
    code: 'ENOENT',
  })
  vi.mocked(statSync).mockImplementationOnce(() => {
    throw vanished
  })
  expect(isDirSync(directory)).toBe(false)
})
