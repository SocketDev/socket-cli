import { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { runCdxgen } from '../../../../../src/commands/manifest/run-cdxgen.mts'
import { runCdxgen as runEmbeddedCdxgen } from '../../../../../src/sea/adapters/cdxgen.mts'
import {
  assertEmbeddedToolAvailable,
  isSea,
} from '../../../../../src/sea/runtime.mts'
import { spawnCdxgenDlx, spawnSynpDlx } from '../../../../../src/utils/dlx.mts'
import { findUp } from '../../../../../src/utils/fs.mts'
import { logger } from '../../../../../src/utils/logger.mts'

vi.mock('../../../../../src/sea/adapters/cdxgen.mts', () => ({
  runCdxgen: vi.fn(),
}))
vi.mock(import('../../../../../src/sea/runtime.mts'), async original => ({
  ...(await original()),
  assertEmbeddedToolAvailable: vi.fn(),
  isSea: vi.fn(() => false),
}))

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

it('preserves the cdxgen failure when the temporary directory cannot be removed', async ({
  onTestFinished,
}) => {
  const launchError = new Error('cdxgen did not start')
  const remove = fs.rm.bind(fs)
  const warn = vi.spyOn(logger, 'warn').mockReturnValue(logger)
  vi.mocked(spawnCdxgenDlx).mockImplementation(async () => {
    const directory = path.dirname(stage)
    onTestFinished(() => remove(directory, { recursive: true, force: true }))
    vi.spyOn(fs, 'rm').mockImplementation(async (target, options) => {
      if (target === directory) {
        throw new Error('directory busy')
      }
      await remove(target, options)
    })
    throw launchError
  })

  await expect(runCdxgen({ type: ['js'] })).rejects.toBe(launchError)
  expect(warn).toHaveBeenCalledWith(
    'Could not remove the temporary directory for cdxgen.',
  )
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

it('falls back to the original Yarn input when the conversion output is a directory', async () => {
  vi.mocked(spawnSynpDlx).mockImplementation(async args => {
    stage = path.dirname(args[1]!)
    const spawnPromise = mkdir(path.join(stage, 'package-lock.json'))
    return {
      spawnPromise: Object.assign(
        spawnPromise.then(() => ({ code: 0, signal: null })),
        {
          process: new EventEmitter(),
        },
      ),
    }
  })
  const failure = new Error('fixture cdxgen launch ended')
  vi.mocked(spawnCdxgenDlx).mockRejectedValueOnce(failure)

  await expect(runCdxgen({ type: ['js'], _: ['.'] })).rejects.toBe(failure)
  expect(spawnCdxgenDlx).toHaveBeenCalledExactlyOnceWith(
    ['--type', 'js', '.'],
    expect.anything(),
  )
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

describe('embedded cdxgen', () => {
  beforeEach(() => {
    vi.mocked(isSea).mockReturnValue(true)
  })

  it.each([
    { args: { deep: true }, message: 'does not support --deep' },
    { args: { unknown: true }, message: 'does not support --unknown' },
    { args: { help: true }, message: 'Help output is handled' },
    { args: { lifecycle: 'build' }, message: 'only the pre-build lifecycle' },
    { args: { type: 'java' }, message: 'only npm projects' },
    {
      args: { _: ['.', '.'] },
      message: 'one project at the current working directory',
    },
    {
      args: { '--': ['--debug'] },
      message: 'does not support arguments after --',
    },
  ])(
    'rejects unsupported options $args before starting the bundled payload',
    async ({ args, message }) => {
      await expect(runCdxgen(args)).rejects.toThrow(message)
      expect(runEmbeddedCdxgen).not.toHaveBeenCalled()
      expect(spawnCdxgenDlx).not.toHaveBeenCalled()
    },
  )

  it.each([
    {
      file: 'pnpm-lock.yaml',
      contents: '',
      message: 'without shrinkwrap, pnpm, or Rush',
    },
    {
      file: 'package.json',
      contents: 'missing object',
      message: 'valid root package.json',
    },
    {
      file: 'package.json',
      contents: '[]',
      message: 'valid root package.json object',
    },
    {
      file: 'package.json',
      contents: '{"workspaces":["packages/*"]}',
      message: 'does not support workspaces',
    },
    {
      file: 'package.json',
      contents: '{"optionalDependencies":{"example":"file:../example"}}',
      message: 'does not support local or workspace dependencies',
    },
    {
      file: 'yarn.lock',
      contents: '__metadata:\n  version: 8\n',
      message: 'lockfile v1 only',
    },
  ])(
    'rejects incompatible $file before launching cdxgen',
    async ({ contents, file, message }) => {
      await writeFile(path.join(cwd, file), contents)
      await expect(runCdxgen({})).rejects.toThrow(message)
      expect(assertEmbeddedToolAvailable).not.toHaveBeenCalled()
    },
  )

  it('explains when Yarn packages have yet to be installed', async () => {
    await rm(path.join(cwd, 'node_modules'), { recursive: true })
    await expect(runCdxgen({})).rejects.toThrow(
      'requires an existing node_modules directory',
    )
    expect(runEmbeddedCdxgen).not.toHaveBeenCalled()
  })

  it('requires a supported project lockfile', async () => {
    await rm(path.join(cwd, 'yarn.lock'))
    await expect(runCdxgen({})).rejects.toThrow(
      'requires npm package-lock v3 or Yarn Classic lockfile v1',
    )
    expect(runEmbeddedCdxgen).not.toHaveBeenCalled()
  })

  it('rejects npm and Yarn inputs together and protects the conversion output', async () => {
    await writeFile(lock, '{"lockfileVersion":3}')
    await expect(runCdxgen({})).rejects.toThrow('both npm and Yarn lockfiles')
    await rm(lock)
    await expect(runCdxgen({ output: './package-lock.json' })).rejects.toThrow(
      'SBOM output path',
    )
    expect(runEmbeddedCdxgen).not.toHaveBeenCalled()
  })

  it.each([
    { contents: 'bad-json', message: 'valid npm package-lock.json' },
    { contents: '{"lockfileVersion":2}', message: 'npm package-lock v3' },
  ])(
    'rejects an invalid npm lockfile ($contents)',
    async ({ contents, message }) => {
      await rm(path.join(cwd, 'yarn.lock'))
      await writeFile(lock, contents)
      await expect(runCdxgen({})).rejects.toThrow(message)
      expect(runEmbeddedCdxgen).not.toHaveBeenCalled()
    },
  )

  it.each([false, true])(
    'passes the supported lockfile to the worker (Yarn Classic %s)',
    async yarn => {
      if (!yarn) {
        await rm(path.join(cwd, 'yarn.lock'))
        await writeFile(lock, '{"lockfileVersion":3}')
      }
      const result = { code: 0, signal: null }
      vi.mocked(runEmbeddedCdxgen).mockImplementation(
        async (_root, _output, _options, beforeExit) => {
          beforeExit?.()
          return {
            spawnPromise: Object.assign(Promise.resolve(result), {
              process: new EventEmitter(),
            }),
          }
        },
      )
      const before = process.listenerCount('SIGINT')

      const { spawnPromise } = await runCdxgen({
        lifecycle: 'pre-build',
        type: 'npm',
        output: '-',
      })
      await expect(spawnPromise).resolves.toEqual(result)

      expect(runEmbeddedCdxgen).toHaveBeenCalledExactlyOnceWith(
        cwd,
        '-',
        expect.objectContaining({
          convertYarnLock: yarn,
          stdio: 'inherit',
          signal: expect.any(AbortSignal),
        }),
        expect.any(Function),
      )
      expect(assertEmbeddedToolAvailable).toHaveBeenCalledWith(
        'cdxgen',
        yarn ? 'manifest-cdxgen-yarn-classic' : 'manifest-cdxgen-npm-lock-v3',
      )
      expect(spawnCdxgenDlx).not.toHaveBeenCalled()
      expect(process.listenerCount('SIGINT')).toBe(before)
    },
  )

  it('removes launch signal handlers even when the worker cannot start', async () => {
    const counts = ['SIGINT', 'SIGTERM', 'SIGHUP'].map(signal =>
      process.listenerCount(signal),
    )
    const failure = new Error('fixture worker unavailable')
    vi.mocked(runEmbeddedCdxgen).mockRejectedValue(failure)

    await expect(runCdxgen({})).rejects.toBe(failure)
    expect(
      ['SIGINT', 'SIGTERM', 'SIGHUP'].map(signal =>
        process.listenerCount(signal),
      ),
    ).toEqual(counts)
  })
})

it('preserves arguments following the option terminator when launching npm cdxgen', async () => {
  const spawnPromise = Object.assign(
    Promise.resolve({
      args: [],
      cmd: 'cdxgen',
      code: 0,
      signal: null,
      stderr: '',
      stdout: '',
    }),
    { process: new ChildProcess(), stdin: null },
  )
  vi.mocked(spawnCdxgenDlx).mockResolvedValueOnce({ spawnPromise })
  await expect(
    runCdxgen({ type: ['java'], '--': ['--literal-file'] }),
  ).resolves.toEqual({ spawnPromise })
  expect(spawnCdxgenDlx).toHaveBeenCalledWith(
    ['--type', 'java', '--', '--literal-file'],
    expect.anything(),
  )
})

describe('embedded cdxgen cancellation', () => {
  it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
    'reports %s during startup and removes signal listeners',
    async signal => {
      vi.mocked(isSea).mockReturnValue(true)
      await rm(path.join(cwd, 'yarn.lock'))
      await writeFile(lock, '{"lockfileVersion":3,"packages":{"":{}}}')
      const currentListeners = new Set(process.listeners(signal))
      vi.mocked(runEmbeddedCdxgen).mockImplementation(
        async (_cwd, _out, options) => {
          const added = process
            .listeners(signal)
            .find(listener => !currentListeners.has(listener))
          if (!added) {
            throw new Error('Expected a cdxgen signal listener')
          }
          added(signal)
          throw options?.signal?.reason
        },
      )
      const { spawnPromise } = await runCdxgen({ type: ['npm'] })
      await expect(spawnPromise).resolves.toMatchObject({
        code: null,
        signal,
        cancelled: true,
      })
      expect(new Set(process.listeners(signal))).toEqual(currentListeners)
    },
  )
})
