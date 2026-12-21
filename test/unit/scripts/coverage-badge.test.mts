import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

import {
  coverageBadgeReference,
  isCoverageBadgeEntrypoint,
  renderCoverageBadge,
  textWidth,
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

  it.each([
    [59.4, 59, '#f56565'],
    [59.5, 60, '#ed8936'],
    [79.4, 79, '#ed8936'],
    [79.5, 80, '#48bb78'],
    [100, 100, '#48bb78'],
  ])(
    'renders %s percent with the rounded value and matching color',
    (input, rounded, color) => {
      const svg = renderCoverageBadge(input)
      expect(svg).toContain(`>${rounded}%</text>`)
      expect(svg).toContain(`fill="${color}"`)
    },
  )

  it('renders a gray n/a badge when coverage is unavailable', () => {
    const svg = renderCoverageBadge()
    expect(svg).toContain('>n/a</text>')
    expect(svg).toContain('fill="#9f9f9f"')
  })

  it('rejects invalid line coverage', () => {
    expect(() => renderCoverageBadge(-1)).toThrow(RangeError)
    expect(() => renderCoverageBadge(101)).toThrow(RangeError)
    expect(() => renderCoverageBadge(Number.NaN)).toThrow(RangeError)
  })

  it('assigns odd widths to badge text', () => {
    expect(textWidth('Coverage')).toBe(53)
    expect(textWidth('99%')).toBe(25)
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

  it('renders n/a when both coverage reports have no instrumented lines', async () => {
    temporaryDirectory = await mkdtemp(
      path.join(os.tmpdir(), 'socket-coverage-empty-'),
    )
    const readmePath = path.join(temporaryDirectory, 'README.md')
    const coveragePath = path.join(temporaryDirectory, 'empty.json')
    await writeFile(
      readmePath,
      '<!-- coverage-badge:start --><!-- coverage-badge:end -->',
    )
    await writeFile(coveragePath, '{}')

    await updateCoverageBadge({
      e2eCoveragePath: coveragePath,
      readmePath,
      unitCoveragePath: coveragePath,
    })
    const svg = await readFile(
      path.join(temporaryDirectory, 'assets/coverage.svg'),
      'utf8',
    )
    expect(svg).toContain('>n/a</text>')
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
      'intro <!-- coverage-badge:start -->\nold badge\n<!-- coverage-badge:end -->\noutro\n',
    )
    await writeFile(unitCoveragePath, JSON.stringify(makeCoverage([1, 0])))
    await writeFile(e2eCoveragePath, JSON.stringify(makeCoverage([0, 1])))

    await updateCoverageBadge({
      e2eCoveragePath,
      readmePath,
      unitCoveragePath,
    })

    const svg = await readFile(
      path.join(temporaryDirectory, 'assets/coverage.svg'),
      'utf8',
    )
    expect(svg).toContain('>100%</text>')
    const revision = createHash('sha256').update(svg).digest('hex').slice(0, 12)
    expect(coverageBadgeReference(svg)).toBe(
      `<picture><img src="assets/coverage.svg?v=${revision}" height="20" alt="Coverage" /></picture>`,
    )
    expect(await readFile(readmePath, 'utf8')).toBe(
      `intro <!-- coverage-badge:start -->${coverageBadgeReference(svg)}<!-- coverage-badge:end -->\noutro\n`,
    )
  })
})
