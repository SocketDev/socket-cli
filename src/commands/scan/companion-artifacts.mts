import { constants, promises as fs } from 'node:fs'
import path from 'node:path'

import { queryApiSafeJson } from '../../utils/api.mts'
import { InputError, isErrnoException } from '../../utils/errors.mts'
import { isRecord } from '../../utils/objects.mts'

import type { DiffReport } from './diff-report.mts'

export type CompanionPaths = {
  jsonFile?: string | undefined
  summaryFile?: string | undefined
  reportLinkFile?: string | undefined
  sbomFile?: string | undefined
}
type ArtifactFile = { path: string; content: string }

export function resolveCompanionPaths(
  all: boolean,
  flags: CompanionPaths,
): CompanionPaths {
  return {
    jsonFile: flags.jsonFile || (all ? 'socket-report.json' : undefined),
    summaryFile: flags.summaryFile || (all ? 'socket-summary.txt' : undefined),
    reportLinkFile:
      flags.reportLinkFile || (all ? 'socket-report-link.txt' : undefined),
    sbomFile: flags.sbomFile || (all ? 'socket-sbom.json' : undefined),
  }
}

export async function fetchCycloneDxExport(
  orgSlug: string,
  scanId: string,
): Promise<Record<string, unknown>> {
  const result = await queryApiSafeJson<unknown>(
    `orgs/${encodeURIComponent(orgSlug)}/export/cdx/${encodeURIComponent(scanId)}`,
    'a CycloneDX SBOM export',
  )
  if (!result.ok) {
    throw new Error(
      `Could not export the SBOM for scan ${scanId}: ${result.cause || result.message}`,
    )
  }
  if (!isRecord(result.data) || result.data['bomFormat'] !== 'CycloneDX') {
    throw new Error(`Expected a CycloneDX SBOM for scan ${scanId}.`)
  }
  return result.data
}

function summaryText(report: DiffReport): string {
  if (report.comparison_status !== 'complete') {
    return `Comparison ${report.comparison_status}. Decision: ${report.decision}.\n`
  }
  if (report.new_alerts.length === 0) {
    return 'No issues found\n'
  }
  const lines = ['Security issues detected by Socket Security.']
  for (const alert of report.new_alerts) {
    const pkg = alert.purl || alert.pkg_name || 'Unknown package'
    lines.push(
      `- ${alert.error ? 'Blocking' : 'Warning'}: ${pkg} — ${alert.title || alert.type}`,
    )
  }
  const url = report.report_url || report.diff_url
  if (url) {
    lines.push(`Report URL: ${url}`)
  }
  return `${lines.join('\n')}\n`
}

const unsupportedLinkCodes = new Set([
  'ENOSYS',
  'ENOTSUP',
  'EOPNOTSUPP',
  'EPERM',
  'EXDEV',
])

async function publishArtifact(
  source: string,
  destination: string,
): Promise<void> {
  try {
    await fs.link(source, destination)
  } catch (error) {
    if (
      !isErrnoException(error) ||
      !unsupportedLinkCodes.has(error.code ?? '')
    ) {
      throw error
    }
    // Some volumes support file creation but cannot create hard links.
    await fs.copyFile(source, destination, constants.COPYFILE_EXCL)
  }
}

// Publish staged files without replacing any existing destination.
// Roll back files from this run if a later destination is already in use.
export async function writeArtifactFiles(
  files: readonly ArtifactFile[],
): Promise<void> {
  const directories: string[] = []
  const staged = []
  const published: string[] = []
  try {
    /* eslint-disable no-await-in-loop -- Complete each step before recording which files this run owns for rollback. */
    for (const file of files) {
      const parent = path.dirname(file.path)
      await fs.mkdir(parent, { recursive: true })
      const directory = await fs.mkdtemp(path.join(parent, '.socket-report-'))
      directories.push(directory)
      const source = path.join(directory, 'data')
      await fs.writeFile(source, file.content, { mode: 0o600 })
      staged.push({ source, destination: file.path })
    }
    for (const { destination, source } of staged) {
      await publishArtifact(source, destination)
      published.push(destination)
    }
    /* eslint-enable no-await-in-loop */
  } catch (error) {
    await Promise.all(published.map(file => fs.rm(file, { force: true })))
    throw error
  } finally {
    await Promise.all(
      directories.map(dir => fs.rm(dir, { recursive: true, force: true })),
    )
  }
}

export async function writeCompanionArtifacts(
  report: DiffReport,
  orgSlug: string,
  paths: CompanionPaths,
  extraFiles: readonly ArtifactFile[] = [],
): Promise<void> {
  const files = [...extraFiles]
  if (paths.jsonFile) {
    // The saved summary uses the versioned fields. Keep raw scan data in CLI JSON.
    const { data: _rawScan, ...summary } = report as DiffReport & {
      data?: unknown
    }
    files.push({
      path: paths.jsonFile,
      content: `${JSON.stringify(summary, null, 2)}\n`,
    })
  }
  if (paths.summaryFile) {
    files.push({ path: paths.summaryFile, content: summaryText(report) })
  }
  const url = report.report_url || report.diff_url
  if (paths.reportLinkFile && url) {
    files.push({ path: paths.reportLinkFile, content: `${url}\n` })
  }
  // A failed comparison can still supply a JSON report and summary.
  if (
    paths.sbomFile &&
    (report.head_scan_id ||
      !files.length ||
      report.comparison_status === 'complete')
  ) {
    try {
      if (!report.head_scan_id) {
        throw new InputError(
          'Cannot export an SBOM without a head scan ID. Request the JSON or summary file to record an incomplete comparison.',
        )
      }
      const sbom = await fetchCycloneDxExport(orgSlug, report.head_scan_id)
      files.push({
        path: paths.sbomFile,
        content: `${JSON.stringify(sbom, null, 2)}\n`,
      })
    } catch (error) {
      // The comparison files remain useful when the SBOM export fails.
      // Legal bundles include a license inventory and must publish as a whole.
      if (!extraFiles.length) {
        await writeArtifactFiles(files)
      }
      throw error
    }
  }
  await writeArtifactFiles(files)
}
