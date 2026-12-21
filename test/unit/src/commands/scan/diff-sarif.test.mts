import AjvCtor from 'ajv'
import addFormats from 'ajv-formats'
import { describe, expect, it } from 'vitest'

import { createDiffScanSarif } from '../../../../../src/commands/scan/diff-sarif.mts'
import sarifSchema from '../../../../../test/fixtures/schemas/sarif/sarif-schema-2.1.0.json' with {
  type: 'json',
}

import type { DiffScanData } from '../../../../../src/commands/scan/fetch-diff-scan.mts'

const artifact = (key: string, name: string) => ({
  type: 'npm',
  name,
  version: '1.2.3',
  head: [
    {
      direct: true,
      manifestFiles: [
        { file: 'package.json', start: 3, end: 3 },
        { file: 'package.json', start: 3, end: 3 },
        { file: String.raw`C:\repo dir\a#b?.lock` },
        { file: 'vendor dir\\package-lock.json', start: 7, end: 8 },
      ],
    },
  ],
  alerts: [
    {
      action: 'error',
      key,
      type: 'criticalCVE',
      severity: 'high',
      file: 'package.json',
      start: 4,
      end: 4,
      url: 'https://socket.dev/npm/package/widget/alerts/1.2.3',
      props: { cveId: `CVE-${key}` },
    },
  ],
})

function makeDiff(): DiffScanData['diff_scan'] {
  return {
    id: 'diff-id',
    before_full_scan: { id: 'before' },
    after_full_scan: { id: 'after' },
    artifacts: {
      added: [artifact('new-finding', 'widget')],
      updated: [],
      replaced: [artifact('historical-finding', 'widget')],
      removed: [],
      unchanged: [artifact('unchanged-finding', 'widget-other')],
    },
  } as unknown as DiffScanData['diff_scan']
}

describe('createDiffScanSarif', () => {
  it('links to the package when the API omits the alert URL', () => {
    const diff = makeDiff()
    Reflect.deleteProperty(diff.artifacts.added[0]!.alerts![0]!, 'url')
    const report = createDiffScanSarif(diff, false)
    expect(report.runs[0]!.results[0]?.properties?.socketUrl).toBe(
      'https://socket.dev/npm/package/widget/overview/1.2.3',
    )
  })

  it('includes every advisory ID in the rule identity', () => {
    const diff = makeDiff()
    const alert = diff.artifacts.added[0]!.alerts![0]!
    Object.assign(alert, {
      props: { cveId: ['CVE-2030-0001', 'CVE-2030-0002'] },
    })

    const { results } = createDiffScanSarif(diff, false).runs[0]!
    expect(results[0]?.ruleId).toContain('CVE-2030-0001:CVE-2030-0002')
  })

  it('includes changed alerts and adds unchanged blocking alerts only in strict mode', () => {
    const ordinary = createDiffScanSarif(makeDiff(), false)
    const strict = createDiffScanSarif(makeDiff(), true)
    const results = ordinary.runs[0]!.results
    expect(results).toHaveLength(3)
    expect(results[0]?.properties).toMatchObject({
      purl: 'pkg:npm/widget@1.2.3',
    })
    expect(ordinary.runs[0]!.tool.driver.rules).toHaveLength(1)
    expect(
      results.every(
        row =>
          row.properties?.alertKey === 'new-finding' &&
          row.locations?.length === 1,
      ),
    ).toBe(true)
    expect(results.flatMap(row => row.locations ?? [])).toMatchObject([
      {
        physicalLocation: {
          artifactLocation: { uri: 'package.json' },
          region: { startLine: 3, endLine: 3 },
        },
      },
      {
        physicalLocation: {
          artifactLocation: { uri: 'file:///C:/repo%20dir/a%23b%3F.lock' },
        },
      },
      {
        physicalLocation: {
          artifactLocation: { uri: 'vendor%20dir/package-lock.json' },
          region: { startLine: 7, endLine: 8 },
        },
      },
    ])
    expect(ordinary.runs[0]!.results[0]?.properties?.socketUrl).toBe(
      'https://socket.dev/npm/package/widget/alerts/1.2.3',
    )
    expect(
      new Set(strict.runs[0]!.results.map(row => row.properties?.alertKey)),
    ).toEqual(new Set(['new-finding', 'unchanged-finding']))
    const ajv = new AjvCtor({
      allErrors: true,
      strict: false,
      unicodeRegExp: false,
    })
    addFormats(ajv)
    const validate = ajv.compile(sarifSchema)
    expect(validate(strict), JSON.stringify(validate.errors)).toBe(true)
    const partial = createDiffScanSarif(undefined, false)
    expect(validate(partial), JSON.stringify(validate.errors)).toBe(true)
    expect(partial.runs[0]!.invocations?.[0]?.executionSuccessful).toBe(false)
  })
})
