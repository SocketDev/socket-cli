import path from 'node:path'

import { restoreCache, saveCache } from '@actions/cache'
import { describe, expect, it, vi } from 'vitest'

import { cachePnpmStore } from '../../../../../scripts/ci/cache-pnpm-store/index.mjs'

vi.mock('@actions/cache', () => ({
  restoreCache: vi.fn(),
  saveCache: vi.fn(),
}))

describe('cachePnpmStore', () => {
  const store = path.resolve('store')
  const paths = [path.join(store, 'files'), path.join(store, 'index.db')]
  const key = 'pnpm-downloads-test'

  it('restores package files and their index using an exact key', async () => {
    vi.mocked(restoreCache).mockResolvedValueOnce(key)
    expect(await cachePnpmStore('restore', store, key)).toBe(true)
    expect(restoreCache).toHaveBeenCalledWith(paths, key)
  })

  it('reports a miss when the cache is empty', async () => {
    vi.mocked(restoreCache).mockResolvedValueOnce(undefined)
    expect(await cachePnpmStore('restore', store, key)).toBe(false)
  })

  it('saves only the files needed to reinstall', async () => {
    await cachePnpmStore('save', store, key)
    expect(saveCache).toHaveBeenCalledWith(paths, key)
  })
})
