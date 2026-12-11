import { promises as fs } from 'node:fs'
import path from 'node:path'

import { errorMessage } from './errors.mts'
import { logger } from './logger.mts'

export async function writeAtomicallyWithoutOverwrite(
  outputPath: string,
  writeTemporary: (temporaryPath: string) => Promise<void>,
): Promise<void> {
  const destination = path.resolve(outputPath)
  const directory = path.dirname(destination)
  await fs.mkdir(directory, { recursive: true })
  const temporaryDirectory = await fs.mkdtemp(
    path.join(directory, '.socket-artifact-'),
  )
  const temporaryPath = path.join(temporaryDirectory, 'artifact')
  try {
    await writeTemporary(temporaryPath)
    await fs.link(temporaryPath, destination)
  } finally {
    // Cleanup must preserve the result of publishing the artifact.
    try {
      await fs.rm(temporaryDirectory, { recursive: true, force: true })
    } catch (error) {
      logger.warn(
        `Could not remove temporary artifact directory ${temporaryDirectory}: ${errorMessage(error)}`,
      )
    }
  }
}
