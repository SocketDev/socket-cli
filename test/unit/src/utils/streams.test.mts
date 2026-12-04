import { Readable } from 'node:stream'

import { describe, expect, it } from 'vitest'

import { transform } from '../../../../src/utils/streams.mts'

describe('async stream transformation', () => {
  it('maps full and partial batches in input order with bounded concurrency', async () => {
    const active: number[] = []
    const result = await Array.fromAsync(
      transform(
        Readable.from([1, 2, 3, 4, 5]),
        async value => {
          active.push(value)
          await Promise.resolve()
          return value * 2
        },
        { concurrency: 2 },
      ),
    )

    expect(result).toEqual([2, 4, 6, 8, 10])
    expect(active).toEqual([1, 2, 3, 4, 5])
  })

  it('uses a single-item batch when the requested concurrency is invalid', async () => {
    const result = await Array.fromAsync(
      transform(
        (async function* () {
          yield 'a'
          yield 'b'
        })(),
        value => value.toUpperCase(),
        { concurrency: 0 },
      ),
    )

    expect(result).toEqual(['A', 'B'])
  })
})
