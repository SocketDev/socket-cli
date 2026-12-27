import { reportLink, reportUrl } from './report-url.mts'
import { failMsgWithBadge } from '../../utils/fail-msg-with-badge.mts'
import { logger } from '../../utils/logger.mts'
import { serializeResultJson } from '../../utils/serialize-result-json.mts'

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
  logger.log(`Scan ID: ${scanId}\n`)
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
    logger.log(`- ${key}:`, value)
  }
  const url = reportUrl(result.data.html_report_url)
  if (url && (!result.data.id || result.data.id === scanId)) {
    const link = outputKind === 'markdown' ? reportLink(url, url) : url
    logger.log(`\nYou can view this report at: ${link}\n`)
  }
}
