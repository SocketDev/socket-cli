import fs from 'node:fs'
import util from 'node:util'

import colors from 'yoctocolors-cjs'

import { writeArtifactFiles } from './companion-artifacts.mts'
import { createDiffScanSarif } from './diff-sarif.mts'
import {
  getDiffScanBlocking,
  getMissingDiffFields,
} from './diff-scan-verdict.mts'
import { dispatchScanNotifications } from './notifications/dispatch.mts'
import { createDiffNotificationReport } from './notifications/report.mts'
import {
  type PythonDiffJsonContext,
  availableDiffAlerts,
  mapDiffScanToPythonJson,
} from './python-diff-json.mts'
import constants from '../../constants.mts'
import { setCiExitCode } from '../../utils/ci-exit-code.mts'
import { failMsgWithBadge } from '../../utils/fail-msg-with-badge.mts'
import { logger } from '../../utils/logger.mts'
import { serializeResultJson } from '../../utils/serialize-result-json.mts'
import { sanitizeTerminalText } from '../../utils/strings.mts'
import { fileLink } from '../../utils/terminal-link.mts'

import type { DiffScanData } from './fetch-diff-scan.mts'
import type { CResult, OutputKind } from '../../types.mts'

export async function outputDiffScan(
  result: CResult<DiffScanData>,
  {
    depth,
    file,
    includeSarifAlert,
    notificationContext,
    outputKind,
    pythonJsonContext = {},
    pythonJsonFormat = false,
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
    pythonJsonFormat?: boolean | undefined
    sarif?: boolean | undefined
    includeSarifAlert?: Parameters<typeof createDiffScanSarif>[3]
    pythonJsonContext?: PythonDiffJsonContext | undefined
  },
): Promise<void> {
  if (!result.ok) {
    setCiExitCode('api', result.code ?? 1)
    if (pythonJsonFormat) {
      await handlePythonJson(
        mapDiffScanToPythonJson(result, pythonJsonContext),
        file,
      )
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

  if (pythonJsonFormat || notificationContext) {
    const payload = mapDiffScanToPythonJson(result, {
      ...pythonJsonContext,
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
    if (pythonJsonFormat) {
      await handlePythonJson(payload, file)
      return
    }
  }

  if (incomplete.length) {
    logger.fail(
      sanitizeTerminalText(
        `Incomplete scan comparison: ${incomplete.join(', ')}`,
      ),
    )
  }

  const dashboardUrl = diffScan?.html_url
  const dashboardMessage = dashboardUrl
    ? `\n View this diff scan in the Socket dashboard: ${colors.cyan(sanitizeTerminalText(dashboardUrl))}`
    : ''

  // When forcing json, or dumping to file, serialize to string such that it
  // won't get truncated. The only way to dump the full raw JSON to stdout is
  // to use `--json --file -` (the dash is a standard notation for stdout)
  if (outputKind === 'json' || file) {
    await handleJson(result, file, dashboardMessage)
    return
  }

  if (outputKind === 'markdown') {
    if (!incomplete.length) {
      await handleMarkdown(result.data)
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

async function handlePythonJson(
  payload: ReturnType<typeof mapDiffScanToPythonJson>,
  file: string,
): Promise<void> {
  const json = `${JSON.stringify(payload, null, 2)}\n`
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

async function handleJson(
  data: CResult<DiffScanData>,
  file: string,
  dashboardMessage: string,
) {
  const json = serializeResultJson(data)

  if (file && file !== '-') {
    logger.log(`Writing json to \`${file}\``)
    fs.writeFile(file, json, err => {
      if (err) {
        logger.fail(`Writing to \`${file}\` failed...`)
        logger.error(err)
      } else {
        logger.success(`Data successfully written to \`${fileLink(file)}\``)
      }
      logger.error(dashboardMessage)
    })
  } else {
    // only .log goes to stdout
    logger.info(`\n Diff scan result: \n`)
    logger.log(json)
    logger.info(dashboardMessage)
  }
}

async function handleMarkdown(data: DiffScanData) {
  const SOCKET_SBOM_URL_PREFIX = `${constants.SOCKET_WEBSITE_URL}/dashboard/org/SocketDev/sbom/`
  const diffScan = data.diff_scan
  const beforeScan = diffScan.before_full_scan
  const afterScan = diffScan.after_full_scan
  const beforeId = sanitizeTerminalText(beforeScan.id)
  const afterId = sanitizeTerminalText(afterScan.id)

  logger.log('# Scan diff result')
  logger.log('')
  logger.log('This Socket.dev report shows the changes between two scans:')
  logger.log(`- [${beforeId}](${SOCKET_SBOM_URL_PREFIX}${beforeId})`)
  logger.log(`- [${afterId}](${SOCKET_SBOM_URL_PREFIX}${afterId})`)
  logger.log('')
  if (diffScan.html_url) {
    logger.log(
      `You can [view this report in your dashboard](${sanitizeTerminalText(diffScan.html_url)})`,
    )
    logger.log('')
  }
  logger.log('## Changes')
  logger.log('')
  logger.log(`- Added packages: ${diffScan.artifacts.added.length}`)

  if (diffScan.artifacts.added.length > 0) {
    diffScan.artifacts.added
      .slice(0, 10)
      .forEach((artifact: (typeof diffScan.artifacts.added)[number]) => {
        logger.log(
          `  - ${sanitizeTerminalText(`${artifact.type} ${artifact.name}@${artifact.version}`)}`,
        )
      })
    if (diffScan.artifacts.added.length > 10) {
      logger.log(`  ... and ${diffScan.artifacts.added.length - 10} more`)
    }
  }

  logger.log(`- Removed packages: ${diffScan.artifacts.removed.length}`)
  if (diffScan.artifacts.removed.length > 0) {
    diffScan.artifacts.removed
      .slice(0, 10)
      .forEach((artifact: (typeof diffScan.artifacts.removed)[number]) => {
        logger.log(
          `  - ${sanitizeTerminalText(`${artifact.type} ${artifact.name}@${artifact.version}`)}`,
        )
      })
    if (diffScan.artifacts.removed.length > 10) {
      logger.log(`  ... and ${diffScan.artifacts.removed.length - 10} more`)
    }
  }

  logger.log(`- Replaced packages: ${diffScan.artifacts.replaced.length}`)
  if (diffScan.artifacts.replaced.length > 0) {
    diffScan.artifacts.replaced
      .slice(0, 10)
      .forEach((artifact: (typeof diffScan.artifacts.replaced)[number]) => {
        logger.log(
          `  - ${sanitizeTerminalText(`${artifact.type} ${artifact.name}@${artifact.version}`)}`,
        )
      })
    if (diffScan.artifacts.replaced.length > 10) {
      logger.log(`  ... and ${diffScan.artifacts.replaced.length - 10} more`)
    }
  }

  logger.log(`- Updated packages: ${diffScan.artifacts.updated.length}`)
  if (diffScan.artifacts.updated.length > 0) {
    diffScan.artifacts.updated
      .slice(0, 10)
      .forEach((artifact: (typeof diffScan.artifacts.updated)[number]) => {
        logger.log(
          `  - ${sanitizeTerminalText(`${artifact.type} ${artifact.name}@${artifact.version}`)}`,
        )
      })
    if (diffScan.artifacts.updated.length > 10) {
      logger.log(`  ... and ${diffScan.artifacts.updated.length - 10} more`)
    }
  }

  const unchanged = diffScan.artifacts.unchanged ?? []
  logger.log(`- Unchanged packages: ${unchanged.length}`)
  if (unchanged.length > 0) {
    const firstUpToTen = unchanged.slice(0, 10)
    for (const artifact of firstUpToTen) {
      logger.log(
        `  - ${sanitizeTerminalText(`${artifact.type} ${artifact.name}@${artifact.version}`)}`,
      )
    }
    if (unchanged.length > 10) {
      logger.log(`  ... and ${unchanged.length - 10} more`)
    }
  }

  logger.log('')
  logger.log(`## Scan ${beforeId}`)
  logger.log('')
  logger.log(
    'This Scan was considered to be the "base" / "from" / "before" Scan.',
  )
  logger.log('')
  for (const { 0: key, 1: value } of Object.entries(beforeScan)) {
    if (key === 'pull_request' && !value) {
      continue
    }
    if (!['id', 'organization_id', 'repository_id'].includes(key)) {
      logger.group(
        sanitizeTerminalText(
          `- ${key === 'repository_slug' ? 'repo' : key === 'organization_slug' ? 'org' : key}: ${value}`,
        ),
      )
      logger.groupEnd()
    }
  }

  logger.log('')
  logger.log(`## Scan ${afterId}`)
  logger.log('')
  logger.log('This Scan was considered to be the "head" / "to" / "after" Scan.')
  logger.log('')
  for (const { 0: key, 1: value } of Object.entries(afterScan)) {
    if (key === 'pull_request' && !value) {
      continue
    }
    if (!['id', 'organization_id', 'repository_id'].includes(key)) {
      logger.group(
        sanitizeTerminalText(
          `- ${key === 'repository_slug' ? 'repo' : key === 'organization_slug' ? 'org' : key}: ${value}`,
        ),
      )
      logger.groupEnd()
    }
  }

  logger.log('')
}
