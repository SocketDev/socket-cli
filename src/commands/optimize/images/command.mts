import { lstatSync } from 'node:fs'
import { realpath } from 'node:fs/promises'

import { optimizeImage, optimizeImages } from './optimize.mts'
import { loadImagePreview } from './preview.mts'
import { csvPath, imageTable, reportText, saveImageCsv } from './report.mts'
import { isSeaBuild } from '../../../build-target.mts'
import constants from '../../../constants.mts'
import { withNativeUi } from '../../../sea/native-ui.mts'
import { errorMessage } from '../../../utils/errors.mts'
import { logger } from '../../../utils/logger.mts'
import { canUseNativeUi } from '../../../utils/terminal/session.mts'

import type { ImageResult, UpdateImage } from './report.mts'
import type { OutputKind } from '../../../types.mts'

export function imageSession(
  results: ImageResult[],
  write: boolean,
  root: string,
  dryRun: boolean,
) {
  function report() {
    // Keep the displayed rows and sort keys in sync during a batch save.
    return imageTable(
      [...results],
      write,
      root,
      dryRun ? 'dry-run' : 'interactive',
    )
  }
  let table = report()
  let pending: Promise<typeof table> | undefined
  const change: UpdateImage = async (index, action, folder) => {
    const save = action !== 'check'
    const first = action === 'all' ? 0 : index
    const end = action === 'all' ? results.length : index + 1
    for (let i = first; i < end; i++) {
      if (action === 'all' && table.action(i) !== 'save') {
        continue
      }
      const row = results[i]!
      // eslint-disable-next-line no-await-in-loop -- Keep only one decoded image in memory.
      results[i] = await optimizeImage(
        row.file,
        save,
        save ? row : undefined,
        folder && save
          ? { folder, root: action === 'all' ? root : row.file }
          : undefined,
      )
    }
    table = report()
    return table
  }
  const update: UpdateImage = async (index, action, folder) => {
    if (
      pending ||
      (action !== 'check' && !folder) ||
      (action === 'all' ? !table.eligible : table.action(index) !== action)
    ) {
      return table
    }
    pending = change(index, action, folder)
    try {
      return await pending
    } finally {
      pending = undefined
    }
  }
  return {
    get table() {
      return table
    },
    update,
    async settle() {
      await pending
    },
  }
}

export async function runImageCommand(
  target: string,
  write: boolean,
  csv: string | undefined,
  outputKind: OutputKind,
  showProgress: boolean,
  dryRun = false,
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
  const interactive =
    isSeaBuild() &&
    outputKind === 'text' &&
    canUseNativeUi() &&
    csv === undefined
  if (!interactive && results.some(row => row.status === 'error')) {
    process.exitCode = 1
  }
  let saved: string | undefined
  if (csv !== undefined) {
    try {
      saved = await saveImageCsv(results, csv)
    } catch (error) {
      process.exitCode = 1
      logger.fail(reportText(errorMessage(error)))
    }
  }
  if (outputKind === 'json') {
    logger.log(JSON.stringify({ write, results, saved }))
    return
  }
  const markdown = outputKind === 'markdown'
  const status = (message: string) =>
    markdown ? logger.info(message) : logger.log(message)
  if (saved) {
    status('Saved ' + reportText(saved))
  }
  if (!results.length) {
    status('No PNG or SVG files found.')
    return
  }
  let summary: string
  if (interactive) {
    const session = imageSession(results, write, root, dryRun)
    await withNativeUi(ui =>
      ui.showImageReport(
        session.table,
        async destination => {
          await session.settle()
          saved = await saveImageCsv(results, destination)
          return saved
        },
        loadImagePreview,
        session.update,
      ),
    )
    await session.settle()
    summary = session.table.summary
    if (results.some(row => row.status === 'error')) {
      process.exitCode = 1
    }
    if (saved) {
      logger.log('Saved ' + reportText(saved))
    }
  } else {
    const table = imageTable(results, write, root)
    const { detail, headers, rows } = table
    summary = table.summary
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
        status(detail(i, ' · '))
      }
    }
  }
  status(summary)
  if (!interactive && results.some(row => row.status === 'preview')) {
    status('Use --write to apply these changes.')
  }
  if (csv === undefined && !saved) {
    status('Use --csv <path.csv> to save the report.')
  }
}
