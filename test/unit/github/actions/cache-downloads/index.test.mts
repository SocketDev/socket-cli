import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { restoreCache } from '@actions/cache'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@actions/cache', () => ({
  restoreCache: vi.fn(),
  saveCache: vi.fn(),
}))

import {
  main,
  resolveBlobPath,
  runCacheAction,
  seaDownloadBlobPath,
} from '../../../../../.github/actions/cache-downloads/index.mts'
import { spawn } from '../../../../../src/utils/spawn.mts'

const reporter = () => ({
  warning: vi.fn(),
  output: vi.fn(async () => undefined),
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('SEA download cache action', () => {
  it('reads workflow inputs and appends the exact-key result to GITHUB_OUTPUT', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'sea-cache-action-'))
    const output = path.join(directory, 'output')
    vi.stubEnv('GITHUB_OUTPUT', output)
    vi.stubEnv('INPUT_MODE', 'restore')
    vi.stubEnv('INPUT_KEY', 'build-key')
    vi.stubEnv('INPUT_PATH', seaDownloadBlobPath())
    vi.stubEnv('INPUT_RESTORE-KEYS', ' prefix-a  \r\n\r\n prefix-b\n')
    vi.stubEnv('ACTIONS_CACHE_MODE', 'read')
    vi.mocked(restoreCache).mockResolvedValueOnce('build-key')
    try {
      await main()
      expect(restoreCache).toHaveBeenCalledWith(
        [seaDownloadBlobPath()],
        'build-key',
        ['prefix-a', 'prefix-b'],
      )
      expect(await readFile(output, 'utf8')).toBe('cache-hit=true\n')
    } finally {
      await rm(directory, { force: true, recursive: true })
    }
  })

  it('warns when invoked directly in read-only mode without an output file', async () => {
    const entry = fileURLToPath(
      new URL(
        '../../../../../.github/actions/cache-downloads/index.mts',
        import.meta.url,
      ),
    )
    const result = await spawn(
      process.execPath,
      ['--experimental-strip-types', entry],
      {
        env: {
          ACTIONS_CACHE_MODE: 'read-only',
          GITHUB_OUTPUT: undefined,
          INPUT_KEY: 'fixture-key',
          INPUT_MODE: 'save',
          INPUT_PATH: seaDownloadBlobPath(),
        },
      },
    )
    expect(result.code).toBe(0)
    expect(result.stderr).toContain(
      '::warning::SEA download cache save skipped in read-only mode',
    )
  })

  it('writes a GitHub warning when main runs in read-only save mode', async () => {
    vi.stubEnv('INPUT_MODE', 'save')
    vi.stubEnv('INPUT_KEY', 'fixture')
    vi.stubEnv('INPUT_PATH', seaDownloadBlobPath())
    vi.stubEnv('ACTIONS_CACHE_MODE', 'read-only')
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    const argv = process.argv
    process.argv = [
      process.execPath,
      fileURLToPath(
        new URL(
          '../../../../../.github/actions/cache-downloads/index.mts',
          import.meta.url,
        ),
      ),
    ]
    vi.resetModules()
    try {
      await import('../../../../../.github/actions/cache-downloads/index.mts')
      expect(stderr).toHaveBeenCalledWith(
        expect.stringContaining('::warning::'),
      )
    } finally {
      process.argv = argv
      stderr.mockRestore()
    }
  })

  it('accepts a disabled restore without a GITHUB_OUTPUT file', async () => {
    vi.stubEnv('GITHUB_OUTPUT', undefined)
    vi.stubEnv('INPUT_MODE', 'restore')
    vi.stubEnv('INPUT_KEY', 'fixture-key')
    vi.stubEnv('INPUT_PATH', seaDownloadBlobPath())
    vi.stubEnv('ACTIONS_CACHE_MODE', 'none')
    await expect(main()).resolves.toBeUndefined()
  })

  it('resolves cache directories and nested files with the installed Actions glob', async () => {
    // Exercise the same resolver that saveCache uses before it uploads an archive.
    const { resolvePaths } = await import(
      new URL('./internal/cacheUtils.js', import.meta.resolve('@actions/cache'))
        .href
    )
    const workspace = await mkdtemp(path.join(tmpdir(), 'sea-cache-paths-'))
    vi.stubEnv('GITHUB_WORKSPACE', workspace)
    try {
      const blobs = path.join(workspace, 'blobs')
      const shard = path.join(blobs, 'shard')
      await mkdir(shard, { recursive: true })
      await writeFile(path.join(shard, 'entry'), '')
      await writeFile(path.join(shard, 'skip'), '')
      expect(await resolvePaths([blobs])).toEqual(['blobs'])
      expect(
        await resolvePaths([
          path.join(blobs, '*', '*'),
          '!' + path.join(shard, 'skip'),
        ]),
      ).toEqual(['blobs/shard/entry'])
    } finally {
      await rm(workspace, { force: true, recursive: true })
    }
  })

  it('limits the cache path to content-addressed blobs', () => {
    const home = path.join(path.parse(process.cwd()).root, 'home', 'runner')
    const blobs = path.join(
      home,
      '.cache',
      'socket-sea',
      'downloads',
      'v1',
      'blobs',
    )
    expect(seaDownloadBlobPath(home)).toBe(blobs)
    expect(
      resolveBlobPath('~/.cache/socket-sea/downloads/v1/blobs', home),
    ).toBe(blobs)
    expect(() =>
      resolveBlobPath('~/.cache/socket-sea/downloads', '/home/runner'),
    ).toThrow('must target only the blob directory')
  })

  it('reports exact restore-key hits and passes only blob paths', async () => {
    const restoreCache = vi.fn(async () => 'sea-cache-key')
    const saveCache = vi.fn()
    const report = reporter()
    const result = await runCacheAction(
      {
        mode: 'restore',
        key: 'sea-cache-key',
        path: '/runner/cache/blobs',
        restoreKeys: ['sea-cache-prefix-'],
      },
      { restoreCache, saveCache: async () => undefined },
      report,
    )
    expect(result).toEqual({ cacheHit: true })
    expect(restoreCache).toHaveBeenCalledWith(
      ['/runner/cache/blobs'],
      'sea-cache-key',
      ['sea-cache-prefix-'],
    )
    expect(report.output).toHaveBeenCalledWith('cache-hit', 'true')
  })

  it('treats fallback restores as misses so trusted jobs can save the new key', async () => {
    const report = reporter()
    const result = await runCacheAction(
      { mode: 'restore', key: 'new-key', path: '/cache/blobs' },
      { restoreCache: async () => 'old-key', saveCache: async () => undefined },
      report,
    )
    expect(result).toEqual({ cacheHit: false })
    expect(report.output).toHaveBeenCalledWith('cache-hit', 'false')
  })

  it('warns and continues when the cache service cannot restore', async () => {
    const report = reporter()
    const result = await runCacheAction(
      { mode: 'restore', key: 'key', path: '/cache/blobs' },
      {
        restoreCache: async () => {
          throw new Error('cache unavailable')
        },
        saveCache: async () => undefined,
      },
      report,
    )
    expect(result).toEqual({ cacheHit: false })
    expect(report.warning).toHaveBeenCalledWith(
      'SEA download cache restore failed: Error: cache unavailable',
    )
    expect(report.output).toHaveBeenCalledWith('cache-hit', 'false')
  })

  it('warns and continues when saving fails', async () => {
    const report = reporter()
    const saveCache = vi.fn(async () => {
      throw new Error('save denied')
    })
    await expect(
      runCacheAction(
        { mode: 'save', key: 'key', path: '/cache/blobs' },
        { restoreCache: async () => undefined, saveCache },
        report,
      ),
    ).resolves.toEqual({ cacheHit: false })
    expect(saveCache).toHaveBeenCalledWith(['/cache/blobs'], 'key')
    expect(report.warning).toHaveBeenCalledWith(
      'SEA download cache save failed: Error: save denied',
    )
  })

  it('never saves when the Actions cache mode is read-only', async () => {
    vi.stubEnv('ACTIONS_CACHE_MODE', 'read')
    const report = reporter()
    const saveCache = vi.fn(async () => undefined)
    await expect(
      runCacheAction(
        { mode: 'save', key: 'key', path: '/cache/blobs' },
        { restoreCache: async () => undefined, saveCache },
        report,
      ),
    ).resolves.toEqual({ cacheHit: false })
    expect(saveCache).not.toHaveBeenCalled()
    expect(report.warning).toHaveBeenCalledWith(
      'SEA download cache save skipped in read-only mode',
    )
  })

  it.each(['write-only', 'none'])(
    'skips restore when the Actions cache mode is %s',
    async cacheMode => {
      const restoreCache = vi.fn(async () => 'key')
      vi.stubEnv('ACTIONS_CACHE_MODE', cacheMode)
      const report = reporter()
      await expect(
        runCacheAction(
          { mode: 'restore', key: 'key', path: '/cache/blobs' },
          { restoreCache, saveCache: async () => undefined },
          report,
        ),
      ).resolves.toEqual({ cacheHit: false })
      expect(report.output).toHaveBeenCalledWith('cache-hit', 'false')
      expect(restoreCache).not.toHaveBeenCalled()
    },
  )

  it('allows cache restore in read-write mode', async () => {
    vi.stubEnv('ACTIONS_CACHE_MODE', 'write')
    const report = reporter()
    const restoreCache = vi.fn(async () => 'key')
    await expect(
      runCacheAction(
        { mode: 'restore', key: 'key', path: '/cache/blobs' },
        { restoreCache, saveCache: async () => undefined },
        report,
      ),
    ).resolves.toEqual({ cacheHit: true })
    expect(restoreCache).toHaveBeenCalledOnce()
  })

  it('skips saving when the Actions cache is disabled', async () => {
    vi.stubEnv('ACTIONS_CACHE_MODE', 'none')
    const report = reporter()
    const saveCache = vi.fn(async () => undefined)
    await runCacheAction(
      { mode: 'save', key: 'key', path: '/cache/blobs' },
      { restoreCache: async () => undefined, saveCache },
      report,
    )
    expect(saveCache).not.toHaveBeenCalled()
  })

  it('fails for missing inputs or unknown modes', async () => {
    const report = reporter()
    const cache = {
      restoreCache: async () => undefined,
      saveCache: async () => undefined,
    }
    await expect(
      runCacheAction(
        { mode: 'restore', key: '', path: '/cache/blobs' },
        cache,
        report,
      ),
    ).rejects.toThrow('key and path are required')
    await expect(
      runCacheAction(
        { mode: 'other' as 'restore', key: 'key', path: '/cache/blobs' },
        cache,
        report,
      ),
    ).rejects.toThrow('Unknown SEA download cache mode')
  })
})
