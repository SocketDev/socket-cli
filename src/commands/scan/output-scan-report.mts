import fs from 'node:fs/promises'
import path from 'node:path'

import {
  fetchCycloneDxExport,
  writeArtifactFiles,
} from './companion-artifacts.mts'
import { generateReport } from './generate-report.mts'
import { createGitLabDependencyReport } from './gitlab-dependency-report.mts'
import { dispatchScanNotifications } from './notifications/dispatch.mts'
import { createScanNotificationReport } from './notifications/report.mts'
import { createPythonDiffJsonFailure } from './python-diff-json.mts'
import { DEFAULT_GITLAB_SECURITY_FILE } from './report-flags.mts'
import constants, {
  EXT_JSON,
  FOLD_SETTING_NONE,
  OUTPUT_JSON,
  OUTPUT_TEXT,
  REPORT_LEVEL_DEFER,
} from '../../constants.mts'
import { joinAnd } from '../../utils/arrays.mts'
import {
  hasCiExitCodePolicy,
  setCiExitCode,
} from '../../utils/ci-exit-code.mts'
import { failMsgWithBadge } from '../../utils/fail-msg-with-badge.mts'
import { logger } from '../../utils/logger.mts'
import { mapToObject } from '../../utils/map-to-object.mts'
import { mdTable } from '../../utils/markdown.mts'
import { serializeResultJson } from '../../utils/serialize-result-json.mts'
import { reportUrl as sanitizeReportUrl } from './report-url.mts'
import { walkNestedMap } from '../../utils/walk-nested-map.mts'
import { pluralize } from '../../utils/words.mts'
import {
  saveCiReport,
  writeCiGitLabReport,
  writeFullScanFailure,
} from '../ci/report-files.mts'

import type { CompanionPaths } from './companion-artifacts.mts'
import type { ReportLeafNode, ScanReport } from './generate-report.mts'
import type { NotificationMetadata } from './notifications/report.mts'
import type { PythonDiffJsonContext } from './python-diff-json.mts'
import type { FOLD_SETTING, REPORT_LEVEL } from './types.mts'
import type { CResult, OutputKind } from '../../types.mts'
import type { SocketArtifact } from '../../utils/alert/artifact.mts'

export type OutputScanReportConfig = {
  companionPaths?: CompanionPaths | undefined
  incompleteDiffContext?: PythonDiffJsonContext | undefined
  orgSlug: string
  scanId: string
  scanUrl?: string | null | undefined
  includeLicensePolicy: boolean
  outputKind: OutputKind
  filepath: string
  fold: FOLD_SETTING
  reportLevel: REPORT_LEVEL
  reportOnly?: boolean | undefined
  short: boolean
  notificationContext?: NotificationMetadata | undefined
  enableGitlabSecurity?: boolean
  gitlabSecurityFile?: string
}

export type ReportAlertRow = {
  alertType: string
  manifest: string
  packageName: string
  packageVersion: string
  policy: string
  url: string
}

export function flattenReportAlerts(report: ScanReport): ReportAlertRow[] {
  return Array.from(walkNestedMap(report.alerts)).map(
    ({ keys, value }: { keys: string[]; value: ReportLeafNode }) => {
      const { manifest, policy, type, url } = value
      return {
        alertType: type,
        manifest: joinAnd(manifest),
        packageName: keys[1] || '<unknown>',
        // The third map key is the package version shown in report output.
        packageVersion: keys[2] || '<unknown>',
        policy,
        url,
      }
    },
  )
}

