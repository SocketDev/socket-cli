import { EventEmitter } from 'node:events'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runCdxgen } from '../../../../../src/commands/manifest/run-cdxgen.mts'
import { spawnCdxgenDlx, spawnSynpDlx } from '../../../../../src/utils/dlx.mts'
import { findUp } from '../../../../../src/utils/fs.mts'

vi.mock('../../../../../src/utils/dlx.mts', () => ({
  spawnCdxgenDlx: vi.fn(),
  spawnSynpDlx: vi.fn(),
}))

// This fixture uses Yarn Classic and must not launch the host's Yarn shim.
vi.mock('../../../../../src/utils/yarn-version.mts', () => ({
  isYarnBerry: () => false,
}))

vi.mock('../../../../../src/utils/fs.mts', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../../../src/utils/fs.mts')>()),
  findUp: vi.fn(),
}))

let cwd: string
let lock: string
let stage: string

beforeEach(async () => {
  vi.resetAllMocks()
  cwd = await mkdtemp(path.join(tmpdir(), 'socket-cdxgen-launch-'))
  lock = path.join(cwd, 'package-lock.json')
  vi.spyOn(process, 'cwd').mockReturnValue(cwd)
  await Promise.all([
    mkdir(path.join(cwd, 'node_modules')),
    writeFile(path.join(cwd, 'package.json'), '{}'),
    writeFile(path.join(cwd, 'yarn.lock'), '# yarn lockfile v1'),
  ])
  vi.mocked(findUp).mockImplementation(async filename =>
    filename === 'yarn.lock' ? path.join(cwd, filename) : undefined,
  )
  vi.mocked(spawnSynpDlx).mockImplementation(async args => {
    stage = path.dirname(args[1]!)
    expect(await realpath(path.dirname(path.dirname(stage)))).toBe(
      await realpath(tmpdir()),
    )
    expect(path.basename(stage)).toBe(path.basename(cwd))
    expect((await readdir(cwd)).sort()).toEqual([
      'node_modules',
      'package.json',
      'yarn.lock',
    ])
    const spawnPromise = writeFile(path.join(stage, 'package-lock.json'), '{}')
    return { spawnPromise } as unknown as Awaited<
      ReturnType<typeof spawnSynpDlx>
    >
  })
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(cwd, { force: true, recursive: true })
})

it('scans the temporary lockfile and cleans up if cdxgen cannot start', async () => {
  const error = new Error('cdxgen did not start')
  vi.mocked(spawnCdxgenDlx).mockImplementation(async args => {
    expect(args).toEqual(['--type', 'npm', '--output', 'bom.json', stage])
    expect((await readdir(cwd)).sort()).toEqual([
      'node_modules',
      'package.json',
      'yarn.lock',
    ])
    expect(await readFile(path.join(stage, 'package-lock.json'), 'utf8')).toBe(
      '{}',
    )
    throw error
  })
  await expect(runCdxgen({ type: ['js'], output: 'bom.json' })).rejects.toBe(
    error,
  )
  await expect(readdir(path.dirname(stage))).rejects.toMatchObject({
    code: 'ENOENT',
  })
})

it('keeps the temporary lockfile until the cdxgen child finishes', async () => {
  const child = new EventEmitter()
  let finish!: () => void
  const promise = new Promise<{ code: number; signal: null }>(resolve => {
    finish = () => resolve({ code: 0, signal: null })
  })
  vi.mocked(spawnCdxgenDlx).mockResolvedValue({
    spawnPromise: Object.assign(promise, { process: child, stdin: null }),
  } as Awaited<ReturnType<typeof spawnCdxgenDlx>>)

  const { spawnPromise } = await runCdxgen({ type: ['js'], _: ['.'] })
  expect(spawnPromise.process).toBe(child)
  expect(await readFile(path.join(stage, 'package-lock.json'), 'utf8')).toBe(
    '{}',
  )
  await expect(readFile(lock)).rejects.toMatchObject({ code: 'ENOENT' })
  finish()
  await expect(spawnPromise).resolves.toMatchObject({ code: 0 })
  await expect(readdir(path.dirname(stage))).rejects.toMatchObject({
    code: 'ENOENT',
  })
})

it('keeps a project lockfile created while Synp runs', async () => {
  const convert = vi.mocked(spawnSynpDlx).getMockImplementation()!
  vi.mocked(spawnSynpDlx).mockImplementation(async (...args) => {
    const result = await convert(...args)
    await writeFile(lock, '{"custom":true}')
    return result
  })
  const error = new Error('cdxgen did not start')
  vi.mocked(spawnCdxgenDlx).mockRejectedValue(error)

  await expect(runCdxgen({ type: ['js'] })).rejects.toBe(error)
  expect(await readFile(lock, 'utf8')).toBe('{"custom":true}')
  await expect(readdir(path.dirname(stage))).rejects.toMatchObject({
    code: 'ENOENT',
  })
})

it('cleans up after conversion fails and scans the original Yarn project', async () => {
  const convert = vi.mocked(spawnSynpDlx).getMockImplementation()!
  vi.mocked(spawnSynpDlx).mockImplementation(async (...args) => {
    await (await convert(...args)).spawnPromise
    throw new Error('conversion failed')
  })
  const error = new Error('cdxgen did not start')
  vi.mocked(spawnCdxgenDlx).mockRejectedValue(error)

  await expect(runCdxgen({ type: ['js'], _: ['.'] })).rejects.toBe(error)
  expect(spawnCdxgenDlx).toHaveBeenCalledWith(
    ['--type', 'js', '.'],
    expect.anything(),
  )
  await expect(readdir(path.dirname(stage))).rejects.toMatchObject({
    code: 'ENOENT',
  })
  await expect(readFile(lock)).rejects.toMatchObject({ code: 'ENOENT' })
})

it.each([
  { type: ['js'], _: ['another-project'] },
  { type: ['js', 'java'] },
  { type: ['js'], help: true },
  { type: ['js'], version: true },
  { type: ['js'], server: true },
  { type: ['js'], lifecycle: 'build' },
  { type: ['js'], 'install-deps': true },
  { type: ['js'], recurse: true },
])('runs cdxgen without staging a lockfile for %j', async argv => {
  const error = new Error('cdxgen did not start')
  vi.mocked(spawnCdxgenDlx).mockRejectedValue(error)
  await expect(runCdxgen(argv)).rejects.toBe(error)
  expect(spawnSynpDlx).not.toHaveBeenCalled()
  await expect(readFile(lock)).rejects.toMatchObject({ code: 'ENOENT' })
})
