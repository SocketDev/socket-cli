import { randomUUID } from 'node:crypto'
import {
  mkdir,
  open,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'

import { readImageSource } from './read.mts'

// Keep the source tree under the chosen folder. Never follow a nested link
// or replace an existing file, even when two names differ only by case.
export async function saveImageCopy(
  folder: string,
  relative: string,
  bytes: Buffer,
) {
  if (path.isAbsolute(relative) || relative.split(path.sep).includes('..')) {
    throw new Error('Choose an image inside the source folder.')
  }
  let dir = await realpath(folder)
  const parts = relative.split(path.sep)
  const name = parts.pop()!
  for (const part of parts) {
    dir = path.join(dir, part)
    // eslint-disable-next-line no-await-in-loop -- Check each parent before creating its child.
    await mkdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') {
        throw error
      }
    })
    // eslint-disable-next-line no-await-in-loop -- Reject a link before walking deeper.
    if ((await realpath(dir)) !== dir) {
      throw new Error('Choose a folder without symlinks.')
    }
  }
  const target = path.join(dir, name)
  const handle = await open(target, 'wx', 0o600).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'EEXIST') {
        throw new Error('That file exists. Pick another folder.')
      }
      throw error
    },
  )
  try {
    await handle.writeFile(bytes)
  } catch (error) {
    await handle.close()
    await rm(target, { force: true })
    throw error
  }
  await handle.close()
}

export async function writeAssetAtomically(
  file: string,
  bytes: Uint8Array | string,
  source?: Buffer,
) {
  const temp = `${file}.${randomUUID()}.tmp`
  const original = await stat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error
    }
    return undefined
  })
  if (
    source &&
    (!original?.isFile() ||
      original.size !== source.length ||
      (await realpath(file)) !== file)
  ) {
    throw new Error('File changed during the scan. Try again.')
  }
  try {
    await writeFile(temp, bytes, { flag: 'wx', mode: original?.mode ?? 0o644 })
    // Cover edits during both encoding and staging the replacement.
    if (source && !(await readImageSource(file)).source?.equals(source)) {
      throw new Error('File changed during the scan. Try again.')
    }
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}