export function formatAlertTable(rows: ReportAlertRow[]): string[] {
  const headers = [
    'POLICY',
    'ALERT TYPE',
    'PACKAGE',
    'VERSION',
    'MANIFEST FILE',
  ]
  const cells = rows.map(row => [
    row.policy,
    row.alertType,
    row.packageName,
    row.packageVersion,
    row.manifest,
  ])
  const widths = headers.map(header => header.length)
  for (const cell of cells) {
    for (let i = 0, { length } = cell; i < length; i += 1) {
      widths[i] = Math.max(widths[i] ?? 0, cell[i]?.length ?? 0)
    }
  }
  const toRow = (values: string[]) =>
    `  ${values
      .map((value, i) => value.padEnd(widths[i] ?? 0))
      .join('  ')
      .trimEnd()}`

  const out = [toRow(headers), toRow(widths.map(width => '-'.repeat(width)))]
  for (let i = 0, { length } = cells; i < length; i += 1) {
    out.push(toRow(cells[i]!))
    const { url } = rows[i]!
    if (url) {
      out.push(`    ${url}`)
    }
  }
  return out
}

export function formatLabelledPairs(pairs: Array<[string, string]>): string[] {
  const width = Math.max(...pairs.map(pair => pair[0].length))
  return pairs.map(
    ([label, value]) => `  ${`${label}:`.padEnd(width + 1)}  ${value}`,
  )
}

export type FullScanReportOutcome = {
  blocking: boolean
  reportUrl: string | null
}

