import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

import {
  formatCoverageBadge,
  isCoverageBadgeEntrypoint,
  updateCoverageBadge,
} from '../../../scripts/coverage-badge.mts'

function makeCoverage(hits: number[]) {
  return {
    '/repo/src/example.mts': {
      path: '/repo/src/example.mts',
      statementMap: {
        '0': { start: { line: 1, column: 0 }, end: { line: 1, column: 1 } },
        '1': { start: { line: 2, column: 0 }, end: { line: 2, column: 1 } },
      },
      fnMap: {},
      branchMap: {},
      s: { '0': hits[0], '1': hits[1] },
      f: {},
      b: {},
    },
  }
}

describe('coverage badge generation', () => {
  let temporaryDirectory: string | undefined

  afterEach(async () => {
    if (temporaryDirectory) {
      await rm(temporaryDirectory, { recursive: true, force: true })
      temporaryDirectory = undefined
    }
  })

  it('uses the coverage band matching the measured line percentage', () => {
    expect(formatCoverageBadge(79.4)).toContain('coverage-79%25-red')
    expect(formatCoverageBadge(79.5)).toContain('coverage-80%25-yellow')
    expect(formatCoverageBadge(90)).toContain('coverage-90%25-brightgreen')
  })

  it('recognizes the script when launched through a symlinked path', async () => {
    temporaryDirectory = await mkdtemp(
      path.join(os.tmpdir(), 'socket-coverage-link-'),
    )
    const scriptPath = fileURLToPath(
      new URL('../../../scripts/coverage-badge.mts', import.meta.url),
    )
    const symlinkPath = path.join(temporaryDirectory, 'coverage-badge.mts')
    await symlink(scriptPath, symlinkPath)

    expect(isCoverageBadgeEntrypoint(symlinkPath)).toBe(true)
    expect(
      isCoverageBadgeEntrypoint(path.join(temporaryDirectory, 'other.mts')),
    ).toBe(false)
  })

  it('replaces only the generated badge between README markers', async () => {
    temporaryDirectory = await mkdtemp(
      path.join(os.tmpdir(), 'socket-coverage-'),
    )
    const readmePath = path.join(temporaryDirectory, 'README.md')
    const unitCoveragePath = path.join(temporaryDirectory, 'coverage-unit.json')
    const e2eCoveragePath = path.join(temporaryDirectory, 'coverage-e2e.json')
    await writeFile(
      readmePath,
      'intro\n<!-- coverage-badge:start -->\nold badge\n<!-- coverage-badge:end -->\noutro\n',
    )
    await writeFile(unitCoveragePath, JSON.stringify(makeCoverage([1, 0])))
    await writeFile(e2eCoveragePath, JSON.stringify(makeCoverage([0, 1])))

    await updateCoverageBadge({
      e2eCoveragePath,
      readmePath,
      unitCoveragePath,
    })

    expect(await readFile(readmePath, 'utf8')).toBe(
      'intro\n<!-- coverage-badge:start -->\n[![Coverage](https://img.shields.io/badge/coverage-100%25-brightgreen)](https://github.com/SocketDev/socket-cli/actions)\n<!-- coverage-badge:end -->\noutro\n',
    )
  })
})
