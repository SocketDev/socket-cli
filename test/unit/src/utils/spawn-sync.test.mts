import childProcess from 'node:child_process'

import { expect, it, vi } from 'vitest'

import { spawnSync } from '../../../../src/utils/spawn-sync.mts'

it('runs a Windows shell script by its command name without the extension', ({
  onTestFinished,
}) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
  const spawn = vi.spyOn(childProcess, 'spawnSync').mockReturnValue({
    pid: 1,
    output: [],
    status: 0,
    signal: null,
    stdout: 'complete',
    stderr: '',
  })
  onTestFinished(() => {
    Object.defineProperty(process, 'platform', platform)
    spawn.mockRestore()
  })
  expect(spawnSync('tool.cmd', ['--version'], { shell: true }).stdout).toBe(
    'complete',
  )
  expect(spawn).toHaveBeenCalledWith(
    'tool',
    ['--version'],
    expect.objectContaining({ shell: true }),
  )
})