export async function outputScanReport(
  result: CResult<{
    scan: SocketArtifact[]
  }>,
  {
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
    reportOnly = false,
    scanId,
    scanUrl,
    short,
  }: OutputScanReportConfig,
): Promise<FullScanReportOutcome | undefined> {
  // A standalone report has an ID only. A new scan supplies its own link.
  const reportUrl =
    scanUrl === undefined
      ? `${constants.SOCKET_WEBSITE_URL}/dashboard/org/${encodeURIComponent(orgSlug)}/sbom/${encodeURIComponent(scanId)}`
      : sanitizeReportUrl(scanUrl)

  async function saveScanIdArtifacts() {
    if (companionPaths?.reportLinkFile && reportUrl) {
      const link = {
        path: companionPaths.reportLinkFile,
        content: `${reportUrl}\n`,
      }
      await saveCiReport(() => writeArtifactFiles([link]))
    }
    if (companionPaths?.sbomFile) {
      const path = companionPaths.sbomFile
      await saveCiReport(async () => {
        const sbom = await fetchCycloneDxExport(orgSlug, scanId)
        await writeArtifactFiles([
          { path, content: `${JSON.stringify(sbom, null, 2)}\n` },
        ])
      })
    }
  }

  if (!result.ok) {
    setCiExitCode('api', result.code ?? 1)
    await writeFullScanFailure(companionPaths, result)
    await saveScanIdArtifacts()
    if (outputKind === OUTPUT_JSON) {
      logger.log(
        incompleteDiffContext
          ? JSON.stringify(
              createPythonDiffJsonFailure(
                result.message,
                result.cause,
                incompleteDiffContext,
              ),
              null,
              2,
            )
          : serializeResultJson(result),
      )
      return
    }
    logger.fail(failMsgWithBadge(result.message, result.cause))
    return
  }

  const gitlabOutputPath = gitlabSecurityFile || DEFAULT_GITLAB_SECURITY_FILE
  if (
    enableGitlabSecurity &&
    filepath &&
    filepath !== '-' &&
    path.resolve(filepath) === path.resolve(gitlabOutputPath)
  ) {
    setCiExitCode('infrastructure', 1)
    logger.fail(
      `The Socket scan report and GitLab Dependency Scanning report cannot use the same output path: ${filepath}`,
    )
    return
  }

  if (enableGitlabSecurity && hasCiExitCodePolicy()) {
    await writeCiGitLabReport(gitlabOutputPath, result.data.scan)
  } else if (enableGitlabSecurity) {
    const report = createGitLabDependencyReport(
      result.data.scan,
      constants.ENV.INLINED_SOCKET_CLI_VERSION,
    )
    await fs.mkdir(path.dirname(gitlabOutputPath), { recursive: true })
    await fs.writeFile(gitlabOutputPath, `${JSON.stringify(report, null, 2)}\n`)
    logger.info(
      `GitLab Dependency Scanning report saved to ${gitlabOutputPath}`,
    )
  }

  const scanReport = generateReport(result.data.scan, {
    orgSlug,
    scanId,
    fold,
    reportLevel,
    short,
    spinner: constants.spinner,
  })

  if (!scanReport.ok) {
    // Note: This means generation failed, it does not reflect the healthy state.
    setCiExitCode('infrastructure', scanReport.code ?? 1)
    await writeFullScanFailure(companionPaths, scanReport)
    await saveScanIdArtifacts()

    // If report generation somehow failed then .data should not be set.
    if (outputKind === OUTPUT_JSON) {
      logger.log(
        incompleteDiffContext
          ? JSON.stringify(
              createPythonDiffJsonFailure(
                scanReport.message,
                scanReport.cause,
                incompleteDiffContext,
              ),
              null,
              2,
            )
          : serializeResultJson(scanReport),
      )
      return
    }
    logger.fail(failMsgWithBadge(scanReport.message, scanReport.cause))
    return
  }

  const outcome = {
    blocking: !scanReport.data.healthy,
    reportUrl,
  }

  if (outcome.blocking && !reportOnly) {
    // When report contains healthy: false, process should exit with non-zero code.
    setCiExitCode('blocking')
  }

  const reportData = scanReport.data
  if (companionPaths && 'alerts' in reportData) {
    const { jsonFile, summaryFile } = companionPaths
    await saveCiReport(async () => {
      await writeArtifactFiles([
        ...(jsonFile
          ? [
              {
                path: jsonFile,
                content: toJsonReport(reportData, includeLicensePolicy),
              },
            ]
          : []),
        ...(summaryFile
          ? [
              {
                path: summaryFile,
                content: toPlainTextReport(reportData, includeLicensePolicy),
              },
            ]
          : []),
      ])
    })
  }
  await saveScanIdArtifacts()

  if (notificationContext) {
    await dispatchScanNotifications(
      createScanNotificationReport(result.data.scan, {
        ...notificationContext,
        scanId,
        scanUrl: outcome.reportUrl ?? undefined,
        decision: scanReport.data.healthy ? 'pass' : 'fail',
      }),
    )
  }

  if (incompleteDiffContext) {
    logger.log(
      JSON.stringify(
        createPythonDiffJsonFailure(
          'Scan comparison could not be completed',
          'No reliable PR baseline was available.',
          incompleteDiffContext,
        ),
        null,
        2,
      ),
    )
    return outcome
  }

  // I don't think we emit the default error message with banner for an unhealthy report, do we?
  // if (!scanReport.data.healthy) {
  //   logger.fail(failMsgWithBadge(scanReport.message, scanReport.cause))
  //   return
  // }

  if (
    outputKind === OUTPUT_JSON ||
    (outputKind === OUTPUT_TEXT && filepath && filepath.endsWith(EXT_JSON))
  ) {
    const json = short
      ? serializeResultJson(scanReport)
      : toJsonReport(scanReport.data as ScanReport, includeLicensePolicy)

    if (filepath && filepath !== '-') {
      logger.log('Writing json report to', filepath)
      await fs.writeFile(filepath, json)
      return outcome
    }

    logger.log(json)
    return outcome
  }

  if (outputKind === 'markdown' || (filepath && filepath.endsWith('.md'))) {
    const md = short
      ? `healthy = ${scanReport.data.healthy}`
      : toMarkdownReport(
          // Not short so must be a regular report.
          scanReport.data as ScanReport,
          includeLicensePolicy,
        )

    if (filepath && filepath !== '-') {
      logger.log('Writing markdown report to', filepath)
      await fs.writeFile(filepath, md)
      return outcome
    }

    logger.log(md)
    logger.log('')
    return outcome
  }

  if (short) {
    logger.log(scanReport.data.healthy ? 'OK' : 'ERR')
  } else {
    logger.log(
      toPlainTextReport(scanReport.data as ScanReport, includeLicensePolicy),
    )
  }
  return outcome
}

