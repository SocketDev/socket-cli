import { expect, it, vi } from 'vitest'

import { detectTerminalFps } from '../../../../../../src/utils/terminal/header/cadence.mts'

const { execFile } = vi.hoisted(() => ({ execFile: vi.fn() }))
vi.mock('node:child_process', () => ({ execFile }))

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
