import { createHash } from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough, Readable } from 'node:stream'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const detectSea = vi.hoisted(() => vi.fn(() => true))
const loadSea = vi.hoisted(() => vi.fn(() => ({ isSea: detectSea })))

vi.mock('node:module', async importOriginal => {
  const actual = await importOriginal<typeof import('node:module')>()
  return {
    ...actual,
    createRequire: (url: string | URL) => {
      const require = actual.createRequire(url)
      return (specifier: string) =>
        specifier === 'node:sea' ? loadSea() : require(specifier)
    },
  }
})

import { SEA_CAPABILITIES_PATH } from '../../../../src/sea/paths/archive.mts'
import { SEA_COANA_CACHE_PATH } from '../../../../src/sea/paths/coana-cache.mts'
import { seaNativeToolPaths } from '../../../../src/sea/paths/native-tools.mts'
import {
  assertEmbeddedToolAvailable,
  cleanupBundledTool,
  getBundledTool,
  getEmbeddedVfsPath,
  isSea,
  runEmbeddedJsTool,
} from '../../../../src/sea/runtime.mts'

const echoWorker = `let input = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => { input += chunk })
process.stdin.on('end', () => {
  process.stdout.write(input)
  process.stderr.write('worker diagnostic')
})`

describe('standalone SEA runtime adapters', () => {
  let root: string

  async function writeFixture(relativePath: string, contents: string | Buffer) {
    const filename = path.join(root, relativePath)
    await fs.mkdir(path.dirname(filename), { recursive: true })
    await fs.writeFile(filename, contents)
  }

  async function stageCapabilities(
    available: string[],
    unavailable: Array<{ id: string; reason: string }> = [],
  ) {
    await writeFixture(
      SEA_CAPABILITIES_PATH,
      JSON.stringify({ available, unavailable }),
    )
  }

  async function stageSynp(script: string) {
    await writeFixture('tools/synp/bin/synp.js', script)
    await stageCapabilities(['synp'])
  }

  async function stageNodePayload(
    binary: Buffer,
    digest = createHash('sha256').update(binary).digest('hex'),
  ) {
    const paths = seaNativeToolPaths('node', process.platform)
    await writeFixture(paths.binary, binary)
    await writeFixture(paths.digest, `${digest}\n`)
  }

  beforeEach(async () => {
    detectSea.mockReturnValue(true)
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-sea-runtime-'))
    vi.stubGlobal('__socketSeaVfsRoot', root)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    await fs.rm(root, { recursive: true, force: true })
  })

  it('loads as an ordinary CLI when the Node runtime has no SEA module', async () => {
    vi.resetModules()
    loadSea.mockImplementationOnce(() => {
      throw new Error('unknown node:sea builtin')
    })
    const runtime = await import('../../../../src/sea/runtime.mts')
    expect(runtime.isSea()).toBe(false)
    await expect(runtime.getBundledTool('node')).rejects.toThrow(
      'only in the standalone Socket build',
    )
  })

  it('requires an available standalone VFS root and confines resolved paths to it', () => {
    expect(isSea()).toBe(true)
    expect(getEmbeddedVfsPath('tools/synp/bin/synp.js')).toBe(
      path.join(root, 'tools/synp/bin/synp.js'),
    )
    expect(() => getEmbeddedVfsPath('../outside')).toThrow(
      'Embedded VFS path is outside the archive root',
    )
  })

  it('reports that standalone paths and capabilities require a VFS root', () => {
    vi.stubGlobal('__socketSeaVfsRoot', undefined)
    expect(() => getEmbeddedVfsPath('tools/synp/bin/synp.js')).toThrow(
      'The standalone Socket VFS root is not available',
    )
    expect(() => assertEmbeddedToolAvailable('synp')).toThrow(
      'tool capabilities are missing or invalid',
    )
  })

  it('checks the build capability manifest and reports an unavailable tool reason', async () => {
    await stageCapabilities(
      ['manifest-cdxgen-npm-lock-v3'],
      [{ id: 'synp', reason: 'Yarn Classic payload was omitted.' }],
    )

    expect(() => assertEmbeddedToolAvailable('cdxgen')).not.toThrow()
    expect(() =>
      assertEmbeddedToolAvailable('cdxgen', 'manifest-cdxgen-yarn-classic'),
    ).toThrow('Embedded cdxgen is unavailable in this standalone build.')
    expect(() => assertEmbeddedToolAvailable('synp')).toThrow(
      'Yarn Classic payload was omitted.',
    )
  })

  it('reports the relevant unavailable reason even when other capability records are malformed', async () => {
    await writeFixture(
      SEA_CAPABILITIES_PATH,
      JSON.stringify({
        available: [],
        unavailable: [
          null,
          'unknown',
          { id: 'synp', reason: 'missing package' },
        ],
      }),
    )
    expect(() => assertEmbeddedToolAvailable('synp')).toThrow('missing package')
  })

  it('reuses verified Firewall bytes and replaces a corrupt cache', async () => {
    vi.spyOn(os, 'homedir').mockReturnValue(root)
    const paths = seaNativeToolPaths('sfw', process.platform)
    const bytes = 'firewall'
    await writeFixture(paths.binary, bytes)
    await writeFixture(
      paths.digest,
      createHash('sha256').update(bytes).digest('hex'),
    )
    const file = await getBundledTool('sfw')
    await cleanupBundledTool(file)
    await fs.unlink(path.join(root, paths.binary))
    expect(await getBundledTool('sfw')).toBe(file)
    await writeFixture(paths.binary, bytes)
    await fs.writeFile(file, 'bad')
    expect(await getBundledTool('sfw')).toBe(file)
    expect(await fs.readFile(file, 'utf8')).toBe(bytes)
  })

  it('materializes only a digest-verified native tool and removes it on cleanup', async () => {
    const binary = Buffer.from('verified native payload')
    await stageNodePayload(binary)

    const executable = await getBundledTool('node')
    await expect(fs.readFile(executable)).resolves.toEqual(binary)
    await cleanupBundledTool(executable)
    expect(existsSync(executable)).toBe(false)
    await cleanupBundledTool(executable)
  })

  it('lets npm commands check capabilities but reserves embedded tools for SEA', async () => {
    detectSea.mockReturnValue(false)

    expect(() => assertEmbeddedToolAvailable('synp')).not.toThrow()
    await expect(getBundledTool('node')).rejects.toThrow(
      "Bundled tool 'node' is available only in the standalone Socket build",
    )
    await expect(runEmbeddedJsTool('synp', [])).rejects.toThrow(
      "Embedded JavaScript tool 'synp' is available only in the standalone Socket build",
    )
  })

  it('removes the extraction directory when writing the verified payload fails', async () => {
    await stageNodePayload(Buffer.from('verified native payload'))
    const extraction = await fs.mkdtemp(path.join(root, 'extracted-'))
    vi.spyOn(fs, 'mkdtemp').mockResolvedValueOnce(extraction)
    const failure = new Error('extraction destination is read-only')
    vi.spyOn(fs, 'writeFile').mockRejectedValueOnce(failure)

    await expect(getBundledTool('node')).rejects.toBe(failure)
    expect(existsSync(extraction)).toBe(false)
  })

  it('rejects a tampered native payload before materializing it', async () => {
    await stageNodePayload(Buffer.from('tampered'), '0'.repeat(64))

    await expect(getBundledTool('node')).rejects.toThrow(
      'Embedded node payload failed SHA-256 verification',
    )
  })

  it('runs an allowlisted Worker tool with isolated env and captured output', async () => {
    await stageSynp(
      "process.stdout.write(process.env['SEA_TEST_VALUE'] ?? 'missing'); process.stderr.write(process.argv[2] ?? '')",
    )

    const result = await runEmbeddedJsTool('synp', ['worker-arg'], {
      cwd: process.cwd(),
      env: { SEA_TEST_VALUE: 'isolated' },
      inheritEnv: false,
      stdio: 'pipe',
    })

    expect(result).toEqual({
      code: 0,
      signal: null,
      stdout: 'isolated',
      stderr: 'worker-arg',
    })
  })

  it('pipes Worker input and directs both output streams to the caller', async () => {
    await stageSynp(echoWorker)
    const stdout = new PassThrough()
    const stderr = new PassThrough()

    const result = await runEmbeddedJsTool('synp', [], {
      stdin: Readable.from(['fixture ', 'input']),
      stdout,
      stderr,
      stdio: 'pipe',
    })

    expect(result).toEqual({ code: 0, signal: null, stdout: '', stderr: '' })
    expect(stdout.read()?.toString()).toBe('fixture input')
    expect(stderr.read()?.toString()).toBe('worker diagnostic')
  })

  it('inherits the caller’s terminal streams and leaves them open', async () => {
    await writeFixture(SEA_COANA_CACHE_PATH, echoWorker)
    const input = Readable.from(['inherited input'])
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(
      input as typeof process.stdin,
    )
    vi.spyOn(process, 'stdout', 'get').mockReturnValue(
      stdout as typeof process.stdout,
    )
    vi.spyOn(process, 'stderr', 'get').mockReturnValue(
      stderr as typeof process.stderr,
    )

    await expect(runEmbeddedJsTool('coana-cache', [])).resolves.toEqual({
      code: 0,
      signal: null,
    })
    expect(stdout.read()?.toString()).toBe('inherited input')
    expect(stderr.read()?.toString()).toBe('worker diagnostic')
    expect(stdout.writableEnded).toBe(false)
    expect(stderr.writableEnded).toBe(false)
  })

  it('rejects unknown tools, cwd changes, and missing Worker entrypoints', async () => {
    await expect(runEmbeddedJsTool('unknown', [])).rejects.toThrow(
      "Embedded JavaScript tool 'unknown' is not allowlisted",
    )
    await expect(
      runEmbeddedJsTool('coana-cache', [], {
        cwd: path.dirname(process.cwd()),
      }),
    ).rejects.toThrow('cannot change cwd in a VFS Worker')
    await stageCapabilities(['synp'])
    await expect(
      runEmbeddedJsTool('synp', [], { stdio: 'inherit', cwd: process.cwd() }),
    ).rejects.toThrow(
      'is unavailable because its VFS entrypoint is not bundled',
    )
  })

  it('returns an abort outcome without starting a Worker for an already-aborted signal', async () => {
    const controller = new AbortController()
    controller.abort(Object.assign(new Error('stopped'), { code: 'SIGTERM' }))

    await expect(
      runEmbeddedJsTool('coana-cache', [], { signal: controller.signal }),
    ).resolves.toEqual({ code: null, signal: 'SIGTERM', cancelled: true })
  })
})
