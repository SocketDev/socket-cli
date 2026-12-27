import {
  type CompanionPaths,
  writeCompanionArtifacts,
} from './companion-artifacts.mts'
import { mapDiffScanToReport } from './diff-report.mts'
import { getDiffScanVerdict } from './diff-scan-verdict.mts'
import { fetchDiffScan } from './fetch-diff-scan.mts'
import { hydrateStrictDiffAlerts } from './hydrate-strict-diff-alerts.mts'
import { writeSocketLegalArtifacts } from './legal-artifacts.mts'
import { outputDiffScan } from './output-diff-scan.mts'
import { reportUrl } from './report-url.mts'
import { setCiExitCode } from '../../utils/ci-exit-code.mts'
import { errorMessage } from '../../utils/errors.mts'
import { logger } from '../../utils/logger.mts'
import { applyPrIgnoreCommands } from '../ci/pr-ignore-commands.mts'
import { type CiReportFiles, writeCiReports } from '../ci/report-files.mts'

import type { DiffReport, DiffReportContext } from './diff-report.mts'
import type { NotificationMetadata } from './notifications/report.mts'
import type { OutputKind } from '../../types.mts'
import type {
  PrIgnoreCommand,
  PrIgnoreEffects,
} from '../ci/pr-ignore-commands.mts'

export async function handleDiffScan({
  companionPaths,
  depth,
  diffReportContext: context = {},
  file,
  fossa = false,
  id1,
  id2,
  includeSarifAlert,
  licensesFile,
  orgSlug,
  outputKind,
  sarif = false,
  strictBlocking,
}: {
  fossa?: boolean | undefined
  companionPaths?: CompanionPaths | undefined
  depth: number
  file: string
  id1: string
  id2: string
  licensesFile?: string | undefined
  orgSlug: string
  outputKind: OutputKind
  strictBlocking: boolean
  diffReportContext?: DiffReportContext | undefined
  sarif?: boolean | undefined
  includeSarifAlert?: Parameters<typeof outputDiffScan>[1]['includeSarifAlert']
}): Promise<void> {
  const diffReportContext = {
    ...context,
    requested: { oldId: id1, newId: id2 },
  }
  const fetched = await fetchDiffScan({ id1, id2, orgSlug })
  const data = strictBlocking
    ? await hydrateStrictDiffAlerts(fetched, orgSlug)
    : fetched

  const emitted = await outputDiffScan(data, {
    depth,
    file,
    outputKind,
    strictBlocking,
    sarif,
    includeSarifAlert,
    diffReportContext,
  })
  if (
    licensesFile ||
    (companionPaths && Object.values(companionPaths).some(Boolean))
  ) {
    const report =
      emitted ??
      mapDiffScanToReport(data, {
        ...diffReportContext,
        strictBlocking,
      })
    try {
      if (licensesFile) {
        await writeSocketLegalArtifacts(
          report,
          orgSlug,
          {
            ...companionPaths,
            licensesFile,
          },
          fossa ? 'fossa' : 'socket',
        )
      } else if (companionPaths) {
        await writeCompanionArtifacts(report, orgSlug, companionPaths)
      }
    } catch (error) {
      // The diff is already on stdout. Keep its exit code and send file errors to stderr.
      logger.fail(errorMessage(error))
      if (!process.exitCode) {
        setCiExitCode(data.ok ? 'infrastructure' : 'api')
      }
    }
  }
}

export type PrDiffReportCallback = (
  diffScanId: string | undefined,
  outcome: ReturnType<typeof getDiffScanVerdict>,
  ignoreEffects: PrIgnoreEffects,
  getReport: () => DiffReport,
) => Promise<void>

export async function handlePrDiffScan({
  diffReportContext: context = {},
  externalHref,
  headScanUrl,
  id1,
  id2,
  ignoreCommands = [],
  notificationContext,
  onDiffReport,
  orgSlug,
  outputKind,
  reportFiles,
  strictBlocking = false,
}: {
  externalHref?: string | undefined
  headScanUrl?: string | null | undefined
  ignoreCommands?: PrIgnoreCommand[] | undefined
  id1: string
  id2: string
  reportFiles?: CiReportFiles | undefined
  onDiffReport?: PrDiffReportCallback | undefined
  orgSlug: string
  outputKind: OutputKind
  diffReportContext?: DiffReportContext | undefined
  notificationContext?: NotificationMetadata | undefined
  strictBlocking?: boolean | undefined
}): Promise<void> {
  const diffReportContext = {
    ...context,
    requested: { oldId: id1, newId: id2 },
    newScan: { id: id2, url: headScanUrl ?? null },
  }
  const comparison = await fetchDiffScan({
    ...(externalHref ? { externalHref } : {}),
    id1,
    id2,
    orgSlug,
  })
  const head = comparison.ok
    ? comparison.data?.diff_scan?.after_full_scan
    : undefined
  const validHeadUrl = reportUrl(headScanUrl)
  if (validHeadUrl && head?.id === id2 && !reportUrl(head.html_url)) {
    head.html_url = validHeadUrl
  }
  const fetched = strictBlocking
    ? await hydrateStrictDiffAlerts(comparison, orgSlug)
    : comparison
  const diff = fetched.ok ? fetched.data?.diff_scan : undefined
  const responseIncomplete = fetched.ok && fetched.data?.incomplete === true
  const originalVerdict = getDiffScanVerdict(
    diff,
    strictBlocking,
    responseIncomplete,
  )
  const { effects, result } = applyPrIgnoreCommands(
    fetched,
    originalVerdict.incomplete ? [] : ignoreCommands,
  )
  const emitted = await outputDiffScan(result, {
    depth: 2,
    file: '',
    outputKind,
    strictBlocking,
    diffReportContext,
    notificationContext: result.ok ? notificationContext : undefined,
  })
  let report: DiffReport | undefined = emitted
  const getReport = () =>
    (report ??= mapDiffScanToReport(result, {
      ...diffReportContext,
      strictBlocking,
    }))
  if (reportFiles?.needsDiff || reportFiles?.gitlabSecurityFile) {
    await writeCiReports(
      reportFiles,
      getReport(),
      orgSlug,
      result.ok ? result.data?.diff_scan : undefined,
      strictBlocking,
      originalVerdict.incomplete ? [] : ignoreCommands,
      notificationContext?.reachabilityFacts,
    )
  }
  if (result.ok) {
    await onDiffReport?.(
      diff?.id,
      originalVerdict.incomplete
        ? originalVerdict
        : getDiffScanVerdict(result.data?.diff_scan, strictBlocking),
      effects,
      getReport,
    )
  }
}
