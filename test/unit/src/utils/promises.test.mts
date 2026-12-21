import { setTimeout as delay } from 'node:timers/promises'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { pEach, pRetry } from '../../../../src/utils/promises.mts'

vi.mock('node:timers/promises', () => ({
  setTimeout: vi.fn(async () => undefined),
}))

afterEach(() => {
  vi.clearAllMocks()
})

describe('pEach', () => {
  it('runs callbacks in sequential chunks no larger than the requested concurrency', async () => {
    const activePerChunk: number[] = []
    let active = 0
    await pEach(
      [1, 2, 3, 4, 5],
      async () => {
        active += 1
        activePerChunk.push(active)
        await Promise.resolve()
        active -= 1
      },
      { concurrency: 2 },
    )

    expect(activePerChunk).toEqual([1, 2, 1, 2, 1])
    await expect(pEach([], vi.fn(), { concurrency: 0 })).rejects.toThrow(
      RangeError,
    )
  })
})

describe('pRetry', () => {
  it('does not call the operation when no attempts are allowed', async () => {
    const callback = vi.fn()
    await expect(pRetry(callback, { retries: -1 })).resolves.toBeUndefined()
    expect(callback).not.toHaveBeenCalled()
  })

  it('forwards args and signal and retries with capped exponential backoff', async () => {
    const callback = vi
      .fn<(...args: any[]) => Promise<string>>()
      .mockRejectedValueOnce(new Error('first'))
      .mockRejectedValueOnce(new Error('second'))
      .mockResolvedValue('done')
    const onRetry = vi.fn()
    const controller = new AbortController()

    await expect(
      pRetry(callback, {
        args: ['scan-id'],
        backoffFactor: 3,
        baseDelayMs: 10,
        jitter: false,
        maxDelayMs: 20,
        onRetry,
        retries: 2,
        signal: controller.signal,
      }),
    ).resolves.toBe('done')

    expect(callback).toHaveBeenNthCalledWith(1, 'scan-id', {
      signal: controller.signal,
    })
    expect(onRetry).toHaveBeenNthCalledWith(1, 1, expect.any(Error), 10)
    expect(onRetry).toHaveBeenNthCalledWith(2, 2, expect.any(Error), 20)
    expect(delay).toHaveBeenNthCalledWith(1, 10, undefined, {
      signal: controller.signal,
    })
    expect(delay).toHaveBeenNthCalledWith(2, 20, undefined, {
      signal: controller.signal,
    })
  })

  it('returns immediately for an aborted signal', async () => {
    const controller = new AbortController()
    controller.abort()
    const callback = vi.fn()

    await expect(
      pRetry(callback, { retries: 2, signal: controller.signal }),
    ).resolves.toBeUndefined()
    expect(callback).not.toHaveBeenCalled()
  })

  it('rethrows the first failure after exhausting retries', async () => {
    const firstError = new Error('first attempt')
    const callback = vi
      .fn()
      .mockRejectedValueOnce(firstError)
      .mockRejectedValueOnce(new Error('later attempt'))

    await expect(
      pRetry(callback, { retries: 1, jitter: false, baseDelayMs: 0 }),
    ).rejects.toBe(firstError)
  })

  it('cancels when the retry hook returns false and honors hook errors when configured', async () => {
    const callback = vi.fn().mockRejectedValue(new Error('attempt'))
    await expect(
      pRetry(callback, {
        retries: 3,
        onRetry: () => false,
        onRetryCancelOnFalse: true,
        jitter: false,
        baseDelayMs: 0,
      }),
    ).rejects.toThrow('attempt')
    expect(callback).toHaveBeenCalledOnce()

    const hookError = new Error('retry hook')
    await expect(
      pRetry(callback, {
        retries: 2,
        onRetry: () => {
          throw hookError
        },
        onRetryRethrow: true,
      }),
    ).rejects.toBe(hookError)
  })

  it('propagates a delay failure when the operation was not cancelled', async () => {
    const error = new Error('retry timer unavailable')
    vi.mocked(delay).mockRejectedValueOnce(error)
    const callback = vi.fn().mockRejectedValueOnce(new Error('first attempt'))
    const controller = new AbortController()

    await expect(
      pRetry(callback, { retries: 2, signal: controller.signal }),
    ).rejects.toBe(error)
    expect(callback).toHaveBeenCalledOnce()
  })

  it('returns undefined when waiting is aborted after a failed attempt', async () => {
    const controller = new AbortController()
    vi.mocked(delay).mockImplementationOnce(async () => {
      controller.abort()
      throw new Error('aborted wait')
    })
    const callback = vi.fn().mockRejectedValue(new Error('request failed'))

    await expect(
      pRetry(callback, { retries: 2, signal: controller.signal }),
    ).resolves.toBeUndefined()
  })
})
