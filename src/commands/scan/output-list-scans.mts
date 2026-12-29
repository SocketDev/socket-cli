// @ts-ignore
import chalkTable from 'chalk-table'
import colors from 'yoctocolors-cjs'

import { reportUrl } from './report-url.mts'
import { failMsgWithBadge } from '../../utils/fail-msg-with-badge.mts'
import { logger } from '../../utils/logger.mts'
import { serializeResultJson } from '../../utils/serialize-result-json.mts'

import type { CResult, OutputKind } from '../../types.mts'
import type { FullScanListResult } from '@socketsecurity/sdk'

export async function outputListScans(
  result: CResult<FullScanListResult['data']>,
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

  const options = {
    columns: [
      { field: 'id', name: colors.magenta('ID') },
      { field: 'report_url', name: colors.magenta('Scan URL') },
      { field: 'repo', name: colors.magenta('Repo') },
      { field: 'branch', name: colors.magenta('Branch') },
      { field: 'created_at', name: colors.magenta('Created at') },
    ],
  }

  const formattedResults = result.data.results.map(
    (d: FullScanListResult['data']['results'][number]) => {
      const url = reportUrl(d.html_report_url)
      return {
        id: d.id,
        report_url: url ? colors.underline(url) : '',
        created_at: d.created_at
          ? new Date(d.created_at).toLocaleDateString('en-us', {
              year: 'numeric',
              month: 'numeric',
              day: 'numeric',
            })
          : '',
        repo: d.repo,
        branch: d.branch,
      }
    },
  )

  logger.log(chalkTable(options, formattedResults))
}
