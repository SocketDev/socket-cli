import { promises as fs, constants as fsConstants } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { getErrorMessageOr } from '../../utils/errors.mts'
import { logger } from '../../utils/logger.mts'

import type { Overrides } from './types.mts'
import type { CResult } from '../../types.mts'

export type OptimizationChange = {
  path: string
  field: string
  selector: string
  before?: Overrides[string] | undefined
  after?: string | undefined
  reason: string
}

export type OptimizationFile = {
  filename: string
  before: string | undefined
  after: string
}

async function readText(filename: string): Promise<string | undefined> {
  try {
    return await fs.readFile(filename, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

// Stage each replacement beside its target. A failed write cannot leave a
// truncated manifest, and an editor's intervening changes survive rollback.
async function replaceText(
  filename: string,
  expected: string | undefined,
  replacement: string | undefined,
) {
  if ((await readText(filename)) !== expected) {
    throw new Error(`Changed since planning: ${filename}`)
  }
  if (replacement === undefined) {
    await fs.unlink(filename)
    return
  }
  const target = expected === undefined ? filename : await fs.realpath(filename)
  const dir = await fs.mkdtemp(
    path.join(path.dirname(target), '.socket-optimize-'),
  )
  try {
    const staged = path.join(dir, 'replacement')
    const mode =
      expected === undefined ? undefined : (await fs.stat(target)).mode
    await fs.writeFile(staged, replacement)
    if (mode !== undefined) {
      await fs.chmod(staged, mode)
    }
    if (expected === undefined) {
      // Do not overwrite a file created after the plan was made.
      await fs.copyFile(staged, target, fsConstants.COPYFILE_EXCL)
    } else {
      if ((await readText(filename)) !== expected) {
        throw new Error(`Changed since planning: ${filename}`)
      }
      await fs.rename(staged, target)
    }
  } finally {
    // A cleanup failure does not change whether publication succeeded. Keep
    // that result so rollback includes the file and reports the original error.
    try {
      await fs.rm(dir, { force: true, maxRetries: 3, recursive: true })
    } catch (error) {
      logger.warn(
        `Remove the temporary directory ${dir}: ${getErrorMessageOr(error, 'cleanup failed')}`,
      )
    }
  }
}

export async function applyOptimizationFiles(
  files: readonly OptimizationFile[],
  installStep?: {
    lock: { filename: string; before: Buffer }
    afterInstall?: OptimizationFile | undefined
    install: () => Promise<CResult<unknown>>
  },
): Promise<CResult<unknown>> {
  const written: OptimizationFile[] = []
  let startedInstall = false
  try {
    for (const file of files) {
      // eslint-disable-next-line no-await-in-loop -- Record each write before attempting the next one.
      await replaceText(file.filename, file.before, file.after)
      written.push(file)
    }
    if (!installStep) {
      return { ok: true, data: undefined }
    }
    const { install, lock } = installStep
    if (!(await fs.readFile(lock.filename)).equals(lock.before)) {
      throw new Error(`Changed since planning: ${lock.filename}`)
    }
    startedInstall = true
    const result = await install()
    if (!result.ok) {
      throw new Error(result.cause ?? result.message)
    }
    // Publish ownership only once the package manager has accepted the changes.
    const receipt = installStep.afterInstall
    if (receipt) {
      try {
        await replaceText(receipt.filename, receipt.before, receipt.after)
      } catch (error) {
        // The new manifests, installed tree, and lockfile now agree. Reverting
        // just the manifests would leave them describing a different install.
        return {
          ok: false,
          message:
            'Dependencies updated, but Socket could not save override ownership.',
          cause: `Review ${receipt.filename}: ${getErrorMessageOr(error, 'Unable to write the ownership file.')}`,
        }
      }
    }
    return result
  } catch (error) {
    const causes = [getErrorMessageOr(error, 'Could not apply optimization')]
    for (let index = written.length - 1; index >= 0; index -= 1) {
      const file = written[index]!
      try {
        // eslint-disable-next-line no-await-in-loop -- Restore completed writes in reverse order.
        await replaceText(file.filename, file.after, file.before)
      } catch (restoreError) {
        causes.push(
          `Review ${file.filename}: ${getErrorMessageOr(restoreError, 'rollback failed')}`,
        )
      }
    }
    if (startedInstall && installStep) {
      const { lock } = installStep
      // The installer and external editors both write this file. If it was
      // touched, preserve both versions so recovery cannot erase a user's work.
      try {
        const current = await fs
          .readFile(lock.filename)
          .catch((readError: NodeJS.ErrnoException) => {
            if (readError.code === 'ENOENT') {
              return undefined
            }
            throw readError
          })
        if (!current?.equals(lock.before)) {
          const dir = await fs.mkdtemp(
            path.join(os.tmpdir(), 'socket-optimize-recovery-'),
          )
          const backup = path.join(dir, path.basename(lock.filename))
          await fs.writeFile(backup, lock.before, { mode: 0o600 })
          causes.push(
            `Review ${lock.filename}. Its pre-install copy is at ${backup}.`,
          )
        }
      } catch (recoveryError) {
        causes.push(
          `Review ${lock.filename}: ${getErrorMessageOr(recoveryError, 'lockfile recovery failed')}`,
        )
      }
    }
    return { ok: false, message: 'Update failed', cause: causes.join('\n') }
  }
}
