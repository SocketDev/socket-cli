import { EventEmitter } from 'node:events'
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

  it('falls back to command names when PATH contains no usable executables', () => {
    vi.stubEnv('PATH', path.delimiter + directory + path.delimiter)
    expect(runtimeConstantsAttribs.getters.npmExecPath()).toBe('npm')
    expect(runtimeConstantsAttribs.getters.pnpmExecPath()).toBe('pnpm')
  })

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

  it('accepts the first parent handshake and exposes its frozen values by key', async () => {
    const events = new EventEmitter()
    const child = Object.assign(Object.create(process), {
      once: events.once.bind(events),
      removeListener: events.removeListener.bind(events),
      send: vi.fn(),
    })
    vi.stubGlobal('process', child)
    try {
      vi.resetModules()
      const { getIpc: receive } = await import(
        '../../../../src/constants/runtime.mts'
      )
      const result = receive('command')
      events.emit('message', { SOCKET_IPC_HANDSHAKE: { command: 'install' } })
      events.emit('message', { SOCKET_IPC_HANDSHAKE: { command: 'ignored' } })
      await expect(result).resolves.toBe('install')
      expect(Object.isFrozen(await receive())).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('resolves an empty immutable IPC object when no parent process is available', async () => {
    vi.stubGlobal(
      'process',
      Object.assign(Object.create(process), { send: undefined }),
    )
    try {
      const ipc = await getIpc()
      expect(ipc).toEqual({})
      expect(Object.isFrozen(ipc)).toBe(true)
      await expect(getIpc('missing')).resolves.toBeUndefined()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
