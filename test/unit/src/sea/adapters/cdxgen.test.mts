import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runCdxgen } from '../../../../../src/sea/adapters/cdxgen.mts'
import { convertYarnClassicToNpmLock } from '../../../../../src/sea/adapters/synp.mts'
import { runEmbeddedJsTool } from '../../../../../src/sea/runtime.mts'

vi.mock(import('../../../../../src/sea/runtime.mts'), async original => ({
  ...(await original()),
  runEmbeddedJsTool: vi.fn(),
}))
vi.mock('../../../../../src/sea/adapters/synp.mts', () => ({
  convertYarnClassicToNpmLock: vi.fn(),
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

    vi.mocked(convertYarnClassicToNpmLock).mockImplementation(
      async (_source, output) => {
        await writeFile(output, lock)
      },
    )
    vi.mocked(runEmbeddedJsTool).mockImplementation(
      async (_tool, _args, options) => {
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
    expect(convertYarnClassicToNpmLock).toHaveBeenCalledTimes(Number(yarn))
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
