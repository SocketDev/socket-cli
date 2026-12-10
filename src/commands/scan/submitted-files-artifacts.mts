import { promises as fs } from 'node:fs'
import path from 'node:path'

import { errorMessage } from '../../utils/errors.mts'
import { logger } from '../../utils/logger.mts'

function submittedFileEntries(
  files: readonly string[],
  cwd: string,
  generated: ReadonlySet<string>,
): Array<{ member: string; source: string }> {
  const entries = new Map<string, string>()
  for (const file of files) {
    const source = path.resolve(cwd, file)
    const relative = path.relative(cwd, source)
    const outside =
      relative === '..' ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    if (outside && !generated.has(file)) {
      throw new Error('A submitted file is outside the scan root.')
    }
    const member = outside
      ? path.basename(source)
      : relative.split(path.sep).join('/')
    // POSIX permits literal backslashes and drive prefixes in filenames, but
    // the SDK and archive readers can interpret them as Windows paths.
    if (
      !member ||
      member === '.' ||
      member === '..' ||
      member.includes('\\') ||
      path.win32.parse(member).root
    ) {
      throw new Error('A submitted file has no portable relative path.')
    }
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
  const temporaryPath = path.join(
    temporaryDirectory,
    path.basename(destination),
  )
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
  generated: ReadonlySet<string> = new Set(),
): Promise<void> {
  const paths = submittedFileEntries(files, cwd, generated).map(
    ({ member }) => member,
  )
  const contents = `${JSON.stringify({ files: paths }, null, 2)}\n`
  await writeAtomicallyWithoutOverwrite(outputPath, temporaryPath =>
    fs.writeFile(temporaryPath, contents, { encoding: 'utf8', flag: 'wx' }),
  )
}
