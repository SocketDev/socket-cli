import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'

const maxFileBytes = 32 * 1024 * 1024

// Use the same limit for a scan, a thumbnail and the last check before writing.
// A file can grow after stat. Read only the size we checked.
export async function readImageSource(file: string) {
  const stat = await lstat(file)
  if (!stat.isFile() || (await realpath(file)) !== file) {
    throw new Error('Expected a regular file without symlinks.')
  }
  const { size } = stat
  if (size > maxFileBytes) {
    return { size, source: undefined }
  }
  const handle = await open(
    file,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  )
  try {
    const current = await handle.stat()
    if (
      !current.isFile() ||
      current.size !== size ||
      current.ino !== stat.ino ||
      current.dev !== stat.dev
    ) {
      throw new Error('File changed during the scan. Try again.')
    }
    const source = Buffer.alloc(size)
    let offset = 0
    while (offset < size) {
      // eslint-disable-next-line no-await-in-loop -- A short read resumes at the next byte.
      const { bytesRead } = await handle.read(
        source,
        offset,
        size - offset,
        offset,
      )
      if (!bytesRead) {
        throw new Error('File changed during the scan. Try again.')
      }
      offset += bytesRead
    }
    if ((await handle.stat()).size !== size) {
      throw new Error('File changed during the scan. Try again.')
    }
    return { size, source }
  } finally {
    await handle.close()
  }
}
