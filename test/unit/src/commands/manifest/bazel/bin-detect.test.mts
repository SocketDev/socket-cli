import {
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resolveBazelBinary } from '../../../../../../src/commands/manifest/bazel/bin-detect.mts'
import { getBazelEnvironment } from '../../../../../../src/commands/manifest/bazel/process.mts'
import { isSea } from '../../../../../../src/sea/runtime.mts'

vi.mock('../../../../../../src/sea/runtime.mts', () => ({
  isSea: vi.fn(() => false),
}))
vi.mock(
  '../../../../../../src/commands/manifest/bazel/process.mts',
  async importOriginal => {
    const actual =
      await importOriginal<
        typeof import('../../../../../../src/commands/manifest/bazel/process.mts')
      >()
    return { ...actual, isNodeScript: vi.fn(actual.isNodeScript) }
  },
)

describe('resolveBazelBinary', () => {
  let cwd: string

  beforeEach(() => {
    vi.mocked(isSea).mockReturnValue(false)
    cwd = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'bazel binaries ')))
  })

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5 })
  })

  function install(name: string): string {
    const bin = path.join(
      cwd,
      `${name}${process.platform === 'win32' ? '.exe' : ''}`,
    )
    // The resolver only checks the path, permissions and shebang.
    writeFileSync(bin, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    return bin
  }

  it('resolves an explicit path relative to the scan directory', async () => {
    const bin = install('bazel')
    const resolved = await resolveBazelBinary(
      path.basename(bin),
      getBazelEnvironment(),
      cwd,
    )
    expect(statSync(resolved).ino).toBe(statSync(bin).ino)
  })

  it('preserves an explicit executable outside PATH', async () => {
    const bin = install('selected')
    const resolved = await resolveBazelBinary(
      bin,
      getBazelEnvironment({ PATH: '' }),
      cwd,
    )
    expect(statSync(resolved).ino).toBe(statSync(bin).ino)
  })

  it('prefers Bazelisk over Bazel', async () => {
    const bazelisk = install('bazelisk')
    install('bazel')
    const resolved = await resolveBazelBinary(
      undefined,
      getBazelEnvironment({ PATH: cwd }),
      cwd,
    )
    expect(statSync(resolved).ino).toBe(statSync(bazelisk).ino)
  })

  it('falls back to Bazel when Bazelisk is absent', async () => {
    const bazel = install('bazel')
    const resolved = await resolveBazelBinary(
      undefined,
      getBazelEnvironment({ PATH: cwd }),
      cwd,
    )
    expect(statSync(resolved).ino).toBe(statSync(bazel).ino)
  })

  it('finds tools in a quoted PATH entry', async () => {
    const bazel = install('bazel')
    const resolved = await resolveBazelBinary(
      undefined,
      getBazelEnvironment({ PATH: `"${cwd}"` }),
      os.tmpdir(),
    )
    expect(statSync(resolved).ino).toBe(statSync(bazel).ino)
  })

  it('reports missing tools', async () => {
    await expect(
      resolveBazelBinary(undefined, getBazelEnvironment({ PATH: cwd }), cwd),
    ).rejects.toThrow(/Could not find bazelisk or bazel/)
    await expect(
      resolveBazelBinary(path.join(cwd, 'missing'), getBazelEnvironment(), cwd),
    ).rejects.toThrow(/--bazel path does not exist/)
  })

  it('requires a configured native binary in the standalone build', async () => {
    vi.mocked(isSea).mockReturnValue(true)

    await expect(resolveBazelBinary(undefined, {}, cwd)).rejects.toThrow(
      /Bazel is not bundled/,
    )
  })

  it('uses the configured native binary and rejects a JavaScript launcher in standalone mode', async () => {
    vi.mocked(isSea).mockReturnValue(true)
    const native = install('bazel')
    await expect(
      resolveBazelBinary(undefined, { SOCKET_CLI_BAZEL_PATH: native }, cwd),
    ).resolves.toBe(native)
    await expect(resolveBazelBinary(process.execPath, {}, cwd)).rejects.toThrow(
      'cannot launch Bazel through a JavaScript launcher',
    )
  })

  it('validates the standalone override and refuses Bazelisk', async () => {
    vi.mocked(isSea).mockReturnValue(true)

    await expect(
      resolveBazelBinary(undefined, { SOCKET_CLI_BAZEL_PATH: 'missing' }, cwd),
    ).rejects.toThrow(/missing or not executable/)

    const bazelisk = install('bazelisk')
    await expect(resolveBazelBinary(bazelisk, {}, cwd)).rejects.toThrow(
      /will not use Bazelisk/,
    )
  })
})
