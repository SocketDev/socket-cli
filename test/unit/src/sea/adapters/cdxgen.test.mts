import { promises as fs } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runCdxgen } from '../../../../../src/sea/adapters/cdxgen.mts'
import { runEmbeddedJsTool } from '../../../../../src/sea/runtime.mts'

vi.mock(import('../../../../../src/sea/runtime.mts'), async original => ({
  ...(await original()),
  runEmbeddedJsTool: vi.fn(),
}))
let root: string
const lock = '{"lockfileVersion":3}\n'

beforeEach(async () => {
  vi.resetAllMocks()
  root = await mkdtemp(path.join(tmpdir(), 'cdxgen-adapter-test-'))
  await Promise.all([
    writeFile(path.join(root, 'package.json'), '{"private":true}'),
    writeFile(path.join(root, 'package-lock.json'), lock),
  ])
})

afterEach(async () => {
  await rm(root, { force: true, recursive: true })
})

it.each([false, true])(
  'isolates dependency inputs and preserves the project name (Yarn %s)',
  async yarn => {
    const beforeExit = vi.fn()
    const observed: string[] = []
    const controller = new AbortController()
    const stdout = {
      code: 0,
      signal: null,
      stdout: 'fixture output',
      stderr: '',
    }
    let staged: string | undefined

    vi.mocked(runEmbeddedJsTool).mockImplementation(
      async (tool, _args, options) => {
        if (tool === 'synp') {
          const output = options?.ipc?.['outputPath']
          if (typeof output !== 'string') {
            throw new Error('Missing staged lockfile path')
          }
          await writeFile(output, lock)
          return { code: 0, signal: null, stderr: '', stdout: '' }
        }
        const project = options?.ipc?.['projectPath']
        expect(typeof project).toBe('string')
        if (typeof project !== 'string') {
          throw new Error('Missing temporary project path')
        }
        staged = project
        expect(
          JSON.parse(
            await readFile(path.join(project, 'package.json'), 'utf8'),
          ),
        ).toEqual({
          name: path.basename(root),
          private: true,
        })
        expect(
          await readFile(path.join(project, 'package-lock.json'), 'utf8'),
        ).toBe(lock)
        observed.push('worker')
        return stdout
      },
    )
    beforeExit.mockImplementation(() => {
      observed.push('beforeExit')
    })

    const { spawnPromise } = await runCdxgen(
      root,
      '-',
      {
        convertYarnLock: yarn,
        signal: controller.signal,
        stdio: 'inherit',
      },
      beforeExit,
    )
    spawnPromise.process.on('exit', () => observed.push('exit'))

    await expect(spawnPromise).resolves.toEqual(stdout)
    expect(observed).toEqual(['worker', 'beforeExit', 'exit'])
    expect(runEmbeddedJsTool).toHaveBeenCalledWith(
      'cdxgen',
      [],
      expect.objectContaining({
        inheritEnv: false,
        signal: controller.signal,
        ipc: expect.objectContaining({ sourceRoot: root, outputPath: '-' }),
      }),
    )
    const conversions = vi
      .mocked(runEmbeddedJsTool)
      .mock.calls.filter(({ 0: tool }) => tool === 'synp')
    expect(conversions).toHaveLength(Number(yarn))
    if (yarn) {
      expect(conversions[0]?.[2]).toMatchObject({
        inheritEnv: false,
        signal: controller.signal,
        ipc: { outputPath: expect.any(String), projectPath: root },
      })
    }
    await expect(
      readFile(path.join(staged!, 'package.json'), 'utf8'),
    ).rejects.toHaveProperty('code', 'ENOENT')
    expect(await readFile(path.join(root, 'package.json'), 'utf8')).toBe(
      '{"private":true}',
    )
  },
)

it('does not start the worker when the input cannot be staged', async () => {
  await rm(path.join(root, 'package-lock.json'))
  await expect(runCdxgen(root, '-')).rejects.toHaveProperty('code', 'ENOENT')
  expect(runEmbeddedJsTool).not.toHaveBeenCalled()
})

it('emits a failed exit and runs the callback when the embedded worker rejects', async () => {
  const failure = new Error('worker failed')
  vi.mocked(runEmbeddedJsTool).mockRejectedValue(failure)
  const beforeExit = vi.fn()
  const onExit = vi.fn()

  const { spawnPromise } = await runCdxgen(root, '-', undefined, beforeExit)
  spawnPromise.process.on('exit', onExit)
  await expect(spawnPromise).rejects.toBe(failure)
  expect(beforeExit).toHaveBeenCalledOnce()
  expect(onExit).toHaveBeenCalledExactlyOnceWith(1, null)
})

it.each([
  {
    code: 1,
    signal: null,
    stderr: 'Could not read yarn.lock',
    expected: 'Could not read yarn.lock',
  },
  {
    code: null,
    signal: 'SIGTERM' as const,
    stderr: '',
    expected: 'Embedded Synp failed to convert yarn.lock.',
  },
])(
  'reports a Yarn conversion failure before starting cdxgen (%#)',
  async ({ code, expected, signal, stderr }) => {
    vi.mocked(runEmbeddedJsTool).mockResolvedValueOnce({
      code,
      signal,
      stderr,
      stdout: '',
    })

    await expect(
      runCdxgen(root, '-', { convertYarnLock: true }),
    ).rejects.toMatchObject({
      message: expected,
      code: signal ?? undefined,
    })
    expect(runEmbeddedJsTool).toHaveBeenCalledOnce()
  },
)

it('reports a failed exit if the staged project cannot be removed', async () => {
  const failure = new Error('Could not remove staged project')
  const cleanup = vi.spyOn(fs, 'rm').mockRejectedValueOnce(failure)
  let staged: string | undefined
  vi.mocked(runEmbeddedJsTool).mockImplementationOnce(
    async (_tool, _args, options) => {
      const project = options?.ipc?.['projectPath']
      if (typeof project !== 'string') {
        throw new Error('Missing temporary project path')
      }
      staged = project
      return { code: 0, signal: null, stdout: '', stderr: '' }
    },
  )
  const beforeExit = vi.fn()
  const onExit = vi.fn()
  try {
    const { spawnPromise } = await runCdxgen(root, '-', undefined, beforeExit)
    spawnPromise.process.on('exit', onExit)
    await expect(spawnPromise).rejects.toBe(failure)
    expect(beforeExit).toHaveBeenCalledOnce()
    expect(onExit).toHaveBeenCalledExactlyOnceWith(1, null)
  } finally {
    cleanup.mockRestore()
    if (staged) {
      await rm(staged, { force: true, recursive: true })
    }
  }
})
