import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'

import { afterEach, describe, expect, it, vi } from 'vitest'

const { mockWorker } = vi.hoisted(() => ({ mockWorker: vi.fn() }))

function mockCreateRequire(): (specifier: string) => unknown {
  return (specifier: string) =>
    specifier === 'node:sea' ? { isSea: () => true } : undefined
}

vi.mock('node:module', async importOriginal => {
  const actual = await importOriginal<typeof import('node:module')>()
  return {
    ...actual,
    createRequire: mockCreateRequire,
  }
})
vi.mock('node:worker_threads', () => ({ Worker: mockWorker }))

import {
  SEA_CAPABILITIES_PATH,
  SEA_RESOURCES_DIRECTORY,
} from '../../../src/sea/paths/archive.mts'
import { seaNativeToolPaths } from '../../../src/sea/paths/native-tools.mts'
import {
  assertEmbeddedToolAvailable,
  cleanupBundledTool,
  getBundledTool,
  getEmbeddedVfsPath,
  runEmbeddedJsTool,
} from '../../../src/sea/runtime.mts'

type SeaGlobal = typeof globalThis & { __socketSeaVfsRoot?: string }

const SYNP_CAPABILITIES = { available: ['synp'], unavailable: [] }

describe('embedded SEA tool capabilities', () => {
  let root: string | undefined
  const seaGlobal = globalThis as SeaGlobal
  const oldRoot = seaGlobal.__socketSeaVfsRoot

  afterEach(async () => {
    if (root) {
      await fs.rm(root, { recursive: true, force: true })
    }
    root = undefined
    if (oldRoot === undefined) {
      delete seaGlobal.__socketSeaVfsRoot
    } else {
      seaGlobal.__socketSeaVfsRoot = oldRoot
    }
    mockWorker.mockClear()
  })

  async function setup(manifest?: unknown): Promise<void> {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-sea-capabilities-'))
    seaGlobal.__socketSeaVfsRoot = root
    if (manifest !== undefined) {
      await fs.mkdir(path.join(root, SEA_RESOURCES_DIRECTORY), {
        recursive: true,
      })
      await fs.writeFile(
        path.join(root, SEA_CAPABILITIES_PATH),
        JSON.stringify(manifest),
      )
    }
  }

  async function stageSynpEntrypoint(): Promise<string> {
    const entrypoint = path.join(root!, 'tools/synp/bin/synp.js')
    await fs.mkdir(path.dirname(entrypoint), { recursive: true })
    await fs.writeFile(entrypoint, '')
    return entrypoint
  }

  it('fails closed with the recorded reason even when the entrypoint exists', async () => {
    await setup({
      available: [],
      unavailable: [
        {
          id: 'manifest-cdxgen-npm-lock-v3',
          reason: 'provenance is unverified',
        },
      ],
    })
    const entrypoint = path.join(root!, 'tools/cdxgen/sea-worker.js')
    await fs.mkdir(path.dirname(entrypoint), { recursive: true })
    await fs.writeFile(entrypoint, '')

    expect(() => assertEmbeddedToolAvailable('cdxgen')).toThrow(
      /provenance is unverified/,
    )
    await expect(runEmbeddedJsTool('cdxgen', [])).rejects.toThrow(
      /provenance is unverified/,
    )
    expect(mockWorker).not.toHaveBeenCalled()
  })

  it.each([undefined, { available: ['synp'] }, { available: 'cdxgen' }])(
    'rejects missing or malformed capabilities: %j',
    async manifest => {
      await setup(manifest)
      expect(() => assertEmbeddedToolAvailable('cdxgen')).toThrow(
        /capabilities are missing or invalid/,
      )
    },
  )

  it('allows the matching stable capability identifier', async () => {
    await setup({
      available: ['manifest-cdxgen-yarn-classic'],
      unavailable: [],
    })
    expect(() => assertEmbeddedToolAvailable('cdxgen')).not.toThrow()
  })

  it('resolves paths within the VFS and rejects paths escaping the archive root', async () => {
    await setup()
    expect(getEmbeddedVfsPath('dist/socket.js')).toBe(
      path.join(root!, 'dist/socket.js'),
    )
    expect(() => getEmbeddedVfsPath('../outside')).toThrow(
      'outside the archive root',
    )
  })

  it('runs an allowlisted Worker with isolated env, piped input, and captured output', async () => {
    await setup(SYNP_CAPABILITIES)
    const entrypoint = await stageSynpEntrypoint()
    let workerInput = ''
    mockWorker.mockImplementation(function (filename, options) {
      const worker = new EventEmitter() as EventEmitter & {
        stdin: PassThrough
        stdout: PassThrough
        stderr: PassThrough
        terminate: () => Promise<number>
      }
      worker.stdin = new PassThrough()
      worker.stdout = new PassThrough()
      worker.stderr = new PassThrough()
      worker.stdin.on('data', chunk => {
        workerInput += chunk.toString()
      })
      worker.terminate = vi.fn(async () => 1)
      expect(filename).toBe(entrypoint)
      expect(options).toMatchObject({
        argv: ['--version'],
        env: { INCLUDED: 'yes' },
        execArgv: [],
        workerData: { socketIpc: { source: 'coverage-test' } },
      })
      setImmediate(() => {
        worker.stdout.end('uv stdout')
        worker.stderr.end('uv stderr')
        worker.emit('exit', 0)
      })
      return worker
    })

    const result = await runEmbeddedJsTool('synp', ['--version'], {
      env: { INCLUDED: 'yes', OMITTED: undefined },
      inheritEnv: false,
      ipc: { source: 'coverage-test' },
      stdio: 'pipe',
      stdin: 'input bytes',
    })

    expect(result).toEqual({
      code: 0,
      signal: null,
      stdout: 'uv stdout',
      stderr: 'uv stderr',
    })
    expect(workerInput).toBe('input bytes')
    expect(mockWorker).toHaveBeenCalledOnce()
  })

  it('rejects missing VFS entrypoints and unsupported stdio', async () => {
    await setup(SYNP_CAPABILITIES)
    await expect(runEmbeddedJsTool('synp', [])).rejects.toThrow(
      'entrypoint is not bundled',
    )
    await stageSynpEntrypoint()
    await expect(
      runEmbeddedJsTool('synp', [], { stdio: 'ipc' as never }),
    ).rejects.toThrow('supports only inherit, ignore, or pipe')
    expect(mockWorker).not.toHaveBeenCalled()
  })

  it('rejects a different worker cwd and returns early for an already-aborted signal', async () => {
    await setup(SYNP_CAPABILITIES)
    await stageSynpEntrypoint()
    await expect(
      runEmbeddedJsTool('synp', [], { cwd: path.dirname(root!) }),
    ).rejects.toThrow('cannot change cwd')

    const controller = new AbortController()
    controller.abort(Object.assign(new Error('cancelled'), { code: 'SIGTERM' }))
    await expect(
      runEmbeddedJsTool('synp', [], { signal: controller.signal }),
    ).resolves.toEqual({ code: null, signal: 'SIGTERM', cancelled: true })
    expect(mockWorker).not.toHaveBeenCalled()
  })

  it('terminates an active Worker and reports a supported abort signal', async () => {
    await setup(SYNP_CAPABILITIES)
    await stageSynpEntrypoint()
    const worker = new EventEmitter() as EventEmitter & {
      stdin: PassThrough
      stdout: PassThrough
      stderr: PassThrough
      terminate: () => Promise<number>
    }
    worker.stdin = new PassThrough()
    worker.stdout = new PassThrough()
    worker.stderr = new PassThrough()
    worker.terminate = vi.fn(async () => {
      setImmediate(() => worker.emit('exit', 1))
      return 1
    })
    mockWorker.mockImplementation(function () {
      return worker
    })
    const controller = new AbortController()

    const pending = runEmbeddedJsTool('synp', [], {
      signal: controller.signal,
      stdio: 'ignore',
    })
    controller.abort(Object.assign(new Error('cancelled'), { code: 'SIGTERM' }))

    await expect(pending).resolves.toEqual({
      code: null,
      signal: 'SIGTERM',
      cancelled: true,
    })
    expect(worker.terminate).toHaveBeenCalledOnce()
  })

  it.each(['node', 'uv', 'socket-patch'] as const)(
    'verifies and cleans up the extracted %s executable',
    async id => {
      await setup()
      const paths = seaNativeToolPaths(id, process.platform)
      const binary = path.join(root!, paths.binary)
      const contents = 'fixture executable'
      await fs.mkdir(path.dirname(binary), { recursive: true })
      await fs.writeFile(binary, contents)
      await fs.writeFile(
        path.join(root!, paths.digest),
        `${createHash('sha256').update(contents).digest('hex')}\n`,
      )
      const executable = await getBundledTool(id)
      try {
        expect(path.basename(executable)).toBe(
          process.platform === 'win32' ? `${id}.exe` : id,
        )
        expect(await fs.readFile(executable, 'utf8')).toBe(contents)
      } finally {
        await cleanupBundledTool(executable)
      }
      await expect(fs.stat(executable)).rejects.toMatchObject({
        code: 'ENOENT',
      })
      await fs.writeFile(binary, 'changed executable')
      await expect(getBundledTool(id)).rejects.toThrow(/SHA-256 verification/)
    },
  )
})
