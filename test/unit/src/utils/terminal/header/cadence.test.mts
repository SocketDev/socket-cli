import { expect, it, vi } from 'vitest'

import { detectTerminalFps } from '../../../../../../src/utils/terminal/header/cadence.mts'

const { execFile } = vi.hoisted(() => ({ execFile: vi.fn() }))
vi.mock('node:child_process', () => ({ execFile }))
vi.mock(
  import('../../../../../../src/utils/terminal/session.mts'),
  async original => ({ ...(await original()), isMac: true }),
)

it('skips display probes for remote sessions, CI, or disabled motion', async () => {
  const iterm = { TERM_PROGRAM: 'iTerm.app' }
  const cases = [
    { ...iterm, SSH_CONNECTION: 'test' },
    { ...iterm, SSH_TTY: '/dev/pts/1' },
    { ...iterm, CI: '1' },
    { ...iterm, NO_MOTION: '1' },
  ]
  const rates = await Promise.all(
    cases.map(env => detectTerminalFps(true, env)),
  )
  expect(rates).toEqual([60, 60, 60, 60])
  expect(execFile).not.toHaveBeenCalled()
})

it('never signals a display probe that failed to spawn', async () => {
  const kill = vi.fn()
  const callbacks: Array<() => void> = []
  execFile.mockImplementation((_file, _args, _options, callback) => {
    callbacks.push(() => callback(new Error('ENOENT'), ''))
    return { pid: undefined, kill, unref: vi.fn() }
  })
  vi.useFakeTimers()
  try {
    const result = detectTerminalFps(false, { TERM_PROGRAM: 'iTerm.app' })
    expect(callbacks.length).toBeGreaterThan(0)
    vi.advanceTimersByTime(1000)
    for (const callback of callbacks) {
      callback()
    }
    expect(kill).not.toHaveBeenCalled()
    await expect(result).resolves.toBe(60)
  } finally {
    vi.useRealTimers()
    execFile.mockReset()
  }
})

it('falls back when display probes throw or time out', async () => {
  const killed = vi.fn()
  execFile.mockImplementationOnce(() => {
    throw new Error('could not start display probe')
  })
  execFile.mockImplementation((_file, _args, _options, callback) => {
    const kill = () => {
      killed()
      callback(new Error('timed out'), '')
    }
    return { pid: 123, kill, unref: vi.fn() }
  })
  vi.useFakeTimers()
  try {
    const result = detectTerminalFps(false, { TERM_PROGRAM: 'iTerm.app' })
    await vi.advanceTimersByTimeAsync(700)
    await expect(result).resolves.toBe(60)
    expect(killed).toHaveBeenCalledTimes(6)
  } finally {
    vi.useRealTimers()
    execFile.mockReset()
  }
})
