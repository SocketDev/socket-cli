import path from 'node:path'

import { restoreCache, saveCache } from '@actions/cache'

export async function cachePnpmStore(mode, store, key) {
  // pnpm v12 stores verified package files and their SQLite index here.
  // The adjacent links directory contains installed trees tied to the runner.
  const paths = [path.join(store, 'files'), path.join(store, 'index.db')]
  if (mode === 'restore') {
    return (await restoreCache(paths, key)) === key
  }
  if (mode === 'save') {
    await saveCache(paths, key)
    return false
  }
  throw new TypeError('Unknown pnpm store cache mode')
}
