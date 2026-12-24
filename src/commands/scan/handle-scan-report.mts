import { fetchScanData } from './fetch-report-data.mts'
import { outputScanReport } from './output-scan-report.mts'
import { DEFAULT_GITLAB_SECURITY_FILE } from './report-flags.mts'

import type { CompanionPaths } from './companion-artifacts.mts'
import type { NotificationMetadata } from './notifications/report.mts'
import type { FullScanReportOutcome } from './output-scan-report.mts'
import type { PythonDiffJsonContext } from './python-diff-json.mts'
import type { FOLD_SETTING, REPORT_LEVEL } from './types.mts'
import type { OutputKind } from '../../types.mts'

export type HandleScanReportConfig = {
  companionPaths?: CompanionPaths | undefined
  incompleteDiffContext?: PythonDiffJsonContext | undefined
  orgSlug: string
  notificationContext?: NotificationMetadata | undefined
  scanId: string
  scanUrl?: string | null | undefined
  includeLicensePolicy: boolean
  outputKind: OutputKind
  filepath: string
  fold: FOLD_SETTING
  reportLevel: REPORT_LEVEL
  reportOnly?: boolean | undefined
  short: boolean
  enableGitlabSecurity?: boolean
  gitlabSecurityFile?: string
}

export async function handleScanReport({
  companionPaths,
  enableGitlabSecurity,
  filepath,
  fold,
  gitlabSecurityFile,
  includeLicensePolicy,
  incompleteDiffContext,
  notificationContext,
  orgSlug,
  outputKind,
  reportLevel,
  reportOnly,
  scanId,
  scanUrl,
  short,
}: HandleScanReportConfig): Promise<FullScanReportOutcome | undefined> {
  const scanDataCResult = await fetchScanData(orgSlug, scanId, {
    includeLicensePolicy,
  })

  return await outputScanReport(scanDataCResult, {
    companionPaths,
    filepath,
    incompleteDiffContext,
    fold,
    scanId,
    scanUrl,
    includeLicensePolicy,
    orgSlug,
    outputKind,
    reportLevel,
    reportOnly,
    short,
    notificationContext,
    enableGitlabSecurity: enableGitlabSecurity ?? false,
    gitlabSecurityFile: gitlabSecurityFile ?? DEFAULT_GITLAB_SECURITY_FILE,
  })
}
