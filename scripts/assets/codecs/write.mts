import { randomUUID } from 'node:crypto'
import { realpath, rename, rm, stat, writeFile } from 'node:fs/promises'

import { readImageSource } from './read.mts'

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
