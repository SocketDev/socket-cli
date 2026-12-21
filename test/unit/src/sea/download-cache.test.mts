import { createHash } from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  DownloadIntegrityError,
  cachedDownload,
  hashDownloadBytes,
  validateDownloadDigest,
} from '../../../../src/sea/download-cache.mts'

const roots: string[] = []
const bytes = Buffer.from('verified download fixture')
const digest = createHash('sha256').update(bytes).digest('hex')
const fetchAgain = async () => {
  throw new Error('cache hit should not fetch')
}
const options = (cacheRoot: string, overrides = {}) => ({
  algorithm: 'sha256' as const,
  digest,
  cacheRoot,
  ...overrides,
})

async function makeRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sea-download-cache-'))
  roots.push(root)
  return root
}

function blobPath(root: string, hash = digest): string {
  return path.join(root, 'v1', 'blobs', 'sha256', hash)
}

function lockPath(root: string): string {
  return path.join(root, 'v1', 'locks', `sha256-${digest}.lock`)
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(
    roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true })),
  )
})

describe('cachedDownload', () => {
  it('reuses a digest-verified hit without fetching', async () => {
    const root = await makeRoot()
    const blob = blobPath(root)
    await fs.mkdir(path.dirname(blob), { recursive: true })
    await fs.writeFile(blob, bytes)
    const fetch = vi.fn(fetchAgain)
    await expect(
      cachedDownload('https://example.invalid/file', options(root), fetch),
    ).resolves.toEqual(bytes)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('aborts while waiting for a download lock without fetching the file', async () => {
    const root = await makeRoot()
    const controller = new AbortController()
    const failure = new Error('another payload failed')
    const lock = lockPath(root)
    await fs.mkdir(lock, { recursive: true })
    const fetchBytes = vi.fn(async () => bytes)
    let markInspected!: () => void
    const inspected = new Promise<void>(resolve => {
      markInspected = resolve
    })
    const lstat = fs.lstat.bind(fs)
    vi.spyOn(fs, 'lstat').mockImplementation(async filename => {
      if (filename === lock) {
        markInspected()
      }
      return await lstat(filename)
    })
    const download = cachedDownload(
      'https://example.invalid/file',
      options(root, { signal: controller.signal, lockPollMs: 10_000 }),
      fetchBytes,
    )
    const rejected = expect(download).rejects.toBe(failure)
    await inspected
    controller.abort(failure)
    await rejected
    expect(fetchBytes).not.toHaveBeenCalled()
    expect(existsSync(lock)).toBe(true)
  })

  it('repairs an invalid regular cache blob under the digest lock', async () => {
    const root = await makeRoot()
    const file = blobPath(root)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, 'corrupt')
    let fetchCount = 0
    const result = await cachedDownload(
      'https://example.invalid/file',
      options(root),
      async () => {
        fetchCount++
        return bytes
      },
    )
    expect(result).toEqual(bytes)
    expect(fetchCount).toBe(1)
    await expect(fs.readFile(file)).resolves.toEqual(bytes)
  })

  it('rejects a downloaded integrity mismatch without publishing it', async () => {
    const root = await makeRoot()
    await expect(
      cachedDownload('https://example.invalid/file', options(root), async () =>
        Buffer.from('wrong bytes'),
      ),
    ).rejects.toBeInstanceOf(DownloadIntegrityError)
    expect(existsSync(blobPath(root))).toBe(false)
  })

  it('still verifies the response when the cache root cannot be created', async () => {
    const root = await makeRoot()
    const file = path.join(root, 'existing-file')
    await fs.writeFile(file, 'keep')
    await expect(
      cachedDownload(
        'invalid URL with private information',
        options(file),
        async () => Buffer.from('wrong'),
      ),
    ).rejects.toThrow('digest mismatch for <invalid URL>')
    expect(await fs.readFile(file, 'utf8')).toBe('keep')
  })

  it.each(['ENOENT', 'EACCES'])(
    'refetches verified bytes if reading the cached blob fails with %s',
    async code => {
      const root = await makeRoot()
      const blob = blobPath(root)
      await fs.mkdir(path.dirname(blob), { recursive: true })
      await fs.writeFile(blob, bytes)
      const read = fs.readFile.bind(fs)
      // Model a concurrent eviction or access change after lstat succeeds.
      vi.spyOn(fs, 'readFile').mockImplementation(async (file, options) => {
        if (file === blob) {
          throw Object.assign(new Error('blob unavailable'), { code })
        }
        return await read(file, options)
      })
      const fetch = vi.fn(async () => bytes)
      await expect(
        cachedDownload('https://example.test/file', options(root), fetch),
      ).resolves.toEqual(bytes)
      expect(fetch).toHaveBeenCalledOnce()
    },
  )

  it.each(['v1', 'blob', 'lock'])(
    'falls back to verified bytes when the %s path cannot be inspected',
    async kind => {
      const root = await makeRoot()
      const lock = lockPath(root)
      // The lock must exist for the contender to inspect it.
      if (kind === 'lock') {
        await fs.mkdir(lock, { recursive: true })
      }
      const target =
        kind === 'blob'
          ? blobPath(root)
          : kind === 'lock'
            ? lock
            : path.join(root, 'v1')
      const lstat = fs.lstat.bind(fs)
      vi.spyOn(fs, 'lstat').mockImplementation(async (filename, options) => {
        if (filename === target) {
          throw Object.assign(new Error('access denied'), { code: 'EACCES' })
        }
        return await lstat(filename, options)
      })
      const fetch = vi.fn(async () => bytes)
      await expect(
        cachedDownload('https://example.test/file', options(root), fetch),
      ).resolves.toEqual(bytes)
      expect(fetch).toHaveBeenCalledOnce()
      expect(existsSync(blobPath(root))).toBe(false)
    },
  )

  it('retries the download lock if its owner released it between mkdir and inspection', async () => {
    const root = await makeRoot()
    const lock = lockPath(root)
    await fs.mkdir(lock, { recursive: true })
    const lstat = fs.lstat.bind(fs)
    let released = false
    vi.spyOn(fs, 'lstat').mockImplementation(async (filename, options) => {
      if (filename === lock && !released) {
        await fs.rmdir(lock)
        released = true
      }
      return await lstat(filename, options)
    })
    await expect(
      cachedDownload(
        'https://example.test/file',
        options(root),
        async () => bytes,
      ),
    ).resolves.toEqual(bytes)
    expect(await fs.readFile(blobPath(root))).toEqual(bytes)
    expect(existsSync(lock)).toBe(false)
  })

  it('preserves a cache entry replaced with a directory while checking its contents', async () => {
    const root = await makeRoot()
    const blob = blobPath(root)
    await fs.mkdir(path.dirname(blob), { recursive: true })
    await fs.writeFile(blob, 'corrupt')
    const read = fs.readFile.bind(fs)
    vi.spyOn(fs, 'readFile').mockImplementation(async (file, options) => {
      const contents = await read(file, options)
      if (file === blob && existsSync(lockPath(root))) {
        await fs.unlink(blob)
        await fs.mkdir(blob)
      }
      return contents
    })
    const fetch = vi.fn(async () => bytes)
    await expect(
      cachedDownload('https://example.test/file', options(root), fetch),
    ).resolves.toEqual(bytes)
    expect((await fs.stat(blob)).isDirectory()).toBe(true)
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('leaves a replacement file at the lock path alone', async () => {
    const root = await makeRoot()
    const lock = lockPath(root)
    await expect(
      cachedDownload('https://example.test/file', options(root), async () => {
        await fs.rm(lock, { recursive: true })
        await fs.writeFile(lock, 'replacement')
        return bytes
      }),
    ).resolves.toEqual(bytes)
    expect(await fs.readFile(lock, 'utf8')).toBe('replacement')
  })

  it('coalesces concurrent misses into one fetch', async () => {
    const root = await makeRoot()
    let fetchCount = 0
    const fetchBytes = async () => {
      fetchCount++
      await new Promise(resolve => setTimeout(resolve, 30))
      return bytes
    }
    const results = await Promise.all([
      cachedDownload('https://example.invalid/file', options(root), fetchBytes),
      cachedDownload('https://example.invalid/file', options(root), fetchBytes),
    ])
    expect(results).toEqual([bytes, bytes])
    expect(fetchCount).toBe(1)
  })

  it('falls back after lock timeout without removing the owner lock', async () => {
    const root = await makeRoot()
    const lock = lockPath(root)
    await fs.mkdir(path.dirname(lock), { recursive: true })
    await fs.mkdir(lock)
    const owner = path.join(lock, '.owner')
    await fs.writeFile(owner, 'another process')
    let fetchCount = 0
    const result = await cachedDownload(
      'https://example.invalid/file',
      options(root, { lockTimeoutMs: 5, lockPollMs: 1 }),
      async () => {
        fetchCount++
        return bytes
      },
    )
    expect(result).toEqual(bytes)
    expect(fetchCount).toBe(1)
    await expect(fs.readFile(owner, 'utf8')).resolves.toBe('another process')
    expect(existsSync(blobPath(root))).toBe(false)
  })

  it('falls back when cache publication fails and cleans its temp and lock', async () => {
    const root = await makeRoot()
    vi.spyOn(fs, 'rename').mockRejectedValueOnce(
      new Error('simulated rename failure'),
    )
    let fetchCount = 0
    await expect(
      cachedDownload(
        'https://example.invalid/file',
        options(root),
        async () => {
          fetchCount++
          return bytes
        },
      ),
    ).resolves.toEqual(bytes)
    expect(fetchCount).toBe(1)
    expect(existsSync(blobPath(root))).toBe(false)
    expect(await fs.readdir(path.join(root, 'v1', 'tmp'))).toEqual([])
    expect(await fs.readdir(path.join(root, 'v1', 'locks'))).toEqual([])
  })

  it('does not traverse a symlink cache root', async () => {
    const root = await makeRoot()
    const outside = path.join(root, 'outside')
    const link = path.join(root, 'cache-link')
    await fs.mkdir(outside)
    await fs.symlink(outside, link, 'dir')
    let fetchCount = 0
    const result = await cachedDownload(
      'https://example.invalid/file',
      options(link),
      async () => {
        fetchCount++
        return bytes
      },
    )
    expect(result).toEqual(bytes)
    expect(fetchCount).toBe(1)
    expect(await fs.readdir(outside)).toEqual([])
  })

  it('does not follow or replace a symlink blob entry', async () => {
    const root = await makeRoot()
    const outside = path.join(root, 'outside.bin')
    const file = blobPath(root)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(outside, 'outside data')
    await fs.symlink(outside, file)
    const result = await cachedDownload(
      'https://example.invalid/file',
      options(root),
      async () => bytes,
    )
    expect(result).toEqual(bytes)
    await expect(fs.readFile(outside, 'utf8')).resolves.toBe('outside data')
    expect((await fs.lstat(file)).isSymbolicLink()).toBe(true)
  })

  it('does not traverse a symlinked restored blob directory', async () => {
    const root = await makeRoot()
    const outside = path.join(root, 'outside')
    await fs.mkdir(path.join(root, 'v1'))
    await fs.mkdir(outside)
    await fs.symlink(outside, path.join(root, 'v1', 'blobs'), 'dir')
    const result = await cachedDownload(
      'https://example.invalid/file',
      options(root),
      async () => bytes,
    )
    expect(result).toEqual(bytes)
    expect(await fs.readdir(outside)).toEqual([])
  })

  it('keeps a replacement lock owned by another process', async () => {
    const root = await makeRoot()
    const lock = lockPath(root)
    let fetchCount = 0
    const result = await cachedDownload(
      'https://example.invalid/file',
      options(root),
      async () => {
        fetchCount++
        await fs.unlink(path.join(lock, '.owner'))
        await fs.rmdir(lock)
        await fs.mkdir(lock)
        await fs.writeFile(path.join(lock, '.owner'), 'another-owner')
        return bytes
      },
    )
    expect(result).toEqual(bytes)
    expect(fetchCount).toBe(1)
    await expect(fs.readFile(path.join(lock, '.owner'), 'utf8')).resolves.toBe(
      'another-owner',
    )
  })

  it('rejects invalid digest options before calling the fetcher', async () => {
    await expect(
      cachedDownload(
        'https://example.invalid/file',
        options(await makeRoot(), { digest: '../outside' }),
        fetchAgain,
      ),
    ).rejects.toThrow('Invalid sha256 download digest')
  })

  it('supports sha512 content addressing', async () => {
    const root = await makeRoot()
    const sha512 = createHash('sha512').update(bytes).digest('hex')
    const result = await cachedDownload(
      'https://example.invalid/file',
      { algorithm: 'sha512', digest: sha512, cacheRoot: root },
      async () => bytes,
    )
    expect(result).toEqual(bytes)
    await expect(
      fs.readFile(path.join(root, 'v1', 'blobs', 'sha512', sha512)),
    ).resolves.toEqual(bytes)
  })

  it('rejects invalid cache limits and lock timing before accessing the cache', async () => {
    const digest = 'a'.repeat(64)
    await Promise.all(
      [-1, Number.NaN, Number.POSITIVE_INFINITY, 1.5].map(maxBytes =>
        expect(
          cachedDownload(
            'https://example.test/artifact',
            { algorithm: 'sha256', digest, maxBytes },
            async () => Buffer.from('bytes'),
          ),
        ).rejects.toThrow('maxBytes must be a non-negative safe integer'),
      ),
    )
    await expect(
      cachedDownload(
        'https://example.test/artifact',
        { algorithm: 'sha256', digest, lockTimeoutMs: -1 },
        async () => Buffer.from('bytes'),
      ),
    ).rejects.toThrow('lockTimeoutMs must be a non-negative number')
    await expect(
      cachedDownload(
        'https://example.test/artifact',
        { algorithm: 'sha256', digest, lockPollMs: 0 },
        async () => Buffer.from('bytes'),
      ),
    ).rejects.toThrow('lockPollMs must be a positive number')
  })

  it('normalizes supported digests and rejects malformed algorithms and lengths', () => {
    expect(validateDownloadDigest('sha256', 'A'.repeat(64))).toBe(
      'a'.repeat(64),
    )
    expect(validateDownloadDigest('sha512', 'B'.repeat(128))).toBe(
      'b'.repeat(128),
    )
    expect(() =>
      validateDownloadDigest('sha1' as 'sha256', 'a'.repeat(40)),
    ).toThrow('Unsupported download digest algorithm')
    expect(() => validateDownloadDigest('sha256', 'z'.repeat(64))).toThrow(
      'Invalid sha256 download digest',
    )
    expect(hashDownloadBytes(Buffer.from('bytes'), 'sha256')).toBe(
      createHash('sha256').update('bytes').digest('hex'),
    )
  })

  it('uses verified bytes and releases a partial lock when the owner file cannot be written', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-cache-owner-'))
    const bytes = Buffer.from('pinned fixture')
    const digest = hashDownloadBytes(bytes, 'sha256')
    const write = vi
      .spyOn(fs, 'writeFile')
      .mockRejectedValueOnce(
        Object.assign(new Error('disk full'), { code: 'ENOSPC' }),
      )
    const fetch = vi.fn(async () => bytes)
    try {
      const options = { cacheRoot: root, algorithm: 'sha256' as const, digest }
      expect(
        await cachedDownload('https://example.test/blob', options, fetch),
      ).toEqual(bytes)
      expect(await fs.readdir(path.join(root, 'v1', 'locks'))).toEqual([])
      expect(
        await cachedDownload('https://example.test/blob', options, fetch),
      ).toEqual(bytes)
      expect(
        await cachedDownload('https://example.test/blob', options, fetch),
      ).toEqual(bytes)
      expect(fetch).toHaveBeenCalledTimes(2)
    } finally {
      write.mockRestore()
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('refetches when a corrupt blob cannot be removed and still checks the network digest', async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'socket-cache-repair-'),
    )
    const bytes = Buffer.from('original')
    const digest = hashDownloadBytes(bytes, 'sha256')
    const blob = path.join(root, 'v1', 'blobs', 'sha256', digest)
    const options = { cacheRoot: root, algorithm: 'sha256' as const, digest }
    try {
      await fs.mkdir(path.dirname(blob), { recursive: true })
      await fs.writeFile(blob, 'corrupt')
      const unlink = vi
        .spyOn(fs, 'unlink')
        .mockRejectedValueOnce(
          Object.assign(new Error('access denied'), { code: 'EACCES' }),
        )
      try {
        await expect(
          cachedDownload('https://example.test/blob', options, async () =>
            Buffer.from('wrong response'),
          ),
        ).rejects.toBeInstanceOf(DownloadIntegrityError)
        expect(await fs.readFile(blob, 'utf8')).toBe('corrupt')
      } finally {
        unlink.mockRestore()
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('releases the download lock after a network failure so a retry can populate the cache', async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'socket-cache-offline-'),
    )
    const bytes = Buffer.from('pinned fixture')
    const options = {
      cacheRoot: root,
      algorithm: 'sha256' as const,
      digest: hashDownloadBytes(bytes, 'sha256'),
    }
    const error = new Error('offline')
    const fetch = vi.fn(async () => bytes).mockRejectedValueOnce(error)
    try {
      await expect(
        cachedDownload('https://example.test/blob', options, fetch),
      ).rejects.toBe(error)
      expect(await fs.readdir(path.join(root, 'v1', 'locks'))).toEqual([])
      expect(
        await cachedDownload('https://example.test/blob', options, fetch),
      ).toEqual(bytes)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('rejects oversized responses before publishing verified bytes', async () => {
    const root = await makeRoot()
    await expect(
      cachedDownload(
        'https://example.test/oversized',
        options(root, { maxBytes: bytes.length - 1 }),
        async () => bytes,
      ),
    ).rejects.toThrow(`exceed the ${bytes.length - 1}-byte limit`)
    expect(existsSync(blobPath(root))).toBe(false)
  })

  it('repairs an oversized cached blob before returning verified bytes', async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'download-cache-oversized-'),
    )
    const bytes = Buffer.from('small')
    const digest = createHash('sha256').update(bytes).digest('hex')
    const blob = path.join(root, 'v1', 'blobs', 'sha256', digest)
    await fs.mkdir(path.dirname(blob), { recursive: true })
    await fs.writeFile(blob, 'too large')
    try {
      await expect(
        cachedDownload(
          'https://example.test/oversized-cache',
          {
            algorithm: 'sha256',
            digest,
            maxBytes: bytes.length,
            cacheRoot: root,
          },
          async () => bytes,
        ),
      ).resolves.toEqual(bytes)
      await expect(fs.readFile(blob)).resolves.toEqual(bytes)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'uses verified download bytes when the cache directory cannot be created',
    async () => {
      const root = await makeRoot()
      await fs.chmod(root, 0o500)
      try {
        const fetch = vi.fn(async () => bytes)
        await expect(
          cachedDownload(
            'https://example.test/read-only-cache',
            options(root),
            fetch,
          ),
        ).resolves.toEqual(bytes)
        expect(fetch).toHaveBeenCalledOnce()
        expect(existsSync(blobPath(root))).toBe(false)
      } finally {
        await fs.chmod(root, 0o700)
      }
    },
  )

  it('uses verified bytes when a cached entry is a directory', async () => {
    const parent = await fs.mkdtemp(
      path.join(os.tmpdir(), 'download-cache-entry-'),
    )
    const root = path.join(parent, 'cache')
    const bytes = Buffer.from('verified fallback')
    const digest = createHash('sha256').update(bytes).digest('hex')
    const blob = path.join(root, 'v1', 'blobs', 'sha256', digest)
    await fs.mkdir(blob, { recursive: true })
    try {
      await expect(
        cachedDownload(
          'https://example.test/directory-cache-entry',
          { algorithm: 'sha256', digest, cacheRoot: root },
          async () => bytes,
        ),
      ).resolves.toEqual(bytes)
    } finally {
      await fs.rm(parent, { recursive: true, force: true })
    }
  })

  it('uses verified bytes when the digest lock path is unsafe', async () => {
    const parent = await fs.mkdtemp(
      path.join(os.tmpdir(), 'download-cache-lock-'),
    )
    const root = path.join(parent, 'cache')
    const bytes = Buffer.from('verified lock fallback')
    const digest = createHash('sha256').update(bytes).digest('hex')
    const lock = path.join(root, 'v1', 'locks', `sha256-${digest}.lock`)
    await fs.mkdir(path.dirname(lock), { recursive: true })
    await fs.writeFile(lock, 'not a directory')
    try {
      await expect(
        cachedDownload(
          'https://example.test/unsafe-lock',
          { algorithm: 'sha256', digest, cacheRoot: root },
          async () => bytes,
        ),
      ).resolves.toEqual(bytes)
    } finally {
      await fs.rm(parent, { recursive: true, force: true })
    }
  })

  it('serves a verified response when cache publication cannot create its temporary blob', async () => {
    const parent = await fs.mkdtemp(
      path.join(os.tmpdir(), 'download-cache-temp-'),
    )
    const root = path.join(parent, 'cache')
    const bytes = Buffer.from('valid response despite cache failure')
    const digest = createHash('sha256').update(bytes).digest('hex')
    const tempRoot = path.join(root, 'v1', 'tmp')
    await fs.mkdir(path.dirname(tempRoot), { recursive: true })
    await fs.writeFile(tempRoot, 'not a directory')
    try {
      await expect(
        cachedDownload(
          'https://example.test/no-temp-dir',
          { algorithm: 'sha256', digest, cacheRoot: root },
          async () => bytes,
        ),
      ).resolves.toEqual(bytes)
    } finally {
      await fs.rm(parent, { recursive: true, force: true })
    }
  })
})