export function toJsonReport(
  report: ScanReport,
  includeLicensePolicy?: boolean | undefined,
): string {
  const obj = mapToObject(report.alerts)

  const newReport = {
    includeLicensePolicy,
    ...report,
    alerts: obj,
  }

  return serializeResultJson({
    ok: true,
    data: newReport,
  })
}

export function toMarkdownReport(
  report: ScanReport,
  includeLicensePolicy?: boolean | undefined,
): string {
  const reportLevel = report.options.reportLevel

  const alertFolding =
    report.options.fold === FOLD_SETTING_NONE
      ? 'none'
      : `up to ${report.options.fold}`

  const flatData = flattenReportAlerts(report).map(row => ({
    'Alert Type': row.alertType,
    Package: row.packageName,
    Version: row.packageVersion,
    URL: row.url,
    'Manifest file': row.manifest,
    Policy: row.policy,
  }))

  const minPolicyLevel =
    reportLevel === REPORT_LEVEL_DEFER ? 'everything' : reportLevel

  const md =
    `
# Scan Policy Report

This report tells you whether the results of a Socket scan results violate the
security${includeLicensePolicy ? ' or license' : ''} policy set by your organization.

## Health status

${
  report.healthy
    ? `The scan *PASSES* all requirements set by your security${includeLicensePolicy ? ' and license' : ''} policy.`
    : 'The scan *VIOLATES* one or more policies set to the "error" level.'
}

## Settings

Configuration used to generate this report:

- Organization: ${report.orgSlug}
- Scan ID: ${report.scanId}
- Alert folding: ${alertFolding}
- Minimal policy level for alert to be included in report: ${minPolicyLevel}
- Include license alerts: ${includeLicensePolicy ? 'yes' : 'no'}

## Alerts

${
  report.alerts.size
    ? `All the alerts from the scan with a policy set to at least "${reportLevel}".`
    : `The scan contained no alerts with a policy set to at least "${reportLevel}".`
}

${
  !report.alerts.size
    ? ''
    : mdTable(flatData, [
        'Policy',
        'Alert Type',
        'Package',
        'Version',
        'URL',
        'Manifest file',
      ])
}
  `.trim() + '\n'

  return md
}

export function toPlainTextReport(
  report: ScanReport,
  includeLicensePolicy?: boolean | undefined,
): string {
  const { reportLevel } = report.options
  const policyWord = includeLicensePolicy ? 'security and license' : 'security'
  const alertFolding =
    report.options.fold === FOLD_SETTING_NONE
      ? 'none'
      : `up to ${report.options.fold}`
  const minPolicyLevel =
    reportLevel === REPORT_LEVEL_DEFER ? 'everything' : reportLevel

  const lines = [
    'Socket scan policy report',
    '',
    'Health status',
    report.healthy
      ? `  PASSES all requirements set by your ${policyWord} policy.`
      : '  VIOLATES one or more policies set to the "error" level.',
    '',
    'Settings',
    ...formatLabelledPairs([
      ['Organization', report.orgSlug],
      ['Scan ID', report.scanId],
      ['Alert folding', alertFolding],
      ['Minimum policy level', minPolicyLevel],
      ['Include license alerts', includeLicensePolicy ? 'yes' : 'no'],
    ]),
    '',
    'Alerts',
  ]

  const rows = flattenReportAlerts(report)
  if (!rows.length) {
    lines.push(
      `  No alerts with a policy set to at least "${reportLevel}".`,
      '',
    )
    return lines.join('\n')
  }

  lines.push(
    `  ${rows.length} ${pluralize('alert', rows.length)} with a policy set to at least "${reportLevel}".`,
    '',
  )
  for (const line of formatAlertTable(rows)) {
    lines.push(line)
  }
  lines.push('')
  return lines.join('\n')
}
