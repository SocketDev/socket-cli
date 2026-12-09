import { execFileSync } from 'node:child_process'
import path from 'node:path'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ensureJavaOnPath } from '../../../../../../src/commands/manifest/bazel/java-shim.mts'

vi.mock('node:child_process', async importOriginal => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFileSync: vi.fn(),
}))

const probe = vi.mocked(execFileSync)
const cwd = path.resolve('bazel project')
const executable = process.platform === 'win32' ? 'java.exe' : 'java'

describe('ensureJavaOnPath', () => {
  beforeEach(() => {
    probe.mockReset()
  })

  it('runs java from the supplied PATH when JAVA_HOME is unset', () => {
    const env = { PATH: path.join(cwd, 'tools') }
    ensureJavaOnPath(env, cwd)
    expect(probe).toHaveBeenCalledWith(
      executable,
      ['-version'],
      expect.objectContaining({ cwd, env }),
    )
  })

  it('uses the JDK under JAVA_HOME before searching PATH', () => {
    const env = { JAVA_HOME: 'local jdk', PATH: path.join(cwd, 'other jdk') }
    ensureJavaOnPath(env, cwd)
    expect(probe).toHaveBeenCalledWith(
      path.join(cwd, 'local jdk', 'bin', executable),
      ['-version'],
      expect.objectContaining({ cwd, env }),
    )
  })

  it('reports a failed probe even after another environment succeeded', () => {
    ensureJavaOnPath({ JAVA_HOME: 'working jdk' }, cwd)
    probe.mockImplementationOnce(() => {
      throw new Error('java unavailable')
    })
    expect(() => ensureJavaOnPath({ PATH: '' }, cwd)).toThrow(
      /Java is required/,
    )
  })
})
