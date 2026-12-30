import { failMsgWithBadge } from '../../utils/fail-msg-with-badge.mts'
import { logger } from '../../utils/logger.mts'
import { serializeResultJson } from '../../utils/serialize-result-json.mts'
import { sanitizeTerminalText } from '../../utils/strings.mts'

import type { CResult, OutputKind } from '../../types.mts'
import type { FullScanResult } from '@socketsecurity/sdk'

export async function outputScanMetadata(
  result: CResult<FullScanResult['data']>,
  scanId: string,
  outputKind: OutputKind,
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

  if (outputKind === 'markdown') {
    logger.log('# Scan meta data\n')
  }
  logger.log(`Scan ID: ${sanitizeTerminalText(scanId)}\n`)
  for (const { 0: key, 1: value } of Object.entries(result.data)) {
    if (
      [
        'id',
        'updated_at',
        'organization_id',
        'repository_id',
        'commit_hash',
        'html_report_url',
      ].includes(key)
    ) {
      continue
    }
    logger.log(
      `- ${sanitizeTerminalText(key)}:`,
      typeof value === 'string' ? sanitizeTerminalText(value) : value,
    )
  }
  const url = sanitizeTerminalText(result.data.html_report_url ?? '')
  if (outputKind === 'markdown') {
    logger.log(`\nYou can view this report at: [${url}](${url})\n`)
  } else {
    logger.log(`\nYou can view this report at: ${url}\n`)
  }
}
