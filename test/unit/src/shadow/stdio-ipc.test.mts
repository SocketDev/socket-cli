import { describe, expect, it } from 'vitest'

import { ensureIpcInStdio } from '../../../../src/shadow/stdio-ipc.mts'

describe('ensuring child process IPC stdio', () => {
  it('expands a stdio preset to include an IPC channel', () => {
    expect(ensureIpcInStdio('inherit')).toEqual([
      'inherit',
      'inherit',
      'inherit',
      'ipc',
    ])
  })

  it('adds IPC to arrays that do not already contain it', () => {
    const stdio = ['pipe', 'ignore', 'inherit'] as const
    expect(ensureIpcInStdio(stdio)).toEqual([...stdio, 'ipc'])
  })

  it('preserves arrays with an existing IPC channel and defaults undefined stdio to pipes', () => {
    const stdio = ['pipe', 'pipe', 'pipe', 'ipc'] as const
    expect(ensureIpcInStdio(stdio)).toBe(stdio)
    expect(ensureIpcInStdio(undefined)).toEqual(['pipe', 'pipe', 'pipe', 'ipc'])
  })
})
