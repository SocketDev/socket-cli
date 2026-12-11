import { describe, expect, it, vi } from 'vitest'

import { resolveBlessedTerm } from '../../src/constants.mts'

describe('Blessed terminal selection', () => {
  it('honors an explicitly configured TERM on every platform', () => {
    expect(resolveBlessedTerm('xterm-256color', true)).toBe('xterm-256color')
    expect(resolveBlessedTerm('xterm', false)).toBe('xterm')
  })

  it('uses platform fallbacks when TERM is not set', () => {
    expect(resolveBlessedTerm(undefined, true)).toBe('windows-ansi')
    expect(resolveBlessedTerm(undefined, false)).toBe('xterm')
  })
})

describe('Sentry initialization', () => {
  it('keeps the first registered client', async ({ onTestFinished }) => {
    // Registration lasts for the lifetime of the constants module.
    vi.resetModules()
    onTestFinished(() => {
      vi.resetModules()
    })
    const { default: constants } = await import('../../src/constants.mts')
    const internals = constants[constants.kInternalsSymbol]
    const client = { captureException: vi.fn() }
    expect(internals.getSentry()).toBeUndefined()
    expect(internals.setSentry(client)).toBe(true)
    expect(internals.setSentry({ ...client })).toBe(false)
    expect(internals.getSentry()).toBe(client)
  })
})
