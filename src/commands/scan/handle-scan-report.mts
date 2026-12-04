import { fetchScanData } from './fetch-report-data.mts'
import { outputScanReport } from './output-scan-report.mts'

import type { NotificationMetadata } from './notifications/report.mts'
import type { FOLD_SETTING, REPORT_LEVEL } from './types.mts'
import type { OutputKind } from '../../types.mts'

export type HandleScanReportConfig = {
  orgSlug: string
  notificationContext?: NotificationMetadata | undefined
  scanId: string
  includeLicensePolicy: boolean
  outputKind: OutputKind
  filepath: string
  fold: FOLD_SETTING
  reportLevel: REPORT_LEVEL
  short: boolean
  enableGitlabSecurity?: boolean
  gitlabSecurityFile?: string
}

export async function handleScanReport({
  enableGitlabSecurity,
  filepath,
  fold,
  gitlabSecurityFile,
  includeLicensePolicy,
  notificationContext,
  orgSlug,
  outputKind,
  reportLevel,
  scanId,
  short,
}: HandleScanReportConfig): Promise<void> {
  const scanDataCResult = await fetchScanData(orgSlug, scanId, {
    includeLicensePolicy,
  })

  await outputScanReport(scanDataCResult, {
    filepath,
    fold,
    scanId: scanId,
    includeLicensePolicy,
    orgSlug,
    outputKind,
    reportLevel,
    short,
    notificationContext,
    enableGitlabSecurity: enableGitlabSecurity ?? false,
    gitlabSecurityFile:
      gitlabSecurityFile ?? 'gl-dependency-scanning-report.json',
  })
}
