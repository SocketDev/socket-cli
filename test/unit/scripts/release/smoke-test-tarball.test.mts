import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }))
vi.mock('node:fs', () => ({
  mkdtempSync: vi.fn(),
  readFileSync: vi.fn(),
  rmSync: vi.fn(),
  writeFileSync: vi.fn(),
}))

const smokeTest = () =>
  import('../../../../.github/scripts/smoke-test-tarball.mts')

describe('installed native package smoke test cleanup', () => {
  const runnerTemp = path.resolve('release-runner-temp')
  const consumer = path.join(runnerTemp, 'socket-consumer-fixture')
  const version = '2.1.0-rc.0'

  beforeEach(() => {
    vi.resetModules()
    vi.resetAllMocks()
    vi.stubEnv('RUNNER_TEMP', runnerTemp)
    vi.stubEnv('PKG', 'socket')
    vi.stubEnv('VERSION', version)
    vi.stubEnv('TARGET', 'win32-arm64')
    vi.mocked(mkdtempSync).mockReturnValue(consumer)
    vi.mocked(readFileSync).mockReturnValue(
      JSON.stringify({
        name: 'socket',
        version,
        bin: { socket: 'socket.cjs' },
      }),
    )
    vi.mocked(execFileSync).mockReturnValue(version + '\n')
  })

  afterEach(() => vi.unstubAllEnvs())

  it('asks Node to retry transient permission errors when removing the consumer', async () => {
    await smokeTest()

    expect(execFileSync).toHaveBeenCalledTimes(3)
    expect(rmSync).toHaveBeenCalledExactlyOnceWith(
      consumer,
      expect.objectContaining({
        recursive: true,
        force: true,
        maxRetries: expect.any(Number),
      }),
    )
    const retries = vi.mocked(rmSync).mock.calls[0]![1]?.maxRetries
    expect(retries).toBeGreaterThan(0)
    expect(retries).toBeLessThanOrEqual(10)
  })

  it('cleans up even when the installed CLI fails and preserves the original failure', async () => {
    const failure = new Error('installed CLI failed to start')
    vi.mocked(execFileSync)
      .mockReturnValueOnce('')
      .mockImplementationOnce(() => {
        throw failure
      })

    await expect(smokeTest()).rejects.toBe(failure)
    expect(rmSync).toHaveBeenCalledExactlyOnceWith(
      consumer,
      expect.objectContaining({ recursive: true, force: true }),
    )
  })
})
