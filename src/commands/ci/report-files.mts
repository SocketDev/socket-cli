import path from 'node:path'

import {
  type PrIgnoreCommand,
  createPrExportAlertSelector,
} from './pr-ignore-commands.mts'
import constants from '../../constants.mts'
import { setCiExitCode } from '../../utils/ci-exit-code.mts'
import { InputError, errorMessage } from '../../utils/errors.mts'
import { logger } from '../../utils/logger.mts'
import { serializeResultJson } from '../../utils/serialize-result-json.mts'
import {
  writeArtifactFiles,
  writeCompanionArtifacts,
} from '../scan/companion-artifacts.mts'
import { createDiffScanSarif } from '../scan/diff-sarif.mts'
import { fetchScanData } from '../scan/fetch-report-data.mts'
import { createGitLabDependencyReport } from '../scan/gitlab-dependency-report.mts'
import { writeSocketLegalArtifacts } from '../scan/legal-artifacts.mts'
import { createPythonDiffJsonFailure } from '../scan/python-diff-json.mts'
import {
  DEFAULT_GITLAB_SECURITY_FILE,
  hasDuplicatePaths,
  parseDiffReportFlags,
} from '../scan/report-flags.mts'

import type { CResult } from '../../types.mts'
import type {
  SocketArtifact,
  SocketArtifactAlert,
} from '../../utils/alert/artifact.mts'
import type { CompanionPaths } from '../scan/companion-artifacts.mts'
import type { DiffScanData } from '../scan/fetch-diff-scan.mts'
import type {
  PythonDiffJson,
  PythonDiffJsonContext,
} from '../scan/python-diff-json.mts'
import type { Grouping, ReachFilter } from '../scan/reach-sarif.mts'

type ScanFailure = Extract<CResult<unknown>, { ok: false }>

export type CiReportFiles = NonNullable<ReturnType<typeof parseCiReportFlags>>

export function parseCiReportFlags(flags: Record<string, unknown>) {
  const { companionPaths, destinations, fossa, legalFormat, licensesFile } =
    parseDiffReportFlags(flags)
  const reachOutputFile = flags['reachOutputFile']
  if (
    reachOutputFile !== undefined &&
    (!flags['reach'] ||
      typeof reachOutputFile !== 'string' ||
      path.extname(reachOutputFile).toLowerCase() !== '.json' ||
      path.basename(reachOutputFile).toLowerCase() ===
        constants.DOT_SOCKET_DOT_FACTS_JSON)
  ) {
    throw new InputError(
      'Use --reach-output-file with --reach and a new JSON path other than .socket.facts.json.',
    )
  }
  const supportFile = flags['supportFile']
  if (
    supportFile !== undefined &&
    (typeof supportFile !== 'string' || !supportFile.trim())
  ) {
    throw new InputError('Pass a new file path to --support-file.')
  }
  const support: { path: string; scanId?: string } | undefined =
    typeof supportFile === 'string' ? { path: supportFile } : undefined
  const file = flags['sarifFile'] as string | undefined
  const scope = flags['sarifScope'] ?? 'diff'
  const filter = flags['sarifReachability'] ?? 'all'
  const grouping = flags['sarifGrouping'] ?? 'instance'
  let fullSarif:
    | { path: string; grouping: Grouping; filter: ReachFilter }
    | undefined
  if (scope === 'full') {
    if (!file || !flags['reach']) {
      throw new InputError('--sarif-scope full needs --reach and --sarif-file.')
    }
    if (grouping !== 'alert' && grouping !== 'instance') {
      throw new InputError('--sarif-grouping must be instance or alert.')
    }
    if (
      filter !== 'all' &&
      filter !== 'reachable' &&
      filter !== 'potentially' &&
      filter !== 'reachable-or-potentially'
    ) {
      throw new InputError(
        '--sarif-reachability must be all, reachable, potentially, or reachable-or-potentially.',
      )
    }
    fullSarif = { path: file, grouping, filter }
  } else if (scope !== 'diff') {
    throw new InputError('--sarif-scope must be diff or full.')
  } else if (flags['sarifGrouping'] !== undefined) {
    throw new InputError('--sarif-grouping needs --sarif-scope full.')
  } else if (filter !== 'all' && filter !== 'reachable') {
    throw new InputError('--sarif-reachability must be all or reachable.')
  }
  const sarifFile = fullSarif ? undefined : file
  const reachableOnly = !fullSarif && filter === 'reachable'
  if (reachableOnly && (!sarifFile || !flags['reach'])) {
    throw new InputError(
      '--sarif-reachability reachable needs --reach and --sarif-file.',
    )
  }
  const gitlabSecurityFile =
    flags['enableGitlabSecurity'] || flags['gitlabSecurityFile']
      ? String(flags['gitlabSecurityFile'] || DEFAULT_GITLAB_SECURITY_FILE)
      : undefined
  const saveSubmittedFilesList = flags['saveSubmittedFilesList'] as
    | string
    | undefined
  const saveManifestTar = flags['saveManifestTar'] as string | undefined
  const needsDiff = destinations.length > 0 || !!sarifFile
  for (const destination of [
    support?.path,
    reachOutputFile,
    file,
    gitlabSecurityFile,
    saveSubmittedFilesList,
    saveManifestTar,
  ]) {
    if (destination) {
      destinations.push(destination)
    }
  }
  if (hasDuplicatePaths(destinations)) {
    throw new InputError('Choose a different path for each report output.')
  }
  if (!destinations.length) {
    return undefined
  }
  return {
    support,
    reachOutputFile,
    fullSarif,
    reachableOnly,
    companionPaths,
    licensesFile,
    fossa,
    sarifFile,
    gitlabSecurityFile,
    saveSubmittedFilesList,
    saveManifestTar,
    needsDiff,
    requiresComparison: Boolean(licensesFile || sarifFile),
    legalMode: Boolean(flags['legal'] || legalFormat),
  }
}

