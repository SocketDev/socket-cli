import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import {
  COANA_CACHE_SOURCE_PATH,
  coanaCacheDistPath,
} from '../../../../src/paths/coana.mts'
import { METADATA, parseMetadata } from '../inputs.mts'

// Both the Node distribution and SEA ship this standalone file. Embed only
// validated settings for the pinned version, with no runtime manifest fetch.
export function buildCacheCli(source: string, metadata: unknown): string {
  const pin = parseMetadata(metadata, METADATA)
  if (!('cache' in pin)) {
    return source
  }
  const spec = pin.cache
  const rules = {
    version: pin.version,
    locations: spec.locations,
    root: spec.root.replaceAll('%FORMAT%', String(spec.format)),
    objects: spec.objects,
    lookup: spec.lookup,
  }
  const marker = /^const cachePin = null$/gmu
  if (source.match(marker)?.length !== 1) {
    throw new Error('Expected one Coana cache pin marker.')
  }
  return source.replace(
    marker,
    () => 'const cachePin = ' + JSON.stringify(rules),
  )
}

export async function copyCoanaCache(
  srcPath: string,
  distPath: string,
  metadata: unknown,
): Promise<void> {
  const source = await readFile(
    path.join(srcPath, COANA_CACHE_SOURCE_PATH),
    'utf8',
  )
  await writeFile(coanaCacheDistPath(distPath), buildCacheCli(source, metadata))
}
