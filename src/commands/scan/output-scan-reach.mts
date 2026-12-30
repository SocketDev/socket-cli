import path from 'node:path'

import constants from '../../constants.mts'
import {
  extractReachabilityErrors,
  getFullWorkspacePath,
} from '../../utils/coana.mts'
import { failMsgWithBadge } from '../../utils/fail-msg-with-badge.mts'
import { logger } from '../../utils/logger.mts'
import { serializeResultJson } from '../../utils/serialize-result-json.mts'
import { sanitizeTerminalCell } from '../../utils/strings.mts'
import { pluralize } from '../../utils/words.mts'

import type { ReachabilityAnalysisResult } from './perform-reachability-analysis.mts'
import type { CResult, OutputKind } from '../../types.mts'

export async function outputScanReach(
  result: CResult<ReachabilityAnalysisResult>,
  {
    cwd,
    outputKind,
    outputPath,
  }: { cwd: string; outputKind: OutputKind; outputPath: string },
): Promise<void> {
  if (!result.ok) {
    process.exitCode = result.code ?? 1
  }

  if (outputKind === 'json') {
    logger.log(serializeResultJson(result))
    return
  }
  if (!result.ok) {
    logger.fail(failMsgWithBadge(result.message, result.cause))
    return
  }

  const actualOutputPath = outputPath || constants.DOT_SOCKET_DOT_FACTS_JSON

  logger.log('')
  logger.success('Reachability analysis completed successfully!')
  logger.info(
    `Reachability report has been written to: ${sanitizeTerminalCell(actualOutputPath)}`,
  )

  // Warn about individual vulnerabilities where reachability analysis errored.
  // Resolve the report path against the scan `cwd` (not `process.cwd()`):
  // Coana writes the facts file relative to `cwd` and `reachabilityReport`
  // is a `cwd`-relative path, so reading the bare relative path would miss
  // the file whenever `cwd !== process.cwd()` (e.g. `--cwd <dir>`).
  const errors = extractReachabilityErrors(
    path.resolve(cwd, result.data.reachabilityReport),
  )
  if (errors.length) {
    logger.log('')
    logger.warn(
      `Reachability analysis returned ${errors.length} ${pluralize('error', errors.length)} for individual ${pluralize('vulnerability', errors.length)}:`,
    )
    for (const err of errors) {
      const workspace = getFullWorkspacePath(
        err.subprojectPath,
        err.workspacePath,
      )
      const detail = `${err.ghsaId} in ${err.componentName}@${err.componentVersion} (${workspace})`
      logger.warn(`  - ${sanitizeTerminalCell(detail)}`)
    }
  }
}
