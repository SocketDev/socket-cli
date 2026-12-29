import fs from 'node:fs'
import util from 'node:util'

import colors from 'yoctocolors-cjs'

import { writeArtifactFiles } from './companion-artifacts.mts'
import {
  type DiffReportContext,
  availableDiffAlerts,
  mapDiffScanToReport,
} from './diff-report.mts'
import { createDiffScanSarif } from './diff-sarif.mts'
import {
  getDiffScanBlocking,
  getMissingDiffFields,
} from './diff-scan-verdict.mts'
import { dispatchScanNotifications } from './notifications/dispatch.mts'
import { createDiffNotificationReport } from './notifications/report.mts'
import { reportLink, reportUrl } from './report-url.mts'
import { setCiExitCode } from '../../utils/ci-exit-code.mts'
import { failMsgWithBadge } from '../../utils/fail-msg-with-badge.mts'
import { logger } from '../../utils/logger.mts'
import { serializeResultJson } from '../../utils/serialize-result-json.mts'
import { fileLink } from '../../utils/terminal-link.mts'

import type { DiffScanData } from './fetch-diff-scan.mts'
import type { CResult, OutputKind } from '../../types.mts'

export async function outputDiffScan(
  result: CResult<DiffScanData>,
  {
    depth,
    diffReportContext = {},
    file,
    includeSarifAlert,
    notificationContext,
    outputKind,
    sarif = false,
    strictBlocking,
  }: {
    depth: number
    file: string
    outputKind: OutputKind
    strictBlocking: boolean
    notificationContext?:
      | { repository?: string | undefined; branch?: string | undefined }
      | undefined
    sarif?: boolean | undefined
    includeSarifAlert?: Parameters<typeof createDiffScanSarif>[3]
    diffReportContext?: DiffReportContext | undefined
  },
): Promise<ReturnType<typeof mapDiffScanToReport> | undefined> {
  const writeJson =
    outputKind === 'json' || (outputKind !== 'markdown' && !!file)
  if (!result.ok) {
    setCiExitCode('api', result.code ?? 1)
    if (writeJson && !sarif) {
      const report = mapDiffScanToReport(result, diffReportContext)
      await handleJson(report, file)
      return report
    } else if (outputKind === 'json') {
      logger.log(serializeResultJson(result))
    } else {
      logger.fail(failMsgWithBadge(result.message, result.cause))
    }
    return
  }

  const diffScan = result.data?.diff_scan
  const incomplete = getMissingDiffFields(diffScan, result.data?.incomplete)
  if (incomplete.length) {
    setCiExitCode('infrastructure', 3)
  } else if (getDiffScanBlocking(diffScan, strictBlocking)) {
    setCiExitCode('blocking')
  }

  if (sarif) {
    const report = createDiffScanSarif(
      diffScan,
      strictBlocking,
      incomplete,
      includeSarifAlert,
    )
    const json = `${JSON.stringify(report, null, 2)}\n`
    if (file && file !== '-') {
      try {
        if (includeSarifAlert) {
          await writeArtifactFiles([{ path: file, content: json }])
        } else {
          await fs.promises.writeFile(file, json)
        }
        logger.success(`SARIF report written to \`${fileLink(file)}\``)
      } catch (error) {
        setCiExitCode('infrastructure', 3)
        logger.fail(`Writing SARIF to \`${file}\` failed...`)
        logger.error(error)
      }
    } else {
      logger.log(json)
    }
    return
  }

  if (incomplete.length) {
    logger.fail(`Incomplete scan comparison: ${incomplete.join(', ')}`)
  }

  if (writeJson || notificationContext) {
    const payload = mapDiffScanToReport(result, {
      ...diffReportContext,
      strictBlocking,
    })
    if (notificationContext) {
      await dispatchScanNotifications(
        createDiffNotificationReport(
          payload.comparison_status === 'incomplete'
            ? {
                ...payload,
                new_alerts: availableDiffAlerts(diffScan, strictBlocking),
              }
            : payload,
          {
            ...notificationContext,
            decision: payload.decision,
          },
        ),
      )
    }
    if (writeJson) {
      await handleJson(payload, file)
      return payload
    }
  }

  const dashboardUrl = reportUrl(diffScan?.html_url)
  const dashboardMessage = dashboardUrl
    ? `\n View this diff scan in the Socket dashboard: ${colors.cyan(dashboardUrl)}`
    : ''

  if (outputKind === 'markdown') {
    if (!incomplete.length) {
      await handleMarkdown(result.data, file)
    }
    return
  }

  // In this case neither the --json nor the --file flag was passed
  // Dump the JSON to CLI and let NodeJS deal with truncation

  logger.log('Diff scan result:')
  logger.log(
    util.inspect(result.data, {
      showHidden: false,
      depth: depth > 0 ? depth : null,
      colors: true,
      maxArrayLength: null,
    }),
  )
  logger.info(
    `\n 📝 To display the detailed report in the terminal, use the --json flag. For a friendlier report, use the --markdown flag.\n`,
  )
  logger.info(dashboardMessage)
}

