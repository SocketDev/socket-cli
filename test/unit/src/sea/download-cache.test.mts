import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import {
  DownloadIntegrityError,
  cachedDownload,
  hashDownloadBytes,
  validateDownloadDigest,
} from '../../../../src/sea/download-cache.mts'

describe('verified download cache identities', () => {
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

  it('downloads once, verifies bytes, and reuses the immutable digest cache', async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'download-cache-valid-'),
    )
    const bytes = Buffer.from('pinned fixture')
    const digest = createHash('sha256').update(bytes).digest('hex')
    let calls = 0
    const fetchBytes = async () => {
      calls += 1
      return Buffer.from(bytes)
    }
    try {
      const options = { algorithm: 'sha256' as const, digest, cacheRoot: root }
      await expect(
        cachedDownload('https://example.test/a.tgz', options, fetchBytes),
      ).resolves.toEqual(bytes)
      await expect(
        cachedDownload('https://example.test/a.tgz', options, fetchBytes),
      ).resolves.toEqual(bytes)
      expect(calls).toBe(1)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('rejects bad bytes and invalid sizes instead of caching an unverified artifact', async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'download-cache-reject-'),
    )
    const bytes = Buffer.from('wrong')
    const digest = createHash('sha256').update('expected').digest('hex')
    try {
      await expect(
        cachedDownload(
          'https://example.test/private?token=secret',
          { algorithm: 'sha256', digest, cacheRoot: root },
          async () => bytes,
        ),
      ).rejects.toBeInstanceOf(DownloadIntegrityError)
      await expect(
        cachedDownload(
          'https://example.test/oversized',
          {
            algorithm: 'sha256',
            digest: createHash('sha256').update(bytes).digest('hex'),
            maxBytes: 2,
            cacheRoot: root,
          },
          async () => bytes,
        ),
      ).rejects.toThrow('exceed the 2-byte limit')
      await expect(
        fs.lstat(path.join(root, 'v1', 'sha256')),
      ).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('falls back to a verified download when the cache root is a symlink', async () => {
    const parent = await fs.mkdtemp(
      path.join(os.tmpdir(), 'download-cache-link-'),
    )
    const root = path.join(parent, 'cache')
    const outside = path.join(parent, 'outside')
    const bytes = Buffer.from('verified outside cache')
    const digest = createHash('sha256').update(bytes).digest('hex')
    await fs.mkdir(outside)
    await fs.symlink(outside, root, 'dir')
    try {
      await expect(
        cachedDownload(
          'https://example.test/artifact',
          { algorithm: 'sha256', digest, cacheRoot: root },
          async () => bytes,
        ),
      ).resolves.toEqual(bytes)
      await expect(fs.readdir(outside)).resolves.toEqual([])
    } finally {
      await fs.rm(parent, { recursive: true, force: true })
    }
  })

  it('replaces a corrupt cached blob after acquiring its digest lock', async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'download-cache-repair-'),
    )
    const bytes = Buffer.from('restored pinned bytes')
    const digest = createHash('sha256').update(bytes).digest('hex')
    const blob = path.join(root, 'v1', 'blobs', 'sha256', digest)
    await fs.mkdir(path.dirname(blob), { recursive: true })
    await fs.writeFile(blob, 'corrupt')
    let calls = 0
    try {
      await expect(
        cachedDownload(
          'https://example.test/repaired',
          { algorithm: 'sha256', digest, cacheRoot: root },
          async () => {
            calls += 1
            return bytes
          },
        ),
      ).resolves.toEqual(bytes)
      expect(calls).toBe(1)
      await expect(fs.readFile(blob)).resolves.toEqual(bytes)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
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

  it('uses verified bytes when another process holds the cache lock too long', async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'download-cache-busy-'),
    )
    const bytes = Buffer.from('valid uncached response')
    const digest = createHash('sha256').update(bytes).digest('hex')
    const lock = path.join(root, 'v1', 'locks', `sha256-${digest}.lock`)
    await fs.mkdir(lock, { recursive: true })
    await fs.writeFile(path.join(lock, '.owner'), 'another process')
    try {
      await expect(
        cachedDownload(
          'https://example.test/busy',
          { algorithm: 'sha256', digest, cacheRoot: root, lockTimeoutMs: 0 },
          async () => bytes,
        ),
      ).resolves.toEqual(bytes)
      await expect(
        fs.readFile(path.join(lock, '.owner'), 'utf8'),
      ).resolves.toBe('another process')
    } finally {
      await fs.rm(root, { recursive: true, force: true })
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
