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
