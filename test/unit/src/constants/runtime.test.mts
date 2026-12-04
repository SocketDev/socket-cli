import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  getIpc,
  kInternalsSymbol,
  runtimeConstantsAttribs,
} from '../../../../src/constants/runtime.mts'

let directory: string

vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return {
    ...fs,
    // Keep installed copies in common system directories out of these tests.
    statSync: (filename: string, options?: { throwIfNoEntry?: boolean }) =>
      filename.startsWith(directory + path.sep)
        ? fs.statSync(filename, options)
        : undefined,
  }
})

describe('pnpm executable discovery', () => {
  const binName = process.platform === 'win32' ? 'pnpm.CMD' : 'pnpm'

  beforeEach(() => {
    directory = mkdtempSync(path.join(os.tmpdir(), 'socket-real-pnpm-'))
    vi.stubEnv('PATHEXT', '.CMD')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(directory, { force: true, recursive: true })
  })

  function addCandidate(folder: string, mode: number): string {
    const candidateDir = path.join(directory, folder)
    mkdirSync(candidateDir)
    const candidate = path.join(candidateDir, binName)
    writeFileSync(candidate, '')
    chmodSync(candidate, mode)
    return candidate
  }

  it.skipIf(process.platform === 'win32')(
    'skips a pnpm file without execute permission',
    () => {
      const nonExecutable = addCandidate('non-executable', 0o644)
      const executable = addCandidate('executable', 0o755)
      vi.stubEnv(
        'PATH',
        [nonExecutable, executable]
          .map(file => path.dirname(file))
          .join(path.delimiter),
      )

      expect(runtimeConstantsAttribs.getters.pnpmExecPath()).toBe(executable)
    },
  )

  it.each([
    'shadow-bin',
    'shadow-npm-bin',
    'shadow-pnpm-bin',
    'shadow-yarn-bin',
  ])('skips %s when a real pnpm is available', shadowDir => {
    const shadow = addCandidate(shadowDir, 0o755)
    const executable = addCandidate('executable', 0o755)
    vi.stubEnv(
      'PATH',
      [shadow, executable].map(file => path.dirname(file)).join(path.delimiter),
    )

    expect(runtimeConstantsAttribs.getters.pnpmExecPath()).toBe(executable)
  })
})

describe('runtime constant initialization', () => {
  it('sorts and freezes constant metadata while caching lazy undefined values', () => {
    const getter = vi.fn(() => undefined)
    const constants = runtimeConstantsAttribs.internals.createConstantsObject(
      { ZED: 'last', ALPHA: 'first' },
      {
        getters: { optional: getter },
        internals: { marker: 'runtime-test' },
      },
    )
    const internals = constants[constants.kInternalsSymbol]

    expect(Object.keys(constants)).toEqual(['ALPHA', 'ZED', 'optional'])
    expect(Object.keys(internals.attributes.props)).toEqual(['ALPHA', 'ZED'])
    expect(Object.isFrozen(constants)).toBe(true)
    expect(getter).not.toHaveBeenCalled()
    expect(constants.optional).toBeUndefined()
    expect(constants.optional).toBeUndefined()
    expect(getter).toHaveBeenCalledOnce()
    expect(internals.lazyGetterStats.initialized.has('optional')).toBe(true)
    expect(internals.marker).toBe('runtime-test')
    expect(kInternalsSymbol in constants).toBe(true)
  })

  it('resolves an empty immutable IPC object when no parent process is available', async () => {
    const ipc = await getIpc()

    expect(ipc).toEqual({})
    expect(Object.isFrozen(ipc)).toBe(true)
    await expect(getIpc('missing')).resolves.toBeUndefined()
  })
})
