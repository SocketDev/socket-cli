import { isSeaBuild } from '../../build-target.mts'
import { failMsgWithBadge } from '../../utils/fail-msg-with-badge.mts'
import { logger } from '../../utils/logger.mts'
import { serializeResultJson } from '../../utils/serialize-result-json.mts'
import { pluralize } from '../../utils/words.mts'

import type { OptimizationPlan } from './apply-optimization.mts'
import type { CResult, OutputKind } from '../../types.mts'

export async function outputOptimizeResult(
  result: CResult<{
    changes?: OptimizationPlan['changes']
    addedCount: number
    updatedCount: number
    pkgJsonChanged: boolean
    updatedInWorkspaces: number
    addedInWorkspaces: number
  }>,
  outputKind: OutputKind,
) {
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

  const data = result.data

  if (data.changes) {
    if (!data.changes.length) {
      logger.log('No changes planned.')
    }
    for (const change of data.changes) {
      logger.log(
        `${change.path} (${change.field}.${change.selector}): ${change.before ?? '(unset)'} → ${change.after ?? '(unset)'} (${change.reason})`,
      )
    }
    return
  }

  if (data.updatedCount > 0) {
    logger?.log(
      `${createActionMessage('Updated', data.updatedCount, data.updatedInWorkspaces)}${data.addedCount ? '.' : '🚀'}`,
    )
  }
  if (data.addedCount > 0) {
    logger?.log(
      `${createActionMessage('Added', data.addedCount, data.addedInWorkspaces)} 🚀`,
    )
  }
  if (isSeaBuild() && (data.addedCount || data.updatedCount)) {
    logger.log(
      'Commit .socket/vendor/optimize/ with the changed dependency files. Run your package manager to install the replacements.',
    )
  } else if (!data.pkgJsonChanged) {
    logger?.log('Scan complete. No Socket.dev optimized overrides applied.')
  }

  logger.log('')
  logger.success('Finished!')
  logger.log('')
}

function createActionMessage(
  verb: string,
  overrideCount: number,
  workspaceCount: number,
): string {
  return `${verb} ${overrideCount} Socket.dev optimized ${pluralize('override', overrideCount)}${workspaceCount ? ` in ${workspaceCount} ${pluralize('workspace', workspaceCount)}` : ''}`
}
