import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  estimateCoverageFromFiles,
  estimateCumulativeCoverageFromFiles,
  mergeCoverageReports,
  summarizeCoverage,
} from '../../../scripts/estimate-coverage.mts'

import type {
  CoverageFinal,
  FileCoverage,
} from '../../../scripts/estimate-coverage.mts'

function coverageFile({
  branches = [[0, 0]],
  functions = [0, 0],
  path: filename = '/repo/src/example.mts',
  statements = [0, 0, 0],
}: {
  path?: string
  statements?: number[]
  functions?: number[]
  branches?: number[][]
} = {}): FileCoverage {
  return {
    path: filename,
    statementMap: {
      '0': { start: { line: 1, column: 0 }, end: { line: 1, column: 2 } },
      '1': { start: { line: 2, column: 0 }, end: { line: 2, column: 2 } },
      '2': { start: { line: 2, column: 3 }, end: { line: 2, column: 5 } },
    },
    fnMap: { '0': { name: 'first' }, '1': { name: 'second' } },
    branchMap: { '0': { type: 'if', locations: [{}, {}] } },
    s: Object.fromEntries(
      statements.map((count, index) => [String(index), count]),
    ),
    f: Object.fromEntries(
      functions.map((count, index) => [String(index), count]),
    ),
    b: Object.fromEntries(
      branches.map((counts, index) => [String(index), counts]),
    ),
  }
}

describe('granular coverage estimation', () => {
  it('unions hits from overlapping suites against the shared baseline denominator', () => {
    const baseline: CoverageFinal = {
      '/repo/src/example.mts': coverageFile({
        statements: [1, 0, 0],
        functions: [1, 0],
        branches: [[1, 0]],
      }),
    }
    const focusedSuite: CoverageFinal = {
      '/repo/src/example.mts': coverageFile({
        statements: [1, 1, 0],
        functions: [1, 0],
        branches: [[1, 1]],
      }),
    }
    const merged = mergeCoverageReports([baseline, focusedSuite])
    const summary = summarizeCoverage(merged)

    expect(merged['/repo/src/example.mts']?.s).toEqual({
      '0': 1,
      '1': 1,
      '2': 0,
    })
    expect(summary).toEqual({
      lines: { covered: 2, total: 2, pct: 100 },
      statements: { covered: 2, total: 3, pct: (2 / 3) * 100 },
      functions: { covered: 1, total: 2, pct: 50 },
      branches: { covered: 2, total: 2, pct: 100 },
    })
  })

  it('includes source files first reached by a granular suite', () => {
    const existing = coverageFile({ statements: [1, 0, 0] })
    const newFile = coverageFile({
      path: '/repo/src/new-module.mts',
      statements: [1, 1, 1],
      functions: [1, 1],
      branches: [[1, 1]],
    })

    const summary = summarizeCoverage(
      mergeCoverageReports([
        { [existing.path]: existing },
        { [newFile.path]: newFile },
      ]),
    )

    expect(summary.lines).toEqual({ covered: 3, total: 4, pct: 75 })
    expect(summary.statements).toEqual({
      covered: 4,
      total: 6,
      pct: (4 / 6) * 100,
    })
  })

  it('accepts equivalent map objects with different property order', () => {
    const baseline = coverageFile({ statements: [0, 0, 0] })
    const e2e = coverageFile({ statements: [1, 0, 0] })
    const { end, start } = e2e.statementMap['0']!
    e2e.statementMap['0'] = { end, start }

    const merged = mergeCoverageReports([
      { [baseline.path]: baseline },
      { [e2e.path]: e2e },
    ])
    expect(summarizeCoverage(merged).lines).toEqual({
      covered: 1,
      total: 2,
      pct: 50,
    })
  })

  it('rejects reports generated from different source maps', () => {
    const baseline = coverageFile()
    const changed = coverageFile()
    changed.statementMap['2']!.start.line = 3

    expect(() =>
      mergeCoverageReports([
        { [baseline.path]: baseline },
        { [changed.path]: changed },
      ]),
    ).toThrow('different statementMap maps')
  })

  it('loads a baseline and granular report files from disk', async () => {
    const directory = await fs.mkdtemp(
      path.join(tmpdir(), 'coverage-estimate-'),
    )
    try {
      const baselinePath = path.join(directory, 'baseline.json')
      const focusedPath = path.join(directory, 'focused.json')
      const file = coverageFile({ statements: [1, 0, 0] })
      await fs.writeFile(baselinePath, JSON.stringify({ [file.path]: file }))
      await fs.writeFile(
        focusedPath,
        JSON.stringify({
          [file.path]: coverageFile({ statements: [1, 1, 0] }),
        }),
      )

      await expect(
        estimateCoverageFromFiles([baselinePath, focusedPath]),
      ).resolves.toMatchObject({
        lines: { covered: 2, total: 2, pct: 100 },
      })
      await expect(estimateCoverageFromFiles([])).rejects.toThrow(
        'full-suite baseline',
      )
    } finally {
      await fs.rm(directory, { force: true, recursive: true })
    }
  })

  it('counts E2E-only files in the cumulative source inventory', async () => {
    const directory = await fs.mkdtemp(
      path.join(tmpdir(), 'coverage-cumulative-'),
    )
    try {
      const baselinePath = path.join(directory, 'unit.json')
      const e2ePath = path.join(directory, 'e2e.json')
      const baseline = coverageFile({ statements: [0, 0, 0] })
      const e2eOnly = coverageFile({
        path: '/repo/src/e2e-only.mts',
        statements: [1, 0, 0],
      })
      const untouched = coverageFile({ path: '/repo/src/untouched.mts' })
      await fs.writeFile(
        baselinePath,
        JSON.stringify({ [baseline.path]: baseline }),
      )
      await fs.writeFile(
        e2ePath,
        JSON.stringify({
          [baseline.path]: coverageFile({
            path: baseline.path,
            statements: [1, 1, 0],
          }),
          [e2eOnly.path]: e2eOnly,
          [untouched.path]: untouched,
        }),
      )

      await expect(
        estimateCumulativeCoverageFromFiles(baselinePath, [e2ePath]),
      ).resolves.toMatchObject({ lines: { covered: 3, total: 6, pct: 50 } })
    } finally {
      await fs.rm(directory, { force: true, recursive: true })
    }
  })
})
