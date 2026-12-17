import { describe, expect, it } from 'vitest'

import {
  getDiffScanBlocking,
  getDiffScanVerdict,
} from '../../../../../src/commands/scan/diff-scan-verdict.mts'

import type { DiffScanData } from '../../../../../src/commands/scan/fetch-diff-scan.mts'

const cleanDiff = {
  id: 'diff-id',
  before_full_scan: { id: 'before-id' },
  after_full_scan: { id: 'after-id' },
  artifacts: {
    added: [],
    updated: [],
    removed: [],
    replaced: [],
    unchanged: [],
  },
} as unknown as DiffScanData['diff_scan']

describe('getDiffScanBlocking', () => {
  it('returns false for a clean diff', () => {
    expect(getDiffScanBlocking(cleanDiff)).toBe(false)
  })

  it('returns true for blocking findings independent of CLI exit-code policy', () => {
    const diff = {
      artifacts: {
        ...cleanDiff.artifacts,
        added: [{ alerts: [{ action: 'error' }] }],
      },
    } as unknown as DiffScanData['diff_scan']
    expect(getDiffScanBlocking(diff)).toBe(true)
  })

  it('only blocks on the current side of a package replacement', () => {
    const historicalBlocker = { alerts: [{ action: 'error' }] }
    const diff = {
      ...cleanDiff,
      artifacts: {
        ...cleanDiff.artifacts,
        replaced: [historicalBlocker],
        added: [{ alerts: [] }],
      },
    } as unknown as DiffScanData['diff_scan']
    expect(getDiffScanBlocking(diff)).toBe(false)
    expect(getDiffScanBlocking(diff, true)).toBe(false)

    diff.artifacts.added[0] =
      historicalBlocker as (typeof diff.artifacts.added)[number]
    expect(getDiffScanBlocking(diff)).toBe(true)
    expect(getDiffScanBlocking(diff, true)).toBe(true)
  })

  it('includes unchanged blocking findings only in strict mode', () => {
    const diff = {
      artifacts: {
        ...cleanDiff.artifacts,
        unchanged: [{ alerts: [{ action: 'error' }] }],
      },
    } as unknown as DiffScanData['diff_scan']
    expect(getDiffScanBlocking(diff)).toBe(false)
    expect(getDiffScanBlocking(diff, true)).toBe(true)
  })

  it('preserves incomplete metadata when no alert artifacts are present', () => {
    const diff = {
      id: 'diff-id',
      before_full_scan: { id: 'before-id' },
      after_full_scan: { id: 'after-id' },
      html_url: 'https://dashboard.test/diff/diff-id',
      incomplete: true,
      artifacts: {
        added: [],
        updated: [],
        replaced: [],
        unchanged: [],
      },
    } as unknown as DiffScanData['diff_scan']
    expect(getDiffScanVerdict(diff)).toEqual({
      blocking: false,
      incomplete: true,
      reportUrl: 'https://dashboard.test/diff/diff-id',
    })
  })

  it('includes unchanged blockers in the strict provider verdict', () => {
    const diff = {
      ...cleanDiff,
      artifacts: {
        ...cleanDiff.artifacts,
        unchanged: [{ alerts: [{ action: 'error' }] }],
      },
    } as unknown as DiffScanData['diff_scan']

    expect(getDiffScanVerdict(diff, true)).toMatchObject({ blocking: true })
    expect(getDiffScanVerdict(diff)).toMatchObject({ blocking: false })
  })
})
