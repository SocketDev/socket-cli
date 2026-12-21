import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { expect, it, onTestFinished, vi } from 'vitest'

import { applyOptimizationFiles } from '../../../../../src/commands/optimize/optimization-transaction.mts'
import { logger } from '../../../../../src/utils/logger.mts'

async function fixture() {
  const cwd = await fs.mkdtemp(
    path.join(os.tmpdir(), 'socket-optimize-transaction-'),
  )
  onTestFinished(() => fs.rm(cwd, { force: true, recursive: true }))
  const manifest = {
    filename: path.join(cwd, 'package.json'),
    before: '{}\r\n',
    after: '{"private":true}\r\n',
  }
  const yaml = {
    filename: path.join(cwd, 'pnpm-workspace.yaml'),
    before: undefined,
    after: 'packages: []\n',
  }
  const lock = {
    filename: path.join(cwd, 'pnpm-lock.yaml'),
    before: Buffer.from('original lock\n'),
  }
  await Promise.all([
    fs.writeFile(manifest.filename, manifest.before),
    fs.writeFile(lock.filename, lock.before),
  ])
  return { lock, manifest, yaml }
}

it('restores earlier writes when a later file has changed since planning', async () => {
  const { lock, manifest, yaml } = await fixture()
  await fs.writeFile(yaml.filename, '# user settings\n')
  const install = vi.fn()
  const result = await applyOptimizationFiles([manifest, yaml], {
    lock,
    install,
  })
  expect(result).toMatchObject({
    ok: false,
    cause: expect.stringContaining(yaml.filename),
  })
  expect(install).not.toHaveBeenCalled()
  expect(await fs.readFile(manifest.filename, 'utf8')).toBe(manifest.before)
  expect(await fs.readFile(yaml.filename, 'utf8')).toBe('# user settings\n')
})

it('preserves a user edit made while staging a replacement', async () => {
  const { manifest } = await fixture()
  const write = fs.writeFile.bind(fs)
  const userEdit = '{"description":"User edit"}\n'
  const stagedWrite = vi
    .spyOn(fs, 'writeFile')
    .mockImplementationOnce(async (...args) => {
      await write(...args)
      await write(manifest.filename, userEdit)
    })
  try {
    const result = await applyOptimizationFiles([manifest])
    expect(result).toMatchObject({
      ok: false,
      cause: expect.stringContaining('Changed since planning'),
    })
    expect(await fs.readFile(manifest.filename, 'utf8')).toBe(userEdit)
  } finally {
    stagedWrite.mockRestore()
  }
})

it('does not treat unreadable workspace data as a missing file', async () => {
  const { manifest, yaml } = await fixture()
  await fs.mkdir(yaml.filename)
  const result = await applyOptimizationFiles([manifest, yaml])
  expect(result).toMatchObject({
    ok: false,
    cause: expect.stringContaining('EISDIR'),
  })
  expect(await fs.readFile(manifest.filename, 'utf8')).toBe(manifest.before)
  expect((await fs.stat(yaml.filename)).isDirectory()).toBe(true)
})

it('removes new YAML and restores a manifest after an install failure', async () => {
  const { lock, manifest, yaml } = await fixture()
  const result = await applyOptimizationFiles([manifest, yaml], {
    lock,
    install: async () => {
      expect(await fs.readFile(yaml.filename, 'utf8')).toBe(yaml.after)
      throw new Error('install failed')
    },
  })
  expect(result).toMatchObject({ ok: false, cause: 'install failed' })
  expect(await fs.readFile(manifest.filename, 'utf8')).toBe(manifest.before)
  await expect(fs.stat(yaml.filename)).rejects.toHaveProperty('code', 'ENOENT')
})

it('preserves concurrent edits and provides the original bytes of a changed lockfile', async () => {
  const { lock, manifest, yaml } = await fixture()
  const result = await applyOptimizationFiles([manifest, yaml], {
    lock,
    install: async () => {
      await Promise.all([
        fs.writeFile(manifest.filename, 'user edit'),
        fs.writeFile(lock.filename, 'partial lock'),
      ])
      return { ok: false, message: 'resolver failed' }
    },
  })
  expect(result.ok).toBe(false)
  if (result.ok) {
    throw new Error('Expected a failed install')
  }
  expect(result.cause).toContain(manifest.filename)
  expect(result.cause).toContain(lock.filename)
  const backup = result.cause?.match(/pre-install copy is at (.+)\.$/u)?.[1]
  expect(backup).toBeDefined()
  onTestFinished(() =>
    fs.rm(path.dirname(backup!), { force: true, recursive: true }),
  )
  expect(await fs.readFile(backup!)).toEqual(lock.before)
  expect(await fs.readFile(lock.filename, 'utf8')).toBe('partial lock')
  expect(await fs.readFile(manifest.filename, 'utf8')).toBe('user edit')
  await expect(fs.stat(yaml.filename)).rejects.toHaveProperty('code', 'ENOENT')
})

it('applies verified files without running an install', async () => {
  const { manifest, yaml } = await fixture()
  expect((await applyOptimizationFiles([manifest, yaml])).ok).toBe(true)
  expect(await fs.readFile(manifest.filename, 'utf8')).toBe(manifest.after)
  expect(await fs.readFile(yaml.filename, 'utf8')).toBe(yaml.after)
})

