import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it, onTestFinished, vi } from 'vitest'

import { spawnEnv } from '../../../../src/utils/spawn-env.mts'
import { spawn, spawnSync } from '../../../../src/utils/spawn.mts'
import { Spinner } from '../../../../src/utils/spinner.mts'

const literalArgs = ['a b', 'one & two', 'a|b', '"quoted"', '%PATH%', '']

describe('spawn', () => {
  it('keeps the spinner running if the command is invalid', () => {
    const spinner = new Spinner()
    vi.spyOn(spinner, 'isSpinning', 'get').mockReturnValue(true)
    const stop = vi.spyOn(spinner, 'stop').mockReturnValue(spinner)
    expect(() =>
      spawn('invalid\0command', [], { spinner, stdio: 'inherit' }),
    ).toThrow()
    expect(stop).not.toHaveBeenCalled()
  })

  it('keeps shell characters literal in both launch modes', async () => {
    const args = [
      '-e',
      'console.log(JSON.stringify(process.argv.slice(1)))',
      ...literalArgs,
    ]
    const expected = { stdout: JSON.stringify(literalArgs) }
    await expect(spawn(process.execPath, args)).resolves.toMatchObject(expected)
    expect(spawnSync(process.execPath, args)).toMatchObject(expected)
  })

  it('uses the same inherited environment and removals in both launch modes', async () => {
    vi.stubEnv('SOCKET_TEST_INHERITED', 'parent')
    vi.stubEnv('SOCKET_TEST_REMOVED', 'remove me')
    onTestFinished(() => vi.unstubAllEnvs())
    const args = [
      '-e',
      'console.log(process.env.SOCKET_TEST_INHERITED, process.env.SOCKET_TEST_REMOVED)',
    ]
    const options = { env: { SOCKET_TEST_REMOVED: undefined } }
    const expected = { stdout: 'parent undefined' }
    await expect(spawn(process.execPath, args, options)).resolves.toMatchObject(
      expected,
    )
    expect(spawnSync(process.execPath, args, options)).toMatchObject(expected)
  })

  it('uses a single Windows PATH key with the caller override', () => {
    expect(spawnEnv({ Path: 'child' }, 'win32', { PATH: 'parent' })).toEqual({
      Path: 'child',
    })
  })

  it('keeps the first sorted Windows env key like Node, even for a removal', () => {
    expect(
      spawnEnv(
        { Path: 'mixed', PATH: 'upper', REMOVE: undefined, Remove: 'mixed' },
        'win32',
        { Temp: 'mixed', TEMP: 'upper' },
      ),
    ).toStrictEqual({
      __proto__: null,
      PATH: 'upper',
      REMOVE: undefined,
      TEMP: 'upper',
    })
  })

  it('preserves Windows env spelling for npm and removes keys without regard to case', () => {
    const registryKey = 'npm_config_//registry.npmjs.org/:_authToken'
    expect(
      spawnEnv({ npm_lifecycle_event: 'install', REMovE: undefined }, 'win32', {
        [registryKey]: 'test-value',
        NPM_LIFECYCLE_EVENT: 'exec',
        Remove: 'old',
      }),
    ).toStrictEqual({
      __proto__: null,
      [registryKey]: 'test-value',
      npm_lifecycle_event: 'install',
      REMovE: undefined,
    })
  })

  it('keeps raw bytes and strips colors only from text by default', async () => {
    const colored = '\x1b[31m雪\x1b[0m'
    const args = ['-e', 'process.stdout.write(process.argv[1])', colored]
    const child = spawn(process.execPath, args)
    expect(child.stdin).toBe(child.process.stdin)
    await expect(child).resolves.toMatchObject({ stdout: '雪', stderr: '' })
    expect(spawnSync(process.execPath, args).stdout).toBe('雪')
    const raw = { stripAnsi: false }
    await expect(spawn(process.execPath, args, raw)).resolves.toMatchObject({
      stdout: colored,
    })
    expect(spawnSync(process.execPath, args, raw).stdout).toBe(colored)
    const binary = { stdioString: false } as const
    const bytes = Buffer.from(colored)
    await expect(spawn(process.execPath, args, binary)).resolves.toMatchObject({
      stdout: bytes,
    })
    expect(spawnSync(process.execPath, args, binary).stdout).toEqual(bytes)
  })

  it('captures overlapped pipes and returns null for ignored streams', async () => {
    const args = ['-e', 'console.log("out"); console.error("err")']
    await expect(
      spawn(process.execPath, args, { stdio: 'overlapped' }),
    ).resolves.toMatchObject({ stdout: 'out', stderr: 'err' })
    await expect(
      spawn(process.execPath, args, {
        stdio: ['ignore', 'ignore', 'overlapped'],
        stdioString: false,
      }),
    ).resolves.toMatchObject({ stdout: null, stderr: Buffer.from('err\n') })
  })

  it('strips colors from the output of a failed command', async () => {
    await expect(
      spawn(process.execPath, [
        '-e',
        'console.error(process.argv[1]); process.exitCode = 7',
        '\x1b[31mfailed\x1b[0m',
      ]),
    ).rejects.toMatchObject({ code: 7, stderr: 'failed' })
  })

  it.runIf(process.platform === 'win32').each(['cmd', 'bat'])(
    'runs a .%s shim outside PATH with the same arguments in both launch modes',
    async ext => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'socket shim '))
      onTestFinished(() => rm(dir, { recursive: true, force: true }))
      const shim = path.join(dir, 'test.' + ext)
      const script = path.join(dir, 'report.cjs')
      await writeFile(
        script,
        'console.log(JSON.stringify(process.argv.slice(2)))',
      )
      await writeFile(
        shim,
        `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`,
      )
      const expected = { stdout: JSON.stringify(literalArgs) }
      await expect(spawn(shim, literalArgs)).resolves.toMatchObject({
        ...expected,
        code: 0,
      })
      expect(spawnSync(shim, literalArgs)).toMatchObject({
        ...expected,
        status: 0,
      })
    },
  )

  it.each([0, 1])(
    'restores an active spinner when an interactive child exits with code %i',
    async code => {
      const spinner = new Spinner()
      vi.spyOn(spinner, 'isSpinning', 'get').mockReturnValue(true)
      const stop = vi.spyOn(spinner, 'stop').mockReturnValue(spinner)
      const start = vi.spyOn(spinner, 'start').mockReturnValue(spinner)
      const result = spawn(process.execPath, ['-e', `process.exit(${code})`], {
        spinner,
        stdio: 'inherit',
      })
      expect(stop).toHaveBeenCalledOnce()
      expect(start).not.toHaveBeenCalled()
      if (code) {
        await expect(result).rejects.toMatchObject({ code })
      } else {
        await expect(result).resolves.toMatchObject({ code })
      }
      expect(start).toHaveBeenCalledOnce()
    },
  )

  it.skipIf(process.platform === 'win32')(
    'forwards a termination signal after aborting a child it owns',
    async () => {
      const entry = new URL('../../../../src/utils/spawn.mts', import.meta.url)
      const script = `
        import { spawn, spawnSync } from ${JSON.stringify(entry.href)};
        import { writeSync } from 'node:fs';
        const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
        child.catch(() => {});
        child.process.once('error', error => {
          if (error.name === 'AbortError') writeSync(1, 'aborted child');
        });
        process.kill(process.pid, 'SIGTERM');
      `
      const child = spawn(process.execPath, [
        '--experimental-strip-types',
        '--input-type=module',
        '--eval',
        script,
      ])

      await expect(child).rejects.toMatchObject({
        signal: 'SIGTERM',
        stdout: 'aborted child',
      })
    },
  )
})

it('unregisters its signal handler before forwarding the signal to itself', async () => {
  vi.resetModules()
  const once = vi.spyOn(process, 'once').mockReturnValue(process)
  const remove = vi.spyOn(process, 'removeListener').mockReturnValue(process)
  const kill = vi.spyOn(process, 'kill').mockReturnValue(true)
  onTestFinished(() => {
    kill.mockRestore()
    remove.mockRestore()
    once.mockRestore()
  })
  await import('../../../../src/utils/spawn.mts')
  const callback = once.mock.calls.findLast(
    ([event]) => event === 'SIGTERM',
  )?.[1]
  expect(callback).toBeDefined()
  callback?.()
  expect(remove).toHaveBeenCalledWith('SIGTERM', callback)
  expect(kill).toHaveBeenCalledExactlyOnceWith(process.pid, 'SIGTERM')
})
