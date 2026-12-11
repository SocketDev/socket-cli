import AjvCtor from 'ajv'
import addFormats from 'ajv-formats'
import { describe, expect, test } from 'vitest'

import { createSarifReport } from '../../../../../src/commands/scan/sarif.mts'
import sarifSchema from '../../../../../test/fixtures/schemas/sarif/sarif-schema-2.1.0.json' with {
  type: 'json',
}

describe('createSarifReport', () => {
  test('creates deterministic SARIF results with package metadata and locations', () => {
    const report = createSarifReport([
      {
        ruleId: 'npm:alert-1',
        title: 'Risky package',
        message: 'This package has a known issue',
        severity: 'high',
        packageName: 'left-pad',
        packageVersion: '1.0.0',
        packageType: 'npm',
        packageUrl: 'https://socket.dev/npm/package/left-pad/alerts/1.0.0',
        location: 'package-lock.json',
        startLine: 8,
        endLine: 8,
        properties: { purl: 'pkg:npm/left-pad@1.0.0' },
      },
    ])
    const ajv = new AjvCtor({
      allErrors: true,
      strict: false,
      unicodeRegExp: false,
    })
    addFormats(ajv)
    const validate = ajv.compile(sarifSchema)
    expect(validate(report), JSON.stringify(validate.errors)).toBe(true)
    const run = report.runs[0]!
    expect(report.version).toBe('2.1.0')
    expect(run.tool.driver.rules).toEqual([
      expect.objectContaining({ id: 'npm:alert-1' }),
    ])
    expect(run.results[0]).toMatchObject({
      ruleId: 'npm:alert-1',
      level: 'error',
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: 'package-lock.json' },
            region: { startLine: 8, endLine: 8 },
          },
        },
      ],
      properties: { packageName: 'left-pad', purl: 'pkg:npm/left-pad@1.0.0' },
    })
  })

  test('reports middle-severity Socket alerts as SARIF warnings', () => {
    const report = createSarifReport([
      { ruleId: 'x', title: 'X', message: 'X', severity: 'middle' },
    ])
    const run = report.runs[0]!
    expect(run.results[0]?.level).toBe('warning')
    expect(run.tool.driver.rules[0]?.defaultConfiguration.level).toBe('warning')
  })

  test('omits invalid line numbers from a SARIF region', () => {
    const result = {
      ruleId: 'x',
      title: 'X',
      message: 'X',
      location: 'package.json',
    }
    const { runs } = createSarifReport([
      { ...result, startLine: 1.5 },
      { ...result, startLine: 2, endLine: Infinity },
    ])
    const [first, second] = runs[0]!.results
    expect(first?.locations?.[0]?.physicalLocation).not.toHaveProperty('region')
    expect(second?.locations?.[0]?.physicalLocation.region).toEqual({
      startLine: 2,
    })
  })

  test('supports location-free results and empty reports', () => {
    expect(
      createSarifReport([{ ruleId: 'x', title: 'X', message: 'X' }]).runs[0]!
        .results[0],
    ).not.toHaveProperty('locations')
    expect(createSarifReport([]).runs[0]!.results).toEqual([])
  })
})
