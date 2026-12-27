import { expect, it, vi } from 'vitest'

import { spawnSync as launch } from '../../../../src/utils/spawn-platform.mts'
import { spawnSync } from '../../../../src/utils/spawn-sync.mts'

vi.mock('../../../../src/utils/spawn-platform.mts', () => ({
  spawnSync: vi.fn(),
}))

it('keeps the full shim path and passes each argument separately', () => {
  vi.mocked(launch).mockReturnValue({
    pid: 1,
    output: [],
    status: 0,
    signal: null,
    stdout: 'complete\n',
    stderr: '',
  })
  const shim = 'C:\\My Tools\\tool.cmd'
  const args = ['a b', 'one & two']
  expect(spawnSync(shim, args).stdout).toBe('complete')
  expect(launch).toHaveBeenCalledWith(
    shim,
    args,
    expect.objectContaining({ shell: false }),
  )
})
