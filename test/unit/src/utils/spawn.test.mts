import { describe, expect, it, vi } from 'vitest'

import { spawn } from '../../../../src/utils/spawn.mts'
import { Spinner } from '../../../../src/utils/spinner.mts'

describe('spawn', () => {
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
        import { spawn } from ${JSON.stringify(entry.href)};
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

it('unregisters its signal handler before forwarding the signal to itself', async ({
  onTestFinished,
}) => {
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
