import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'

// Native executables can be hundreds of MB. Keep one chunk in memory at a time.
export async function digestFile(file: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk)
  }
  return hash.digest('hex')
}
