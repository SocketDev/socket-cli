import fs from 'node:fs/promises'

import constants from '../../constants.mts'
import { failCommand } from '../../utils/fail-command.mts'
import { failMsgWithBadge } from '../../utils/fail-msg-with-badge.mts'
import { logger } from '../../utils/logger.mts'
import { mdTable } from '../../utils/markdown.mts'
import { serializeResultJson } from '../../utils/serialize-result-json.mts'
import { sanitizeTerminalText } from '../../utils/strings.mts'
import { fileLink } from '../../utils/terminal-link.mts'

import type { CResult, OutputKind } from '../../types.mts'
import type { SocketArtifact } from '../../utils/alert/artifact.mts'

export async function outputScanView(
  result: CResult<SocketArtifact[]>,
  orgSlug: string,
  scanId: string,
  filePath: string,
  outputKind: OutputKind,
): Promise<void> {
  if (!result.ok) {
    process.exitCode = result.code || 1
    if (outputKind === 'json') {
      logger.log(serializeResultJson(result))
      return
    }
    logger.fail(failMsgWithBadge(result.message, result.cause))
    return
  }

  if (
    outputKind === 'json' ||
    (outputKind === 'text' && filePath && filePath.endsWith('.json'))
  ) {
    const json = serializeResultJson(result)

    if (filePath && filePath !== '-') {
      logger.info('Writing json results to', sanitizeTerminalText(filePath))
      try {
        await fs.writeFile(filePath, json, 'utf8')
        logger.info(`Data successfully written to ${fileLink(filePath)}`)
      } catch (e) {
        failCommand(
          'Could not save the JSON file. Check the path and try again.',
        )
        logger.error(e)
        logger.log(
          serializeResultJson({
            ok: false,
            message: 'File Write Failure',
            cause: 'Failed to write json to disk',
          }),
        )
      }
      return
    }

    logger.log(json)
    return
  }

  const display = result.data.map(art => {
    const author = Array.isArray(art.author)
      ? `${art.author[0]}${art.author.length > 1 ? ' et.al.' : ''}`
      : art.author
    return {
      type: art.type,
      name: art.name,
      version: art.version,
      author,
      score: JSON.stringify(art.score),
    }
  })

  const md = mdTable<any>(display, [
    'type',
    'version',
    'name',
    'author',
    'score',
  ])

  const report =
    `
# Scan Details

These are the artifacts and their scores found.

Scan ID: ${sanitizeTerminalText(scanId)}

${md}

View this report at: ${constants.SOCKET_WEBSITE_URL}/dashboard/org/${sanitizeTerminalText(orgSlug)}/sbom/${sanitizeTerminalText(scanId)}
  `.trim() + '\n'

  if (filePath && filePath !== '-') {
    try {
      await fs.writeFile(filePath, report, 'utf8')
      logger.log(`Data successfully written to ${fileLink(filePath)}`)
    } catch (e) {
      failCommand(
        'Could not save the Markdown file. Check the path and try again.',
      )
      logger.error(e)
    }
  } else {
    logger.log(report)
  }
}
