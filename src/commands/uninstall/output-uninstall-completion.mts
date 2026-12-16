import { failMsgWithBadge } from '../../utils/fail-msg-with-badge.mts'
import { logger } from '../../utils/logger.mts'

import type { CResult } from '../../types.mts'

export async function outputUninstallCompletion(
  result: CResult<{ action: string; left: string[] }>,
  targetName: string,
) {
  if (!result.ok) {
    process.exitCode = result.code ?? 1

    logger.fail(failMsgWithBadge(result.message, result.cause))
    return
  }

  logger.log(result.message)
  if (result.data.action === 'removed') {
    logger.log('Run this in Bash to clear completion from this shell:')
    logger.log(`  complete -r ${targetName}`)
  }
  if (result.data.left.length) {
    logger.log('Other Socket completion entries in ~/.bashrc:')
    for (const name of result.data.left) {
      logger.log(`  ${name}`)
    }
  }
}