it('creates new files on a filesystem without hard links and preserves a racing create', async () => {
  const { yaml } = await fixture()
  onTestFinished(() => vi.restoreAllMocks())
  vi.spyOn(fs, 'link').mockRejectedValue(
    Object.assign(new Error('unsupported'), { code: 'ENOTSUP' }),
  )
  expect(await applyOptimizationFiles([yaml])).toMatchObject({ ok: true })
  expect(await fs.readFile(yaml.filename, 'utf8')).toBe(yaml.after)
  await fs.unlink(yaml.filename)
  const copyFile = fs.copyFile.bind(fs)
  vi.spyOn(fs, 'copyFile').mockImplementationOnce(
    async (source, target, mode) => {
      await fs.writeFile(target, 'user settings')
      return await copyFile(source, target, mode)
    },
  )
  expect((await applyOptimizationFiles([yaml])).ok).toBe(false)
  expect(await fs.readFile(yaml.filename, 'utf8')).toBe('user settings')
})

it('rolls back a published file even when staging cleanup fails', async () => {
  const { lock, manifest } = await fixture()
  onTestFinished(() => vi.restoreAllMocks())
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
  vi.spyOn(fs, 'rm').mockRejectedValueOnce(new Error('cleanup denied'))
  const result = await applyOptimizationFiles([manifest], {
    lock,
    install: async () => ({ ok: false, message: 'installer failed' }),
  })
  expect(result).toMatchObject({ ok: false, cause: 'installer failed' })
  expect(await fs.readFile(manifest.filename, 'utf8')).toBe(manifest.before)
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('cleanup denied'))
})

it('publishes the ownership record only after a successful install', async () => {
  const { lock, manifest, yaml: receipt } = await fixture()
  const result = await applyOptimizationFiles([manifest], {
    lock,
    afterInstall: receipt,
    install: async () => {
      await expect(fs.stat(receipt.filename)).rejects.toHaveProperty(
        'code',
        'ENOENT',
      )
      return { ok: true, data: undefined }
    },
  })
  expect(result.ok).toBe(true)
  expect(await fs.readFile(receipt.filename, 'utf8')).toBe(receipt.after)
})

it('keeps the installed manifests and lockfile if a concurrent edit prevents recording ownership', async () => {
  const { lock, manifest, yaml: receipt } = await fixture()
  const result = await applyOptimizationFiles([manifest], {
    lock,
    afterInstall: receipt,
    install: async () => {
      await fs.writeFile(receipt.filename, 'user edit')
      await fs.writeFile(lock.filename, 'new lock')
      return { ok: true, data: undefined }
    },
  })
  expect(result).toMatchObject({
    ok: false,
    message: expect.stringContaining('Dependencies updated'),
    cause: expect.stringContaining(receipt.filename),
  })
  expect(await fs.readFile(receipt.filename, 'utf8')).toBe('user edit')
  expect(await fs.readFile(manifest.filename, 'utf8')).toBe(manifest.after)
  expect(await fs.readFile(lock.filename, 'utf8')).toBe('new lock')
})

it('refuses installation when the user changes the lockfile after planning', async () => {
  const { lock, manifest } = await fixture()
  await fs.writeFile(lock.filename, 'concurrent lockfile')
  const install = vi.fn()
  const result = await applyOptimizationFiles([manifest], { install, lock })
  expect(result).toMatchObject({
    ok: false,
    cause: expect.stringContaining(lock.filename),
  })
  expect(install).not.toHaveBeenCalled()
  expect(await fs.readFile(manifest.filename, 'utf8')).toBe(manifest.before)
  expect(await fs.readFile(lock.filename, 'utf8')).toBe('concurrent lockfile')
})

it('saves the original lockfile for recovery if installation deletes it', async () => {
  const { lock } = await fixture()
  const result = await applyOptimizationFiles([], {
    lock,
    install: async () => {
      await fs.unlink(lock.filename)
      return { ok: false, message: 'installer failed' }
    },
  })
  if (result.ok) {
    throw new Error('Expected installer failure')
  }
  const backup = result.cause?.match(/pre-install copy is at (.+)\.$/u)?.[1]
  expect(backup).toBeDefined()
  onTestFinished(() =>
    fs.rm(path.dirname(backup!), { force: true, recursive: true }),
  )
  expect(await fs.readFile(backup!)).toEqual(lock.before)
  await expect(fs.stat(lock.filename)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('reports both the failed install and a lockfile recovery error', async () => {
  const { lock, manifest } = await fixture()
  const result = await applyOptimizationFiles([manifest], {
    lock,
    install: async () => {
      const originalRead = fs.readFile.bind(fs)
      const spy = vi
        .spyOn(fs, 'readFile')
        .mockImplementation((filename, ...args) =>
          filename === lock.filename
            ? Promise.reject(
                Object.assign(new Error('access denied'), { code: 'EACCES' }),
              )
            : originalRead(filename, ...args),
        )
      onTestFinished(() => spy.mockRestore())
      return { ok: false, message: 'resolver unavailable' }
    },
  })
  expect(result).toMatchObject({
    ok: false,
    cause: expect.stringMatching(/resolver unavailable[\s\S]*access denied/u),
  })
  expect(await fs.readFile(manifest.filename, 'utf8')).toBe(manifest.before)
})
