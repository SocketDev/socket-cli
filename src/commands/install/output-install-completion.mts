import { failMsgWithBadge } from '../../utils/fail-msg-with-badge.mts'
import { logger } from '../../utils/logger.mts'

import type { setupTabCompletion } from './setup-tab-completion.mts'

export async function outputInstallCompletion(
  result: Awaited<ReturnType<typeof setupTabCompletion>>,
) {
  if (!result.ok) {
    process.exitCode = result.code ?? 1
    logger.fail(failMsgWithBadge(result.message, result.cause))
    return
  }

  const { bashrcLoader, dropIn, loadCommand } = result.data
  if (bashrcLoader) {
    logger.log('Your ~/.bashrc loads Socket completion in new shells.')
  } else if (dropIn) {
    logger.log('Bash Completion loads this file when you press Tab.')
  }
  logger.log('Run this in Bash to load completion now:')
  logger.log(loadCommand)
}