async function handleJson(
  report: ReturnType<typeof mapDiffScanToReport>,
  file: string,
): Promise<void> {
  const json = serializeResultJson(report)
  if (file && file !== '-') {
    try {
      await fs.promises.writeFile(file, json)
      logger.success(`Data successfully written to \`${fileLink(file)}\``)
    } catch (error) {
      setCiExitCode('infrastructure')
      logger.fail(`Writing to \`${file}\` failed...`)
      logger.error(error)
    }
    return
  }
  logger.log(json)
}

async function handleMarkdown(data: DiffScanData, file: string) {
  const lines: string[] = []
  const diffScan = data.diff_scan
  const beforeScan = diffScan.before_full_scan
  const afterScan = diffScan.after_full_scan

  lines.push('# Scan diff result')
  lines.push('')
  lines.push('This Socket.dev report shows the changes between two scans:')
  for (const scan of [beforeScan, afterScan]) {
    lines.push(`- ${reportLink(scan.id, scan.html_url)}`)
  }
  lines.push('')
  if (reportUrl(diffScan.html_url)) {
    lines.push(
      `You can ${reportLink('view this report in your dashboard', diffScan.html_url)}`,
    )
    lines.push('')
  }
  lines.push('## Changes')
  lines.push('')
  lines.push(`- Added packages: ${diffScan.artifacts.added.length}`)

  if (diffScan.artifacts.added.length > 0) {
    diffScan.artifacts.added
      .slice(0, 10)
      .forEach((artifact: (typeof diffScan.artifacts.added)[number]) => {
        lines.push(`  - ${artifact.type} ${artifact.name}@${artifact.version}`)
      })
    if (diffScan.artifacts.added.length > 10) {
      lines.push(`  ... and ${diffScan.artifacts.added.length - 10} more`)
    }
  }

  lines.push(`- Removed packages: ${diffScan.artifacts.removed.length}`)
  if (diffScan.artifacts.removed.length > 0) {
    diffScan.artifacts.removed
      .slice(0, 10)
      .forEach((artifact: (typeof diffScan.artifacts.removed)[number]) => {
        lines.push(`  - ${artifact.type} ${artifact.name}@${artifact.version}`)
      })
    if (diffScan.artifacts.removed.length > 10) {
      lines.push(`  ... and ${diffScan.artifacts.removed.length - 10} more`)
    }
  }

  lines.push(`- Replaced packages: ${diffScan.artifacts.replaced.length}`)
  if (diffScan.artifacts.replaced.length > 0) {
    diffScan.artifacts.replaced
      .slice(0, 10)
      .forEach((artifact: (typeof diffScan.artifacts.replaced)[number]) => {
        lines.push(`  - ${artifact.type} ${artifact.name}@${artifact.version}`)
      })
    if (diffScan.artifacts.replaced.length > 10) {
      lines.push(`  ... and ${diffScan.artifacts.replaced.length - 10} more`)
    }
  }

  lines.push(`- Updated packages: ${diffScan.artifacts.updated.length}`)
  if (diffScan.artifacts.updated.length > 0) {
    diffScan.artifacts.updated
      .slice(0, 10)
      .forEach((artifact: (typeof diffScan.artifacts.updated)[number]) => {
        lines.push(`  - ${artifact.type} ${artifact.name}@${artifact.version}`)
      })
    if (diffScan.artifacts.updated.length > 10) {
      lines.push(`  ... and ${diffScan.artifacts.updated.length - 10} more`)
    }
  }

  const unchanged = diffScan.artifacts.unchanged ?? []
  lines.push(`- Unchanged packages: ${unchanged.length}`)
  if (unchanged.length > 0) {
    const firstUpToTen = unchanged.slice(0, 10)
    for (const artifact of firstUpToTen) {
      lines.push(`  - ${artifact.type} ${artifact.name}@${artifact.version}`)
    }
    if (unchanged.length > 10) {
      lines.push(`  ... and ${unchanged.length - 10} more`)
    }
  }

  lines.push('')
  lines.push(`## Scan ${beforeScan.id}`)
  lines.push('')
  lines.push(
    'This Scan was considered to be the "base" / "from" / "before" Scan.',
  )
  lines.push('')
  for (const { 0: key, 1: value } of Object.entries(beforeScan)) {
    if (key === 'pull_request' && !value) {
      continue
    }
    if (!['id', 'organization_id', 'repository_id', 'html_url'].includes(key)) {
      lines.push(
        `- ${key === 'repository_slug' ? 'repo' : key === 'organization_slug' ? 'org' : key}: ${value}`,
      )
    }
  }

  lines.push('')
  lines.push(`## Scan ${afterScan.id}`)
  lines.push('')
  lines.push('This Scan was considered to be the "head" / "to" / "after" Scan.')
  lines.push('')
  for (const { 0: key, 1: value } of Object.entries(afterScan)) {
    if (key === 'pull_request' && !value) {
      continue
    }
    if (!['id', 'organization_id', 'repository_id', 'html_url'].includes(key)) {
      lines.push(
        `- ${key === 'repository_slug' ? 'repo' : key === 'organization_slug' ? 'org' : key}: ${value}`,
      )
    }
  }

  lines.push('')
  const content = lines.join('\n')
  if (file && file !== '-') {
    try {
      await fs.promises.writeFile(file, content)
    } catch (e) {
      setCiExitCode('infrastructure', 3)
      logger.fail(`Writing Markdown to \`${file}\` failed.`)
      logger.error(e)
    }
  } else {
    for (const line of lines) {
      logger.log(line)
    }
  }
}
