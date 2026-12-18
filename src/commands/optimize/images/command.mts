import { lstatSync } from 'node:fs'
import { realpath } from 'node:fs/promises'

import { optimizeImages } from './optimize.mts'
import { csvPath, imageTable, reportText, saveImageCsv } from './report.mts'
import { isSeaBuild } from '../../../build-target.mts'
import constants from '../../../constants.mts'
import { withNativeUi } from '../../../sea/native-ui.mts'
import { logger } from '../../../utils/logger.mts'
import { canUseNativeUi } from '../../../utils/terminal/session.mts'

import type { OutputKind } from '../../../types.mts'

export async function runImageCommand(
  target: string,
  write: boolean,
  csv: string | undefined,
  outputKind: OutputKind,
  showProgress: boolean,
) {
  if (csv && lstatSync(csvPath(csv), { throwIfNoEntry: false })) {
    throw new Error('That file exists. Choose a new CSV name.')
  }
  const root = await realpath(target)
  const spinner =
    showProgress &&
    outputKind === 'text' &&
    canUseNativeUi() &&
    process.stderr.isTTY
      ? constants.spinner
      : undefined
  const results = await optimizeImages(target, write, count => {
    spinner?.start(`Checking image ${count}…`)
  }).finally(() => spinner?.stop())
  if (results.some(row => row.status === 'error')) {
    process.exitCode = 1
  }
  let saved = csv === undefined ? undefined : await saveImageCsv(results, csv)
  if (outputKind === 'json') {
    logger.log(JSON.stringify({ write, results, saved }))
    return
  }
  if (saved) {
    logger.log('Saved ' + reportText(saved))
  }
  if (!results.length) {
    logger.log('No PNG or SVG files found.')
    return
  }
  const table = imageTable(results, write, root)
  const { detail, headers, rows, summary } = table
  if (isSeaBuild() && outputKind === 'text' && canUseNativeUi() && !saved) {
    await withNativeUi(ui =>
      ui.showImageReport(table, async destination => {
        saved = await saveImageCsv(results, destination)
        return saved
      }),
    )
    if (saved) {
      logger.log('Saved ' + reportText(saved))
    }
  } else {
    const markdown = outputKind === 'markdown'
    const sep = markdown ? ' | ' : '  '
    logger.log(headers.join(sep))
    if (markdown) {
      logger.log(headers.map(() => '---').join(sep))
    }
    for (const row of rows) {
      logger.log(
        markdown
          ? row.map(v => v.replaceAll('|', '\\|')).join(sep)
          : row.join(sep),
      )
    }
    for (const [i, row] of results.entries()) {
      if (row.status === 'error' || row.status === 'skipped') {
        logger.log(detail(i))
      }
    }
  }
  logger.log(summary)
  if (!write && results.some(row => row.status === 'preview')) {
    logger.log('Use --write to apply these changes.')
  }
  if (!saved) {
    logger.log('Use --csv <path.csv> to save the report.')
  }
}
