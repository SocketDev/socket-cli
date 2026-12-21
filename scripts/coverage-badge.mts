import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { optimizeSvgAsset } from './assets/svg.mts'
import { estimateCumulativeCoverageFromFiles } from './estimate-coverage.mts'
import { isMainModule } from './lib/is-main-module.mts'
import { runMain } from './lib/run-main.mts'
import { throwRejectedResults } from './lib/throw-rejected-results.mts'

const BADGE_MARKER = '<!-- coverage-badge:start -->'
const BADGE_END_MARKER = '<!-- coverage-badge:end -->'

const BADGE_PATH = 'assets/coverage.svg'

export function textWidth(text: string): number {
  let w = 0
  for (let i = 0, { length } = text; i < length; i += 1) {
    const c = text[i]!
    if (c >= '0' && c <= '9') {
      w += 7
    } else if (c === '%') {
      w += 11
    } else if (c === '/') {
      w += 5
    } else {
      w += 6.5
    }
  }
  // Socket badges use odd text widths to align letters to the pixel grid.
  const width = Math.round(w)
  return width % 2 === 0 ? width + 1 : width
}

const LABEL = 'Coverage'
// 10px of horizontal padding per segment (5px each side).
const PAD = 10

// Match the two-segment SVG used by the shared Socket badge renderer.
export function renderCoverageBadge(percentage?: number): string {
  if (
    percentage !== undefined &&
    (!Number.isFinite(percentage) || percentage < 0 || percentage > 100)
  ) {
    throw new RangeError('Coverage percentage must be between 0 and 100')
  }
  const value = percentage === undefined ? undefined : Math.round(percentage)
  const text = value === undefined ? 'n/a' : `${value}%`
  const color =
    value === undefined
      ? '#9f9f9f'
      : value >= 80
        ? '#48bb78'
        : value >= 60
          ? '#ed8936'
          : '#f56565'
  const badgeLabel = LABEL
  const lw = textWidth(badgeLabel) + PAD
  const vw = textWidth(text) + PAD
  const w = lw + vw
  const lcx = lw * 5 + 10
  const vcx = (lw + vw / 2) * 10 - 10
  const ltl = (lw - PAD) * 10
  const vtl = (vw - PAD) * 10
  const label = `${badgeLabel}: ${text}`
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" role="img" aria-label="${label}">` +
    `<title>${label}</title>` +
    `<linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/><stop offset="1" stop-opacity=".1"/></linearGradient>` +
    `<clipPath id="r"><rect width="${w}" height="20" rx="3" fill="#fff"/></clipPath>` +
    `<g clip-path="url(#r)"><rect width="${lw}" height="20" fill="#555"/><rect x="${lw}" width="${vw}" height="20" fill="${color}"/><rect width="${w}" height="20" fill="url(#s)"/></g>` +
    `<g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" text-rendering="geometricPrecision" font-size="110">` +
    `<text aria-hidden="true" x="${lcx}" y="150" fill="#010101" fill-opacity=".3" transform="scale(.1)" textLength="${ltl}">${badgeLabel}</text>` +
    `<text x="${lcx}" y="140" transform="scale(.1)" textLength="${ltl}">${badgeLabel}</text>` +
    `<text aria-hidden="true" x="${vcx}" y="150" fill="#010101" fill-opacity=".3" transform="scale(.1)" textLength="${vtl}">${text}</text>` +
    `<text x="${vcx}" y="140" transform="scale(.1)" textLength="${vtl}">${text}</text>` +
    `</g></svg>\n`
  )
}

export function coverageBadgeReference(svg: string): string {
  const revision = createHash('sha256').update(svg).digest('hex').slice(0, 12)
  return `<picture><img src="${BADGE_PATH}?v=${revision}" height="20" alt="Coverage" /></picture>`
}

export async function updateCoverageBadge({
  assetCoveragePath,
  e2eCoveragePath,
  readmePath,
  unitCoveragePath,
}: {
  assetCoveragePath?: string
  readmePath: string
  unitCoveragePath: string
  e2eCoveragePath: string
}): Promise<void> {
  const [estimate, readme] = await Promise.all([
    estimateCumulativeCoverageFromFiles(
      unitCoveragePath,
      assetCoveragePath
        ? [e2eCoveragePath, assetCoveragePath]
        : [e2eCoveragePath],
    ),
    fs.readFile(readmePath, 'utf8'),
  ])
  const start = readme.indexOf(BADGE_MARKER)
  const badgeStart = start + BADGE_MARKER.length
  const end = readme.indexOf(BADGE_END_MARKER, badgeStart)
  if (start === -1 || end < start) {
    throw new Error('README is missing the coverage badge markers')
  }

  const svg = (
    await optimizeSvgAsset(
      Buffer.from(
        renderCoverageBadge(
          estimate.lines.total ? estimate.lines.pct : undefined,
        ),
      ),
    )
  ).toString('utf8')
  const updated = `${readme.slice(0, badgeStart)}${coverageBadgeReference(svg)}${readme.slice(end)}`
  const badgePath = path.join(path.dirname(readmePath), BADGE_PATH)
  await fs.mkdir(path.dirname(badgePath), { recursive: true })
  const writes = await Promise.allSettled([
    fs.writeFile(badgePath, svg),
    fs.writeFile(readmePath, updated),
  ])
  throwRejectedResults(writes, 'Could not write the coverage badge files.')
}

const repositoryRoot = path.dirname(
  path.dirname(fileURLToPath(import.meta.url)),
)

export function isCoverageBadgeEntrypoint(entryPath?: string): boolean {
  return isMainModule(import.meta.url, entryPath)
}

export async function main(): Promise<void> {
  await updateCoverageBadge({
    assetCoveragePath: path.join(
      repositoryRoot,
      'coverage-assets',
      'coverage-final.json',
    ),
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
      'Generate the README badge from cumulative unit, E2E, and image source coverage.',
    help: 'Usage: node scripts/coverage-badge.mts',
  })
}
