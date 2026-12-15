import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'

import { afterEach, expect, it, vi } from 'vitest'

import {
  CACHE,
  fixture,
} from '../../../../../../scripts/test/coana/release.mts'
import * as cache from '../../../../../../src/utils/coana/cache-cli.mjs'

const script = resolve(import.meta.dirname, '../../../../../..', CACHE)
const digest = 'a'.repeat(64)
const version = '1.2.3'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it('imports without running the CLI and still runs as a worker', async () => {
  expect(cache.isCacheEntry(script)).toBe(true)
  expect(cache.isCacheEntry('')).toBe(false)
  expect(cache.isCacheEntry(join(script, 'missing'))).toBe(false)
  const url = new URL(
    '../../../../../../src/utils/coana/cache-cli.mjs',
    import.meta.url,
  )
  expect(
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `await import(${JSON.stringify(url.href)})`,
      ],
      { encoding: 'utf8' },
    ),
  ).toBe('')
  const { root } = fixture()
  const worker = new Worker(script, {
    argv: ['lookup', version, 'cli'],
    env: { ...process.env, XDG_CACHE_HOME: root },
  })
  expect(await once(worker, 'exit')).toEqual([4])
})

it('selects rules by version and platform', () => {
  const { root } = fixture()
  vi.stubEnv('XDG_CACHE_HOME', root)
  const fallback = { env: ['XDG_CACHE_HOME'], homePath: '.cache' }
  const windows = { env: ['LOCALAPPDATA'], homePath: '.cache' }
  const pin = {
    version,
    root: 'new/path',
    locations: { default: fallback, win32: windows },
  }
  expect(cache.cacheRules(version, pin)).toBe(pin)
  expect(cache.cacheRules('1.0.0', pin)).toBeUndefined()
  expect(cache.cacheLocation(pin, 'win32')).toBe(windows)
  expect(cache.cacheLocation(pin, 'freebsd')).toBe(fallback)
  vi.stubEnv('LOCALAPPDATA', root)
  expect(cache.cacheRoot(pin)).toBe(join(root, 'new/path'))
})

it('keeps cache keys inside their folders', () => {
  const { root } = fixture()
  vi.stubEnv('XDG_CACHE_HOME', root)
  const base = join(root, 'socket/coana/v1')
  expect(cache.within(base, cache.indexFile(version, 'cli'))).toBe(true)
  expect(cache.within(base, root)).toBe(false)
  expect(cache.objectDir(digest)).toBe(join(base, 'objects', digest))
  expect(cache.versionSegment(version)).toBe(version)
  expect(() => cache.objectDir('../bad')).toThrow(cache.InvalidCacheKey)
  expect(() => cache.indexFile(version, '../bad')).toThrow(
    cache.InvalidCacheKey,
  )
  expect(() => cache.versionSegment('../bad')).toThrow(cache.InvalidCacheKey)
})

it('only maps write failures that belong to the cache', async () => {
  const { root } = fixture()
  vi.stubEnv('XDG_CACHE_HOME', root)
  const failure = Object.assign(new Error('read only'), {
    code: 'EROFS',
    path: cache.cacheRoot(),
  })
  expect(cache.CacheNotWritable.from(failure)).toBeInstanceOf(
    cache.CacheNotWritable,
  )
  await expect(
    cache.writing(async () => {
      throw failure
    }),
  ).rejects.toMatchObject({ cause: failure })
  const other = Object.assign(new Error('unrelated'), {
    code: 'EACCES',
    path: join(root, 'elsewhere'),
  })
  expect(cache.CacheNotWritable.from(other)).toBeUndefined()
  await expect(
    cache.writing(async () => {
      throw other
    }),
  ).rejects.toBe(other)
})

it('cleans up a failed write and publishes a complete file', async () => {
  const { root } = fixture()
  const target = join(root, 'target')
  await expect(
    cache.populateDirAtomically(target, async () => {
      throw new Error('failed')
    }),
  ).rejects.toThrow('failed')
  expect(await readdir(root)).toEqual([])
  await cache.writeFileAtomically(target, 'done')
  expect(await readFile(target, 'utf8')).toBe('done')
  expect(await readdir(root)).toEqual(['target'])
})

it('finds an install and ignores a broken index', async () => {
  const { root } = fixture()
  vi.stubEnv('XDG_CACHE_HOME', root)
  expect(await cache.lookup(version, 'cli')).toBeUndefined()
  const target = await cache.install(version, 'cli', digest, (dir: string) =>
    writeFile(join(dir, 'file'), 'ok'),
  )
  expect(await cache.lookup(version, 'cli')).toBe(target)
  await writeFile(cache.indexFile(version, 'cli'), 'invalid')
  expect(await cache.lookup(version, 'cli')).toBeUndefined()
})

it('only sweeps abandoned temporary folders once per root', async () => {
  const { root } = fixture()
  vi.stubEnv('XDG_CACHE_HOME', root)
  const objects = join(cache.cacheRoot(), 'objects')
  const temp = join(objects, '.' + digest + '-tmp')
  await mkdir(temp, { recursive: true })
  await mkdir(join(objects, digest))
  const time = (await stat(temp)).ctimeMs
  vi.spyOn(Date, 'now').mockReturnValue(time + 100)
  expect(await cache.ageMs(temp)).toBe(100)
  await cache.removeAbandoned(objects, 100)
  expect(await stat(temp)).toBeDefined()
  vi.spyOn(Date, 'now').mockReturnValue(time + 86400001)
  const sweep = cache.sweepAbandonedTempDirs()
  expect(cache.sweepAbandonedTempDirs()).toBe(sweep)
  await sweep
  expect(await readdir(objects)).toEqual([digest])
})

it('moves files and folders into the extraction directory', async () => {
  const { root } = fixture()
  const src = join(root, 'src')
  const dest = join(root, 'dest')
  await mkdir(src)
  await mkdir(dest)
  await writeFile(join(root, 'file'), 'ok')
  await cache.moveEntry(join(root, 'file'), join(src, 'file'))
  await cache.moveInto(src, dest)
  expect(await readFile(join(dest, 'file'), 'utf8')).toBe('ok')
  expect(await readdir(src)).toEqual([])
})

it('returns distinct exit codes for usage and misses', async () => {
  const { root } = fixture()
  vi.stubEnv('XDG_CACHE_HOME', root)
  const stdout = { write: vi.fn() }
  const stderr = { write: vi.fn() }
  expect(await cache.main([], stdout, stderr)).toBe(2)
  expect(stderr.write).toHaveBeenCalledWith(expect.stringContaining('usage:'))
  expect(await cache.main(['lookup', version, 'cli'], stdout, stderr)).toBe(4)
  expect(stdout.write).not.toHaveBeenCalled()
})