// Each export has its own failure boundary. A failed export must not hide
// the policy verdict or prevent other files from being saved.
export async function saveCiReport(write: () => Promise<void>): Promise<void> {
  try {
    await write()
  } catch (error) {
    logger.fail(`Could not save CI reports: ${errorMessage(error)}`)
    if (!process.exitCode) {
      setCiExitCode('infrastructure')
    }
  }
}

export function writeFullReachSarif(
  { filter, grouping, path }: NonNullable<CiReportFiles['fullSarif']>,
  facts: unknown,
): Promise<void> {
  return saveCiReport(async () => {
    if (!facts) {
      throw new InputError(
        'No reach facts for this scan. Check the reach step and try again.',
      )
    }
    const { createReachabilitySarif } = await import('../scan/reach-sarif.mts')
    const sarif = createReachabilitySarif(facts, grouping, filter)
    return await writeArtifactFiles([
      { path, content: JSON.stringify(sarif, null, 2) + '\n' },
    ])
  })
}

export async function writeFullScanFailure(
  paths: CompanionPaths | undefined,
  { cause, message }: ScanFailure,
): Promise<void> {
  if (!paths) {
    return
  }
  const { jsonFile, summaryFile } = paths
  await saveCiReport(() =>
    writeArtifactFiles([
      ...(jsonFile
        ? [
            {
              path: jsonFile,
              content: serializeResultJson({ ok: false, message, cause }),
            },
          ]
        : []),
      ...(summaryFile
        ? [
            {
              path: summaryFile,
              content: `Scan failed: ${message}${cause ? `\n${cause}` : ''}\n`,
            },
          ]
        : []),
    ]),
  )
}

export async function writeCiScanFailure(
  paths: CiReportFiles | undefined,
  failure: ScanFailure,
  fullScan: boolean | undefined,
  context: PythonDiffJsonContext | undefined,
): Promise<void> {
  if (fullScan) {
    await writeFullScanFailure(paths?.companionPaths, failure)
  } else {
    await writeCiReports(
      paths,
      createPythonDiffJsonFailure(failure.message, failure.cause, context),
    )
  }
}

export function writeCiGitLabReport(
  file: string,
  scan: SocketArtifact[],
  selectAlerts?:
    | ((artifact: SocketArtifact) => SocketArtifactAlert[])
    | undefined,
): Promise<void> {
  return saveCiReport(() => {
    const gitlab = createGitLabDependencyReport(
      scan,
      constants.ENV.INLINED_SOCKET_CLI_VERSION,
      undefined,
      selectAlerts,
    )
    return writeArtifactFiles([
      { path: file, content: `${JSON.stringify(gitlab, null, 2)}\n` },
    ])
  })
}

export async function writeCiReports(
  paths: CiReportFiles | undefined,
  report: PythonDiffJson,
  orgSlug = '',
  diff?: DiffScanData['diff_scan'],
  strictBlocking = false,
  ignoreCommands: PrIgnoreCommand[] = [],
  reachFacts?: unknown,
): Promise<void> {
  if (!paths) {
    return
  }
  const { companionPaths, fossa, gitlabSecurityFile, licensesFile, sarifFile } =
    paths
  if (!diff || report.comparison_status !== 'complete') {
    // Do not publish a partial comparison as a clean scan.
    await saveCiReport(() =>
      writeCompanionArtifacts(report, orgSlug, {
        jsonFile: companionPaths.jsonFile,
        summaryFile: companionPaths.summaryFile,
      }),
    )
    return
  }

  const writes: Array<Promise<void>> = []
  if (sarifFile) {
    writes.push(
      saveCiReport(async () => {
        if (paths.reachableOnly && !reachFacts) {
          throw new InputError(
            'No reach facts for this scan. Check the reach step and try again.',
          )
        }
        const include = paths.reachableOnly
          ? (
              await import('../scan/diff-sarif-reachability.mts')
            ).createReachabilityFilter(reachFacts)
          : undefined
        const sarif = createDiffScanSarif(
          diff,
          strictBlocking,
          undefined,
          include,
        )
        return await writeArtifactFiles([
          { path: sarifFile, content: `${JSON.stringify(sarif, null, 2)}\n` },
        ])
      }),
    )
  }
  if (!licensesFile) {
    writes.push(
      saveCiReport(() =>
        writeCompanionArtifacts(report, orgSlug, companionPaths),
      ),
    )
  }
  if (gitlabSecurityFile || licensesFile) {
    const selectAlerts = createPrExportAlertSelector(
      diff.artifacts,
      ignoreCommands,
    )
    // Fetch the head once. Both exports need the same package list.
    await saveCiReport(async () => {
      if (!report.head_scan_id) {
        throw new Error('Cannot export a scan without a head scan ID.')
      }
      const result = await fetchScanData(orgSlug, report.head_scan_id, {
        includeLicensePolicy: !!licensesFile,
      })
      if (!result.ok) {
        throw new Error(result.cause || result.message)
      }
      const { scan } = result.data
      if (gitlabSecurityFile) {
        writes.push(writeCiGitLabReport(gitlabSecurityFile, scan, selectAlerts))
      }
      if (licensesFile) {
        await writeSocketLegalArtifacts(
          report,
          orgSlug,
          { ...companionPaths, licensesFile },
          fossa ? 'fossa' : 'socket',
          fossa && ignoreCommands.length
            ? scan.map(artifact => ({
                ...artifact,
                alerts: selectAlerts(artifact),
              }))
            : scan,
        )
      }
    })
  }
  await Promise.all(writes)
}
