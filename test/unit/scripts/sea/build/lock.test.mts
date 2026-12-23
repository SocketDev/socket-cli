import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { acquireBuildLock } from '../../../../../scripts/sea/build/lock.mts'

const directories: string[] = []

afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map(directory => fs.rm(directory, { recursive: true, force: true })),
  )
})

describe('SEA build lock lifecycle', () => {
  it('creates parent directories and releases its lock once', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sea-build-lock-'))
    directories.push(root)
    const lockPath = path.join(root, 'nested', 'build.lock')

    const release = await acquireBuildLock(lockPath)
    await expect(fs.stat(lockPath)).resolves.toMatchObject({
      isDirectory: expect.any(Function),
    })
    await release()
    await release()

    await expect(fs.stat(lockPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('propagates filesystem errors when the lock directory cannot be created', async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'sea-build-lock-error-'),
    )
    directories.push(root)
    const lockPath = path.join(root, 'build.lock')
    const denied = Object.assign(new Error('Access denied'), { code: 'EACCES' })
    const mkdir = fs.mkdir.bind(fs)
    const spy = vi
      .spyOn(fs, 'mkdir')
      .mockImplementation((filename, options) =>
        filename === lockPath
          ? Promise.reject(denied)
          : mkdir(filename, options),
      )
    try {
      await expect(acquireBuildLock(lockPath)).rejects.toBe(denied)
    } finally {
      spy.mockRestore()
    }
  })

  it('rejects an existing lock without removing it', async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'sea-build-lock-held-'),
    )
    directories.push(root)
    const lockPath = path.join(root, 'build.lock')
    await fs.mkdir(lockPath)
    await fs.writeFile(path.join(lockPath, 'owner'), 'another build')

    await expect(acquireBuildLock(lockPath)).rejects.toThrow(
      `SEA build lock is already held: ${lockPath}`,
    )
    await expect(
      fs.readFile(path.join(lockPath, 'owner'), 'utf8'),
    ).resolves.toBe('another build')
  })
})
