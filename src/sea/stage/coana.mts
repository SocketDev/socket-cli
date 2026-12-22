import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'

import { extract } from 'tar'

import { parseMetadata } from '../../../scripts/release/coana/inputs.mts'
import { coanaArchiveUrl } from '../../utils/coana/artifacts.mts'
import {
  COANA_CORE_FILES,
  SEA_COANA_DIRECTORY,
  SEA_COANA_ENTRYPOINT,
} from '../paths/coana.mts'

export async function stageCoana(
  stage: string,
  archive: string,
  metadata: unknown,
) {
  const pin = parseMetadata(metadata, 'Coana build pin')
  const file = await fs.open(archive)
  let bytes: Buffer
  try {
    const { size } = await file.stat()
    if (size !== pin.size) {
      throw new Error(
        `Coana core archive size does not match the pin for ${pin.version}`,
      )
    }
    bytes = await file.readFile()
  } finally {
    await file.close()
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  if (bytes.length !== pin.size || sha256 !== pin.sha256) {
    throw new Error(
      `Coana core archive does not match the pin for ${pin.version}`,
    )
  }
  const cwd = path.join(stage, SEA_COANA_DIRECTORY)
  await fs.mkdir(cwd, { recursive: true })
  const files = new Set<string>(COANA_CORE_FILES)
  await extract({
    input: [bytes],
    cwd,
    preserveOwner: false,
    strict: true,
    filter: (name, entry) => {
      if (entry.type !== 'File' || !files.delete(name)) {
        throw new Error(`Unexpected entry in the Coana core archive: ${name}`)
      }
      return true
    },
  })
  if (files.size) {
    throw new Error(`Missing Coana core files: ${[...files].join(', ')}`)
  }
  return {
    id: 'coana-core',
    version: pin.version,
    source: coanaArchiveUrl(pin.sha256),
    file: SEA_COANA_DIRECTORY + '/',
    entrypoint: SEA_COANA_ENTRYPOINT,
    archiveSha256: sha256,
    archiveSize: bytes.length,
  }
}
