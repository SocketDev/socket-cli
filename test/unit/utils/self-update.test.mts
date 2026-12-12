import updateNotifier from 'tiny-updater'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { nativeUpdateNotice } from '../../../src/sea/update-notice.mts'
import { runSelfUpdateCheck } from '../../../src/utils/self-update.mts'

const { loggerLog } = vi.hoisted(() => ({ loggerLog: vi.fn() }))

vi.mock('tiny-updater', () => ({
  default: vi.fn(async () => false),
}))

vi.mock('../../../src/utils/logger.mts', () => ({
  logger: { log: loggerLog, error: loggerLog },
}))

vi.mock('../../../src/sea/update-notice.mts', () => ({
  nativeUpdateNotice: vi.fn(),
}))

describe('runSelfUpdateCheck', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('checks the public npm registry', async () => {
    vi.stubEnv('NO_UPDATE_NOTIFIER', '')
    vi.stubEnv('SOCKET_CLI_FORCE_UPDATE_NOTIFIER', '')
    vi.stubEnv('SOCKET_SEA_BUILD', undefined)
    await runSelfUpdateCheck()

    expect(updateNotifier).toHaveBeenCalledTimes(1)
    const options = vi.mocked(updateNotifier).mock.calls[0]![0]
    expect(options.registryUrl).toBe('https://registry.npmjs.org/')
    expect(options.ttl).toBe(86_400_000)
    expect('authInfo' in options).toBe(false)
    options.logCallback?.('socket', '1.0.0', '1.1.0')
    expect(loggerLog).toHaveBeenCalledExactlyOnceWith(
      'Socket 1.0.0 → 1.1.0. Update with your favorite package manager.',
    )
  })

  it('reports a native binary update without checking npm', async () => {
    for (const stream of ['stdout', 'stderr'] as const) {
      vi.spyOn(process, stream, 'get').mockReturnValue(
        Object.create(process[stream], { isTTY: { value: true } }),
      )
    }
    vi.stubEnv('CI', undefined)
    vi.mocked(nativeUpdateNotice).mockResolvedValueOnce('New native binary')

    vi.stubEnv('NO_UPDATE_NOTIFIER', '')
    vi.stubEnv('SOCKET_CLI_FORCE_UPDATE_NOTIFIER', '1')
    vi.mocked(updateNotifier).mockClear()
    vi.stubEnv('SOCKET_SEA_BUILD', 'true')
    await runSelfUpdateCheck()
    expect(updateNotifier).not.toHaveBeenCalled()
    expect(loggerLog).toHaveBeenCalledWith('New native binary')
  })

  it('bypasses the notifier cache when forced', async () => {
    vi.stubEnv('NO_UPDATE_NOTIFIER', '')
    vi.stubEnv('SOCKET_CLI_FORCE_UPDATE_NOTIFIER', '1')
    vi.stubEnv('SOCKET_SEA_BUILD', undefined)
    vi.mocked(updateNotifier).mockClear()

    await runSelfUpdateCheck()

    expect(updateNotifier).toHaveBeenCalledOnce()
    expect(vi.mocked(updateNotifier).mock.calls[0]![0].ttl).toBe(0)
  })

  it('suppresses the update check when NO_UPDATE_NOTIFIER is set', async () => {
    vi.stubEnv('NO_UPDATE_NOTIFIER', '1')
    vi.stubEnv('SOCKET_CLI_FORCE_UPDATE_NOTIFIER', '1')
    vi.stubEnv('SOCKET_SEA_BUILD', undefined)
    vi.mocked(updateNotifier).mockClear()
    vi.mocked(loggerLog).mockClear()

    await runSelfUpdateCheck()

    expect(updateNotifier).not.toHaveBeenCalled()
    expect(loggerLog).not.toHaveBeenCalled()
  })
})
