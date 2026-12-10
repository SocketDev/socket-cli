import { promises as fs } from 'node:fs'
import path from 'node:path'

import { create as createTar } from 'tar'

import { errorMessage } from '../../utils/errors.mts'
import { logger } from '../../utils/logger.mts'

function submittedFileEntries(
  files: string[],
  cwd: string,
): Array<{ member: string; source: string }> {
  const entries = new Map<string, string>()
  for (const file of files) {
    const source = path.resolve(cwd, file)
    const relative = path.relative(cwd, source)
    const member =
      !relative ||
      (!relative.startsWith(`..${path.sep}`) &&
        relative !== '..' &&
        !path.isAbsolute(relative))
        ? relative.split(path.sep).join('/')
        : path.basename(file)
    const previous = entries.get(member)
    if (previous && previous !== source) {
      throw new Error(`Multiple submitted files map to path ${member}`)
    }
    entries.set(member, source)
  }
  return [...entries]
    .map(([member, source]) => ({ member, source }))
    .sort((a, b) => {
      if (a.member === b.member) {
        return 0
      }
      return a.member < b.member ? -1 : 1
    })
}

async function writeAtomicallyWithoutOverwrite(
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

/** Write the exact submitted path set, sorted and without local absolute paths. */
export async function writeSubmittedFilesList(
  files: string[],
  cwd: string,
  outputPath: string,
): Promise<void> {
  const paths = submittedFileEntries(files, cwd).map(({ member }) => member)
  const contents = `${JSON.stringify({ files: paths }, null, 2)}\n`
  await writeAtomicallyWithoutOverwrite(outputPath, temporaryPath =>
    fs.writeFile(temporaryPath, contents, { encoding: 'utf8', flag: 'wx' }),
  )
}

/** Save the uploaded files under their repository relative names in a tar.gz. */
export async function writeManifestArchive(
  files: string[],
  cwd: string,
  outputPath: string,
): Promise<void> {
  await writeAtomicallyWithoutOverwrite(outputPath, async temporaryArchive => {
    const stagingDirectory = path.join(path.dirname(temporaryArchive), 'files')
    await fs.mkdir(stagingDirectory)
    const entries = submittedFileEntries(files, cwd)
    const stagedResults = await Promise.allSettled(
      entries.map(async ({ member, source }) => {
        if (!(await fs.stat(source)).isFile()) {
          throw new Error(`Submitted file is not a regular file: ${member}`)
        }
        const stagedPath = path.join(stagingDirectory, ...member.split('/'))
        await fs.mkdir(path.dirname(stagedPath), { recursive: true })
        await fs.copyFile(source, stagedPath)
      }),
    )
    const stagingFailure = stagedResults.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    )
    if (stagingFailure) {
      throw stagingFailure.reason
    }
    await createTar(
      {
        cwd: stagingDirectory,
        file: temporaryArchive,
        gzip: true,
        mtime: new Date(0),
        portable: true,
      },
      entries.map(({ member }) => member),
    )
  })
}
