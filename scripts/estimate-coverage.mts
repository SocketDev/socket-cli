import { readFile } from 'node:fs/promises'

import { isMainModule } from './lib/is-main-module.mts'

type Location = {
  start: { line: number; column: number | null }
  end: { line: number; column: number | null }
}

export type FileCoverage = {
  path: string
  statementMap: Record<string, Location>
  fnMap: Record<string, unknown>
  branchMap: Record<string, unknown>
  s: Record<string, number>
  f: Record<string, number>
  b: Record<string, number[]>
}

export type CoverageFinal = Record<string, FileCoverage>

export type CoverageMetric = {
  covered: number
  total: number
  pct: number
}

export type CoverageEstimate = {
  lines: CoverageMetric
  statements: CoverageMetric
  functions: CoverageMetric
  branches: CoverageMetric
}

function sameKeys(
  left: Record<string, unknown>,
  right: Record<string, unknown>,
): boolean {
  const leftKeys = Object.keys(left).sort()
  const rightKeys = Object.keys(right).sort()
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key, index) => key === rightKeys[index])
  )
}

function assertCompatibleMaps(
  path: string,
  left: FileCoverage,
  right: FileCoverage,
): void {
  for (const key of ['statementMap', 'fnMap', 'branchMap'] as const) {
    if (
      !sameKeys(left[key], right[key]) ||
      JSON.stringify(left[key]) !== JSON.stringify(right[key])
    ) {
      throw new Error(`Coverage reports use different ${key} maps for ${path}`)
    }
  }
}

function mergeCounts<T extends Record<string, number>>(
  target: T,
  source: T,
): void {
  for (const [key, count] of Object.entries(source)) {
    target[key as keyof T] = Math.max(
      target[key as keyof T] ?? 0,
      count,
    ) as T[keyof T]
  }
}

function mergeBranchCounts(
  target: Record<string, number[]>,
  source: Record<string, number[]>,
): void {
  for (const [key, counts] of Object.entries(source)) {
    const previous = target[key]
    if (!previous || previous.length !== counts.length) {
      throw new Error(`Coverage reports use different branch counts for ${key}`)
    }
    target[key] = counts.map((count, index) =>
      Math.max(previous[index] ?? 0, count),
    )
  }
}

/** Merge per-file reports by treating a statement, function, or branch as covered
 * when any input report recorded a hit. The reports must describe the same source. */
export function mergeCoverageReports(
  reports: readonly CoverageFinal[],
): CoverageFinal {
  const merged: CoverageFinal = {}
  for (const report of reports) {
    overlayCoverageReport(merged, report, true)
  }
  return merged
}

function overlayCoverageReport(
  target: CoverageFinal,
  report: CoverageFinal,
  includeNewFiles: boolean,
): void {
  for (const [key, file] of Object.entries(report)) {
    const existing = target[key]
    if (!existing) {
      if (includeNewFiles) {
        target[key] = structuredClone(file)
      }
      continue
    }
    assertCompatibleMaps(key, existing, file)
    mergeCounts(existing.s, file.s)
    mergeCounts(existing.f, file.f)
    mergeBranchCounts(existing.b, file.b)
  }
}

/** Overlay additional execution hits onto the baseline source inventory. */
export function mergeCoverageIntoBaseline(
  baseline: CoverageFinal,
  additional: readonly CoverageFinal[],
): CoverageFinal {
  const merged = structuredClone(baseline)
  for (const report of additional) {
    // The baseline defines the source inventory. Bundled runners and test
    // harnesses may instrument extra modules that are not part of it.
    overlayCoverageReport(merged, report, false)
  }
  return merged
}

function metric(covered: number, total: number): CoverageMetric {
  return { covered, total, pct: total === 0 ? 100 : (covered / total) * 100 }
}

function formatMetric(value: CoverageMetric): string {
  return `${value.pct.toFixed(2)}% (${value.covered}/${value.total})`
}

/** Compute Istanbul-compatible aggregate counters from a merged coverage map. */
export function summarizeCoverage(coverage: CoverageFinal): CoverageEstimate {
  const lineHits = new Map<string, boolean>()
  let statementsCovered = 0
  let statementsTotal = 0
  let functionsCovered = 0
  let functionsTotal = 0
  let branchesCovered = 0
  let branchesTotal = 0

  for (const file of Object.values(coverage)) {
    for (const [id, location] of Object.entries(file.statementMap)) {
      const hit = (file.s[id] ?? 0) > 0
      const lineKey = `${file.path}:${location.start.line}`
      lineHits.set(lineKey, (lineHits.get(lineKey) ?? false) || hit)
      statementsTotal += 1
      if (hit) {
        statementsCovered += 1
      }
    }

    for (const count of Object.values(file.f)) {
      functionsTotal += 1
      if (count > 0) {
        functionsCovered += 1
      }
    }
    for (const counts of Object.values(file.b)) {
      for (const count of counts) {
        branchesTotal += 1
        if (count > 0) {
          branchesCovered += 1
        }
      }
    }
  }

  return {
    lines: metric([...lineHits.values()].filter(Boolean).length, lineHits.size),
    statements: metric(statementsCovered, statementsTotal),
    functions: metric(functionsCovered, functionsTotal),
    branches: metric(branchesCovered, branchesTotal),
  }
}

export async function estimateCoverageFromFiles(
  paths: readonly string[],
): Promise<CoverageEstimate> {
  if (paths.length === 0) {
    throw new Error('Pass a full-suite baseline coverage-final.json first')
  }
  const reports = await Promise.all(
    paths.map(
      async path => JSON.parse(await readFile(path, 'utf8')) as CoverageFinal,
    ),
  )
  return summarizeCoverage(mergeCoverageReports(reports))
}

export async function estimateCumulativeCoverageFromFiles(
  baselinePath: string,
  additionalPaths: readonly string[],
): Promise<CoverageEstimate> {
  const [baseline, ...additional] = await Promise.all(
    [baselinePath, ...additionalPaths].map(
      async path => JSON.parse(await readFile(path, 'utf8')) as CoverageFinal,
    ),
  )
  if (!baseline) {
    throw new Error('Pass a full-suite baseline coverage-final.json first')
  }
  return summarizeCoverage(mergeCoverageIntoBaseline(baseline, additional))
}

export async function main(
  args = process.argv.slice(2).filter(arg => arg !== '--'),
): Promise<void> {
  const mode = args[0] === '--cumulative' ? args.shift() : undefined
  const estimate =
    mode === '--cumulative'
      ? await estimateCumulativeCoverageFromFiles(args[0] ?? '', args.slice(1))
      : await estimateCoverageFromFiles(args)
  process.stdout.write(
    `${[
      `Lines: ${formatMetric(estimate.lines)}`,
      `Statements: ${formatMetric(estimate.statements)}`,
      `Functions: ${formatMetric(estimate.functions)}`,
      `Branches: ${formatMetric(estimate.branches)}`,
    ].join('\n')}\n`,
  )
}

if (isMainModule(import.meta.url)) {
  await main()
}
