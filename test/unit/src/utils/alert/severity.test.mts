import { describe, expect, it } from 'vitest'

import {
  ALERT_SEVERITIES_SORTED,
  formatSeverityCount,
  getSeverityCount,
} from '../../../../../src/utils/alert/severity.mts'

import type { SocketSdkAlertList } from '../../../../../src/utils/alert/severity.mts'

describe('alert severity summaries', () => {
  it('counts only severities through the requested threshold and skips missing values', () => {
    const issues = [
      { value: { severity: 'critical' } },
      { value: { severity: 'high' } },
      { value: { severity: 'middle' } },
      { value: { severity: 'low' } },
      { value: undefined },
    ] as SocketSdkAlertList

    expect(getSeverityCount(issues, 'high')).toEqual({
      critical: 1,
      high: 1,
    })
    expect(getSeverityCount(issues, undefined)).toEqual({
      critical: 1,
      high: 1,
      middle: 1,
      low: 1,
    })
    expect(ALERT_SEVERITIES_SORTED).toEqual([
      'critical',
      'high',
      'middle',
      'low',
    ])
  })

  it('formats nonzero severities in descending severity order', () => {
    expect(
      formatSeverityCount({ critical: 1, high: 2, middle: 0, low: 3 }),
    ).toBe('1 critical, 2 high, and 3 low')
    expect(
      formatSeverityCount({ critical: 0, high: 0, middle: 0, low: 0 }),
    ).toBe('')
  })
})
