import { afterEach, describe, expect, it, vi } from 'vitest'

import { msAtHome } from '../../../src/utils/ms-at-home.mts'

afterEach(() => {
  vi.useRealTimers()
})

describe('relative activity time display', () => {
  it('rounds recent activity to the nearest minute', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T12:00:00.000Z'))

    expect(msAtHome('2026-01-01T11:58:30.000Z')).toBe('2 min. ago')
  })

  it('uses a dated display after activity is at least one week old', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-10T12:00:00.000Z'))

    expect(msAtHome('2026-01-01T11:00:00.000Z')).toBe('2026-01-01')
  })
})
