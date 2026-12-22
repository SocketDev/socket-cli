import { promises as fs, constants as fsConstants } from 'node:fs'
import path from 'node:path'

import micromatch from 'micromatch'
import { create as createTar } from 'tar'

import constants from '../../constants.mts'
import { isErrnoException } from '../../utils/errors.mts'
import { isPathOutsideBase } from '../../utils/socket-json-paths.mts'
import { writeAtomicallyWithoutOverwrite } from '../../utils/write-new-file.mts'

function submittedFileEntries(
  files: readonly string[],
  cwd: string,
  generated: ReadonlySet<string>,
): Array<{ member: string; source: string }> {
  const entries = new Map<string, string>()
  for (const file of files) {
    const source = path.resolve(cwd, file)
    const relative = path.relative(cwd, source)
    const outside = isPathOutsideBase(relative)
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
  return [...entries.keys()].sort().map(member => ({
    member,
    source: entries.get(member)!,
  }))
}

async function realpathIfPresent(file: string): Promise<string | undefined> {
  try {
    return await fs.realpath(file)
  } catch (error) {
    if (
      isErrnoException(error) &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    ) {
      return undefined
    }
    throw error
  }
}

// Outside cwd, use the most specific directory the caller selected. For a
// file target, check its parent so the file cannot vouch for its own link.
function outsideTargetRoots(targets: readonly string[], cwd: string): string[] {
  const roots = new Set<string>()
  for (const target of targets) {
    const literal = path.resolve(cwd, target)
    roots.add(literal)
    const pattern = micromatch.scan(target.split(path.sep).join('/'))
    if (pattern.isGlob && pattern.base) {
      roots.add(path.resolve(cwd, pattern.base))
    }
  }
  return [...roots].sort((a, b) => b.length - a.length)
}

/** Reject a manifest whose real path leaves its scan root. */
export async function assertSubmittedFilesInsideRoot(
  files: readonly string[],
  cwd: string,
  targets: readonly string[] = [],
): Promise<void> {
  const realRoots = new Map<string, Promise<string | undefined>>()
  let outsideRoots: string[] | undefined
  async function checkFile(file: string) {
    const source = path.resolve(cwd, file)
    let root = cwd
    if (isPathOutsideBase(path.relative(cwd, source))) {
      outsideRoots ??= outsideTargetRoots(targets, cwd)
      root =
        outsideRoots.find(dir => {
          const relative = path.relative(dir, source)
          return relative !== '' && !isPathOutsideBase(relative)
        }) ?? path.dirname(source)
    }
    let realRoot = realRoots.get(root)
    if (!realRoot) {
      realRoot = realpathIfPresent(root)
      realRoots.set(root, realRoot)
    }
    const [base, realSource] = await Promise.all([
      realRoot,
      realpathIfPresent(source),
    ])
    // The SDK reports missing files and skips them.
    if (
      realSource &&
      (!base || isPathOutsideBase(path.relative(base, realSource)))
    ) {
      throw new Error(
        `${path.relative(root, source)} resolves outside the scan root.`,
      )
    }
  }
  // Bound concurrent file system requests for large scans.
  for (let i = 0; i < files.length; i += 64) {
    // eslint-disable-next-line no-await-in-loop -- Limit the number of pending lookups.
    await Promise.all(files.slice(i, i + 64).map(checkFile))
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
  privateReport?: string | undefined,
) {
  const root = path.parse(path.resolve(cwd)).root
  const realCwd = await fs.realpath(cwd)
  const entries = submittedFileEntries(files, cwd, generated)
  // Mirror the volume under a private directory. Relative upload names,
  // including those of generated files outside cwd, keep their original shape.
  const staged = (file: string) =>
    path.join(
      directory,
      'tree',
      path.relative(
        root,
        file === privateReport
          ? path.join(cwd, constants.DOT_SOCKET_DOT_FACTS_JSON)
          : file,
      ),
    )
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
      const external = isPathOutsideBase(path.relative(cwd, source))
      if (!external && isPathOutsideBase(path.relative(realCwd, realSource))) {
        throw new Error('A submitted file resolves outside the scan root.')
      }
      // Copy the checked target of an internal link. External generated files
      // have no project boundary, so require a regular file at the given path.
      if (!(await fs.lstat(external ? source : realSource)).isFile()) {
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
