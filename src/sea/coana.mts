import { existsSync, promises as fs } from 'node:fs'
import path from 'node:path'

import { coanaCliWrapperPath } from '../paths/coana.mts'
import {
  COANA_CORE_FILES,
  SEA_COANA_DIRECTORY,
  SEA_COANA_ENTRYPOINT,
} from './paths/coana.mts'
import {
  cleanupBundledTool,
  getBundledTool,
  getEmbeddedVfsPath,
} from './runtime.mts'

export function hasEmbeddedCoana(): boolean {
  return existsSync(getEmbeddedVfsPath(SEA_COANA_ENTRYPOINT))
}

// Coana spawns system tools and needs a real working directory and process.
export async function withEmbeddedCoana<T>(
  run: (node: string, wrapper: string) => Promise<T>,
): Promise<T> {
  const node = await getBundledTool('node')
  const directory = path.dirname(node)
  try {
    const root = getEmbeddedVfsPath(SEA_COANA_DIRECTORY)
    const [core, wrapper] = await Promise.all([
      fs.readFile(path.join(root, COANA_CORE_FILES[0])),
      fs.readFile(path.join(root, COANA_CORE_FILES[1])),
    ])
    const entrypoint = coanaCliWrapperPath(directory)
    await fs.writeFile(path.join(directory, COANA_CORE_FILES[0]), core, {
      mode: 0o600,
    })
    await fs.writeFile(entrypoint, wrapper, { mode: 0o600 })
    return await run(node, entrypoint)
  } finally {
    await cleanupBundledTool(node)
  }
}
