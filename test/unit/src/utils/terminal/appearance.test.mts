import { expect, it, vi } from 'vitest'

import {
  createSystemAppearanceReader,
  watchSystemAppearance,
} from '../../../../../src/utils/terminal/appearance.mts'

const { execFile } = vi.hoisted(() => ({
  execFile:
    vi.fn<
      (
        file: string,
        args: string[],
        options: { timeout: number; env: NodeJS.ProcessEnv },
        done: (
          error: { code: string | number } | null,
          stdout: string,
          stderr: string,
        ) => void,
      ) => void
    >(),
}))

vi.mock('node:child_process', () => ({ execFile }))

it.runIf(process.platform === 'darwin')(
  'reads local appearance case-insensitively and keeps failures distinct from light mode',
  async () => {
    const sessionEnv: NodeJS.ProcessEnv = {}
    try {
      const read = createSystemAppearanceReader(sessionEnv)!
      expect(execFile).not.toHaveBeenCalled()
      sessionEnv['SSH_TTY'] = '/dev/pts/1'
      expect(createSystemAppearanceReader(sessionEnv)).toBeUndefined()
      expect(
        createSystemAppearanceReader({ SSH_CONNECTION: 'test' }),
      ).toBeUndefined()
      execFile
        .mockImplementationOnce((_, _args, _options, done) =>
          done(null, ' dArK\n', ''),
        )
        .mockImplementationOnce((_, _args, _options, done) =>
          done(null, 'future-mode\n', ''),
        )
        .mockImplementationOnce((_, _args, _options, done) =>
          done(
            { code: 1 },
            '',
            "Could not find key 'AppleInterfaceStyle' in domain",
          ),
        )
        .mockImplementationOnce((_, _args, _options, done) =>
          done({ code: 1 }, '', 'Read failed'),
        )
      await expect(read()).resolves.toBe('dark')
      await expect(read()).resolves.toBeUndefined()
      await expect(read()).resolves.toBe('light')
      await expect(read()).resolves.toBeUndefined()
      const [file, args, { env, timeout }] = execFile.mock.calls[0]!
      expect(file).toBe('/usr/bin/defaults')
      expect(args).toEqual(['read', '-g', 'AppleInterfaceStyle'])
      expect(timeout).toBe(300)
      expect(env['LC_ALL']).toBe('C')
      expect(env['SSH_TTY']).toBeUndefined()
    } finally {
      execFile.mockReset()
    }
  },
)

it('reports only live theme changes and stops reading after help closes', async () => {
  vi.useFakeTimers()
  try {
    const read = vi
      .fn<() => Promise<'light' | 'dark' | undefined>>()
      .mockResolvedValueOnce('light')
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce('dark')
      .mockResolvedValueOnce('dark')
      .mockResolvedValue('light')
    const change = vi.fn()
    const stop = watchSystemAppearance('light', change, read)
    await vi.advanceTimersByTimeAsync(4000)
    expect(read).toHaveBeenCalledTimes(4)
    expect(change.mock.calls).toEqual([['dark']])
    await vi.advanceTimersByTimeAsync(1000)
    expect(change.mock.calls).toEqual([['dark'], ['light']])
    stop()
    await vi.advanceTimersByTimeAsync(3000)
    expect(read).toHaveBeenCalledTimes(5)
  } finally {
    vi.useRealTimers()
  }
})

it('drops an in-flight appearance result when help closes', async () => {
  vi.useFakeTimers()
  try {
    let finish!: (appearance: 'dark') => void
    const promise = new Promise<'dark'>(resolve => {
      finish = resolve
    })
    const read = vi.fn(() => promise)
    const change = vi.fn()
    const stop = watchSystemAppearance('light', change, read)
    await vi.advanceTimersByTimeAsync(1000)
    expect(read).toHaveBeenCalledOnce()
    stop()
    finish('dark')
    await vi.advanceTimersByTimeAsync(2000)
    expect(change).not.toHaveBeenCalled()
    expect(read).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
  }
})
