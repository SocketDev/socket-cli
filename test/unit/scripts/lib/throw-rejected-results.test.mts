/**
 * @file Tests rejection reporting for parallel script operations.
 */

import { describe, expect, it } from 'vitest'

import { throwRejectedResults } from '../../../../scripts/lib/throw-rejected-results.mts'

const context = 'Could not write files.'

describe('throwRejectedResults', () => {
  it('reports distinct diagnostics in rejection order', async () => {
    const diskError = new Error('Disk is full')
    const results = await Promise.allSettled([
      Promise.reject(undefined),
      Promise.resolve('written'),
      Promise.reject(diskError),
      Promise.reject('  '),
      Promise.reject(new Error('Disk is full')),
      Promise.reject(false),
      Promise.reject(0),
      Promise.reject(null),
    ])

    expect(() => throwRejectedResults(results, context)).toThrow(
      expect.objectContaining({
        errors: [diskError, false, 0],
        message: `${context} Error: Disk is full; false; 0`,
      }),
    )
  })

  it('rethrows the first original reason when one diagnostic remains', async () => {
    const error = new Error('Access denied')
    const results = await Promise.allSettled([
      Promise.reject(''),
      Promise.reject(error),
      Promise.reject(new Error('Access denied')),
    ])

    await expect(
      Promise.resolve().then(() => throwRejectedResults(results, context)),
    ).rejects.toBe(error)
  })

  it('reports context when rejected operations have no diagnostic', async () => {
    const results = await Promise.allSettled([
      Promise.reject(null),
      Promise.reject(undefined),
      Promise.reject(' '),
    ])

    expect(() => throwRejectedResults(results, context)).toThrow(context)
    expect(() => throwRejectedResults([], context)).not.toThrow()
  })
})
