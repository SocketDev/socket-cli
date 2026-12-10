import { promises as fs, constants as fsConstants } from 'node:fs'
import path from 'node:path'

import { create as createTar } from 'tar'

import constants from '../../constants.mts'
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

/** Snapshot selected files once so the upload and archive read the same bytes. */
export async function stageSubmittedFiles(
  files: string[],
  cwd: string,
  generated: ReadonlySet<string>,
  directory: string,
) {
  const root = path.parse(path.resolve(cwd)).root
  const realCwd = await fs.realpath(cwd)
  const entries = submittedFileEntries(files, cwd, generated)
  // Mirror the volume under a private directory. Relative upload names,
  // including those of generated files outside cwd, keep their original shape.
  const staged = (file: string) =>
    path.join(directory, 'tree', path.relative(root, file))
  const uploadCwd = staged(cwd)
  await fs.mkdir(uploadCwd, { recursive: true, mode: 0o700 })
  const sources = new Set(entries.map(entry => entry.source))
  const results = await Promise.allSettled(
    entries.map(async ({ member, source }) => {
      if (
        path.basename(source) === constants.DOT_SOCKET_DOT_FACTS_JSON &&
        sources.has(source + '.br')
      ) {
        throw new Error(
          'A submitted file conflicts with the compressed facts upload.',
        )
      }
      if (path.isAbsolute(path.relative(root, source))) {
        throw new Error('A submitted file is on another volume.')
      }
      const realSource = await fs.realpath(source)
      const relative = path.relative(realCwd, realSource)
      if (
        !path.relative(cwd, source).startsWith('..' + path.sep) &&
        (relative === '..' ||
          relative.startsWith('..' + path.sep) ||
          path.isAbsolute(relative))
      ) {
        throw new Error('A submitted file resolves outside the scan root.')
      }
      if (!(await fs.lstat(source)).isFile()) {
        throw new Error(`Submitted file is not a regular file: ${member}`)
      }
      const target = staged(source)
      await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
      await fs.copyFile(realSource, target, fsConstants.COPYFILE_EXCL)
      return [
        source,
        {
          member,
          relative: path.relative(directory, target).split(path.sep).join('/'),
        },
      ] as const
    }),
  )
  const members = new Map<string, { member: string; relative: string }>()
  for (const result of results) {
    if (result.status === 'rejected') {
      throw result.reason
    }
    members.set(...result.value)
  }
  return {
    directory,
    members,
    cwd: uploadCwd,
    paths: files.map(file => staged(path.resolve(cwd, file))),
  }
}

export async function writeManifestArchive(
  snapshot: Awaited<ReturnType<typeof stageSubmittedFiles>>,
  accepted: ReadonlySet<string>,
  outputPath: string,
): Promise<void> {
  const names = new Map<string, string>()
  for (const [source, { member, relative }] of snapshot.members) {
    if (accepted.has(source)) {
      names.set(relative, member)
    }
  }
  await writeAtomicallyWithoutOverwrite(outputPath, temporaryArchive =>
    createTar(
      {
        cwd: snapshot.directory,
        file: temporaryArchive,
        gzip: true,
        mtime: new Date(0),
        portable: true,
        onWriteEntry(entry) {
          entry.path = names.get(entry.path)!
        },
      },
      [...names.keys()],
    ),
  )
}
