import { expect, it, vi } from 'vitest'

import { updateLockfile } from '../../../../../src/commands/optimize/update-lockfile.mts'
import { runAgentInstall } from '../../../../../src/utils/agent.mts'

vi.mock('../../../../../src/utils/agent.mts', () => ({
  runAgentInstall: vi.fn(),
}))

it.each([
  ['registry timeout', 'resolving dependencies', 'registry timeout'],
  ['', 'ERR_PNPM_OFFLINE', 'ERR_PNPM_OFFLINE'],
])(
  'includes the install diagnostic in a JSON failure',
  async (stderr, stdout, diagnostic) => {
    vi.mocked(runAgentInstall).mockRejectedValueOnce(
      Object.assign(new Error('command failed'), {
        cmd: 'pnpm',
        args: ['install'],
        code: 1,
        stderr,
        stdout,
      }),
    )
    const result = await updateLockfile(
      { agent: 'pnpm', lockName: 'pnpm-lock.yaml' } as never,
      { quiet: true },
    )
    expect(result).toMatchObject({
      ok: false,
      cause: expect.stringContaining(diagnostic),
    })
  },
)

it('reminds affected npm users to rerun optimize when the lockfile changes', async () => {
  const log = vi.fn()
  const spinner = { start: vi.fn(), stop: vi.fn(), isSpinning: true }
  const result = await updateLockfile(
    {
      agent: 'npm',
      lockName: 'package-lock.json',
      features: { npmBuggyOverrides: true },
    } as never,
    {
      cmdName: 'socket optimize',
      logger: { log } as never,
      spinner: spinner as never,
    },
  )
  expect(result.ok).toBe(true)
  expect(log).toHaveBeenCalledWith(
    expect.stringContaining(
      'Re-run socket optimize whenever package-lock.json changes',
    ),
  )
  expect(spinner.start).toHaveBeenLastCalledWith()
})

it.each([false, true])(
  'explains how to install missing sfw (quiet=%s)',
  async quiet => {
    vi.mocked(runAgentInstall).mockRejectedValueOnce(
      Object.assign(new Error('spawn sfw ENOENT'), {
        code: 'ENOENT',
        cmd: 'sfw',
      }),
    )
    const result = await updateLockfile(
      { agent: 'npm', lockName: 'package-lock.json' } as never,
      { quiet },
    )
    expect(result).toMatchObject({
      ok: false,
      cause: expect.stringContaining(
        'Install Socket Firewall (sfw) and put it on PATH.',
      ),
    })
  },
)
