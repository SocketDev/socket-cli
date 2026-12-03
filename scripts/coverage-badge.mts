import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { estimateCumulativeCoverageFromFiles } from './estimate-coverage.mts'
import { isMainModule } from './lib/is-main-module.mts'
import { runMain } from './lib/run-main.mts'

const BADGE_MARKER = '<!-- coverage-badge:start -->'
const BADGE_END_MARKER = '<!-- coverage-badge:end -->'

export function formatCoverageBadge(percentage: number): string {
  if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100) {
    throw new RangeError('Coverage percentage must be between 0 and 100')
  }

  const rounded = Math.round(percentage)
  const color = rounded >= 90 ? 'brightgreen' : rounded >= 80 ? 'yellow' : 'red'
  return `[![Coverage](https://img.shields.io/badge/coverage-${rounded}%25-${color})](https://github.com/SocketDev/socket-cli/actions)`
}

export async function updateCoverageBadge({
  e2eCoveragePath,
  readmePath,
  unitCoveragePath,
}: {
  readmePath: string
  unitCoveragePath: string
  e2eCoveragePath: string
}): Promise<void> {
  const estimate = await estimateCumulativeCoverageFromFiles(unitCoveragePath, [
    e2eCoveragePath,
  ])

  const readme = await readFile(readmePath, 'utf8')
  const start = readme.indexOf(BADGE_MARKER)
  const badgeStart = start + BADGE_MARKER.length
  const end = readme.indexOf(BADGE_END_MARKER, badgeStart)
  if (start === -1 || end < start) {
    throw new Error('README is missing the coverage badge markers')
  }

  const updated = `${readme.slice(0, badgeStart)}\n${formatCoverageBadge(estimate.lines.pct)}\n${readme.slice(end)}`
  await writeFile(readmePath, updated)
}

const repositoryRoot = path.dirname(
  path.dirname(fileURLToPath(import.meta.url)),
)

export function isCoverageBadgeEntrypoint(entryPath?: string): boolean {
  return isMainModule(import.meta.url, entryPath)
}

export async function main(): Promise<void> {
  await updateCoverageBadge({
    readmePath: path.join(repositoryRoot, 'README.md'),
    unitCoveragePath: path.join(
      repositoryRoot,
      'coverage-unit',
      'coverage-final.json',
    ),
    e2eCoveragePath: path.join(
      repositoryRoot,
      'coverage-e2e',
      'coverage-final.json',
    ),
  })
}

if (isCoverageBadgeEntrypoint()) {
  runMain(main, {
    describe:
      'Generate the README badge from cumulative unit and E2E source coverage.',
    help: 'Usage: node scripts/coverage-badge.mts',
  })
}
