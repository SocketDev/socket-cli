import { randomUUID } from 'node:crypto'
import { rename, rm, stat, writeFile } from 'node:fs/promises'

export async function writeAssetAtomically(
  file: string,
  bytes: Uint8Array | string,
) {
  const temp = `${file}.${randomUUID()}.tmp`
  const original = await stat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error
    }
    return undefined
  })
  try {
    await writeFile(temp, bytes, { flag: 'wx', mode: original?.mode ?? 0o644 })
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}
