import { createHash } from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import * as nodeModule from 'node:module'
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

import { nativeCompletionRefreshArg } from '../../../../src/paths/completion.mts'
import { hasEmbeddedCoana } from '../../../../src/sea/coana.mts'
import { smokeTestEmbeddedArchive } from '../../../../src/sea/embedded-smoke-test.mts'
import { SEA_CAPABILITIES_PATH } from '../../../../src/sea/paths/archive.mts'
import {
  COANA_CORE_FILES,
  SEA_COANA_DIRECTORY,
  SEA_COANA_ENTRYPOINT,
} from '../../../../src/sea/paths/coana.mts'
import { seaNativeToolPaths } from '../../../../src/sea/paths/native-tools.mts'
import {
  assertEmbeddedToolAvailable,
  cleanupBundledTool,
  getBundledTool,
  getEmbeddedVfsPath,
  isSea,
  runEmbeddedJsTool,
} from '../../../../src/sea/runtime.mts'
import { digestVfs } from '../../../../src/sea/vfs-digest.mts'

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

  it('detects the bundled Coana entrypoint when present in the archive', async () => {
    expect(hasEmbeddedCoana()).toBe(false)
    await writeFixture(SEA_COANA_ENTRYPOINT, 'export {}')
    expect(hasEmbeddedCoana()).toBe(true)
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

  it.skipIf(process.platform === 'win32').each(['directory', 'file'])(
    'uses a private executable when the Firewall cache %s permissions are too broad',
    async target => {
      vi.spyOn(os, 'homedir').mockReturnValue(root)
      const paths = seaNativeToolPaths('sfw', process.platform)
      const bytes = 'verified firewall fixture'
      const digest = createHash('sha256').update(bytes).digest('hex')
      await writeFixture(paths.binary, bytes)
      await writeFixture(paths.digest, digest)
      const directory = path.join(root, '.socket-sfw-cache')
      const file = path.join(
        directory,
        digest + '-' + path.basename(paths.binary),
      )
      await fs.mkdir(directory, { mode: 0o700 })
      await fs.writeFile(file, 'unexpected cache contents', { mode: 0o600 })
      if (target === 'directory') {
        await fs.chmod(directory, 0o755)
      }

      const executable = await getBundledTool('sfw')
      try {
        expect(path.dirname(executable)).not.toBe(directory)
        await expect(fs.readFile(executable, 'utf8')).resolves.toBe(bytes)
        await expect(fs.readFile(file, 'utf8')).resolves.toBe(
          'unexpected cache contents',
        )
      } finally {
        await cleanupBundledTool(executable)
      }
    },
  )

  it('extracts verified Firewall bytes when the cache path is a file', async () => {
    vi.spyOn(os, 'homedir').mockReturnValue(root)
    const paths = seaNativeToolPaths('sfw', process.platform)
    const payload = 'firewall fixture'
    await writeFixture(paths.binary, payload)
    await writeFixture(
      paths.digest,
      createHash('sha256').update(payload).digest('hex'),
    )
    await writeFixture('.socket-sfw-cache', 'cache path is occupied')

    const executable = await getBundledTool('sfw')
    try {
      expect(await fs.readFile(executable, 'utf8')).toBe(payload)
      expect(
        await fs.readFile(path.join(root, '.socket-sfw-cache'), 'utf8'),
      ).toBe('cache path is occupied')
    } finally {
      await cleanupBundledTool(executable)
    }
  })

  it('rejects a Firewall payload when its digest differs from the archive digest', async () => {
    vi.spyOn(os, 'homedir').mockReturnValue(root)
    const paths = seaNativeToolPaths('sfw', process.platform)
    await writeFixture(paths.binary, 'unexpected bytes')
    await writeFixture(paths.digest, 'a'.repeat(64))
    await expect(getBundledTool('sfw')).rejects.toThrow(
      'Embedded sfw payload failed SHA-256 verification',
    )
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
    await stageSynp(echoWorker)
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

    await expect(runEmbeddedJsTool('synp', [])).resolves.toEqual({
      code: 0,
      signal: null,
    })
    expect(stdout.read()?.toString()).toBe('inherited input')
    expect(stderr.read()?.toString()).toBe('worker diagnostic')
    expect(stdout.writableEnded).toBe(false)
    expect(stderr.writableEnded).toBe(false)
  })

  it('rejects cwd changes and missing Worker entrypoints', async () => {
    await stageCapabilities(['synp'])
    await expect(
      runEmbeddedJsTool('synp', [], {
        cwd: path.dirname(process.cwd()),
      }),
    ).rejects.toThrow('cannot change cwd in a VFS Worker')
    await expect(
      runEmbeddedJsTool('synp', [], { stdio: 'inherit', cwd: process.cwd() }),
    ).rejects.toThrow(
      'is unavailable because its VFS entrypoint is not bundled',
    )
  })

  it('returns an abort outcome without starting a Worker for an already-aborted signal', async () => {
    const controller = new AbortController()
    controller.abort(Object.assign(new Error('stopped'), { code: 'SIGTERM' }))
    await stageCapabilities(['synp'])

    await expect(
      runEmbeddedJsTool('synp', [], { signal: controller.signal }),
    ).resolves.toEqual({ code: null, signal: 'SIGTERM', cancelled: true })
  })
  function prepareBootstrap(args: string[]) {
    const argv = process.argv
    const exitCode = process.exitCode
    process.argv = [process.execPath, path.join(root, 'bootstrap.mts'), ...args]
    process.exitCode = undefined
    vi.resetModules()
    return () => {
      process.argv = argv
      process.exitCode = exitCode
      vi.unstubAllEnvs()
    }
  }

  it.skipIf(process.platform === 'win32')(
    'checks the embedded archive and compares the staged tool versions',
    async () => {
      const archive = root
      const home = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-sea-home-'))
      vi.stubEnv('HOME', home)
      vi.stubEnv('TMPDIR', home)
      const written: string[] = []
      vi.spyOn(process.stdout, 'write').mockImplementation(chunk => {
        written.push(String(chunk))
        return true
      })
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      try {
        await Promise.all(
          (
            [
              [
                'node',
                'if [ "$1" = "--version" ]; then echo v27.0.0; else echo 7.0.0; fi',
              ],
              ['sfw', 'echo socket-firewall 4.0.0'],
              ['sfw-free', 'echo socket-firewall-free 4.0.0'],
              ['uv', 'echo uv 0.9.0'],
            ] as const
          ).map(async ([id, command]) => {
            const { binary, digest } = seaNativeToolPaths(id, process.platform)
            const text = '#!/bin/sh\n' + command + '\n'
            await writeFixture(binary, text)
            await writeFixture(
              digest,
              createHash('sha256').update(text).digest('hex'),
            )
          }),
        )
        await writeFixture(
          path.join(SEA_COANA_DIRECTORY, COANA_CORE_FILES[0]),
          '',
        )
        await writeFixture(
          path.join(SEA_COANA_DIRECTORY, COANA_CORE_FILES[1]),
          '',
        )
        const entrypoint = path.join(archive, 'main.cjs')
        await fs.writeFile(entrypoint, '// SEA bootstrap')
        await smokeTestEmbeddedArchive(archive, entrypoint, {
          coanaVersion: '7.0.0',
          digest: digestVfs(archive, ['tools']),
          nodeVersion: '27.0.0',
          sfwVersion: '4.0.0',
          uvVersion: '0.9.0',
        })
        expect(log).toHaveBeenCalledWith('VFS smoke test passed')
        expect(written).toEqual(['uv 0.9.0\n', 'v27.0.0\n'])
        expect(await fs.readdir(home)).toEqual(['.socket-sfw-cache'])
      } finally {
        vi.unstubAllEnvs()
        await fs.rm(home, { force: true, recursive: true })
      }
    },
  )

  it('fails the bootstrap smoke test when the archive digest differs', async () => {
    const restore = prepareBootstrap(['sea', 'smoke-test'])
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('INLINED_SEA_SMOKE_TEST', { digest: 'different' })
    try {
      await import('../../../../src/sea/bootstrap.mts')
      await vi.waitFor(() =>
        expect(error).toHaveBeenCalledWith(
          expect.objectContaining({
            message: expect.stringContaining(
              'Embedded VFS differs from build inputs',
            ),
          }),
        ),
      )
      expect(process.exitCode).toBe(1)
    } finally {
      restore()
    }
  })

  it.skipIf(typeof nodeModule.registerHooks !== 'function')(
    'loads the built CLI for an ordinary standalone invocation',
    async () => {
      const marker = path.join(root, 'cli-loaded')
      await writeFixture(
        'dist/cli.cjs',
        `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'loaded')`,
      )
      const fixture = path.join(root, 'dist/cli.cjs')
      const restore = prepareBootstrap(['--help'])
      const hook = nodeModule.registerHooks({
        resolve(specifier, context, nextResolve) {
          return nextResolve(
            specifier === './dist/cli.js' ? fixture : specifier,
            context,
          )
        },
      })
      try {
        await import('../../../../src/sea/bootstrap.mts')
        await expect(fs.readFile(marker, 'utf8')).resolves.toBe('loaded')
      } finally {
        hook.deregister()
        restore()
      }
    },
  )

  it.each([
    {
      file: '.node-version',
      value: '  ',
      module: 'node-version',
      message: 'SEA Node version file is empty',
    },
    {
      file: 'package.json',
      value: '{}',
      module: 'version',
      message: 'Root package.json must define a version',
    },
  ])(
    'rejects incomplete SEA metadata in $file',
    async ({ file, message, module, value }) => {
      vi.resetModules()
      vi.doMock('node:fs', async () => {
        const original =
          await vi.importActual<typeof import('node:fs')>('node:fs')
        return {
          ...original,
          readFileSync: (filename: string | URL, encoding: 'utf8') =>
            String(filename).endsWith('/' + file) ||
            String(filename).endsWith('\\' + file)
              ? value
              : original.readFileSync(filename, encoding),
        }
      })
      try {
        const load =
          module === 'version'
            ? import('../../../../src/sea/version.mts')
            : import('../../../../src/sea/node-version.mts')
        await expect(load).rejects.toThrow(message)
      } finally {
        vi.doUnmock('node:fs')
        vi.resetModules()
      }
    },
  )

  it.each(['/tmp/report.csv', undefined])(
    'writes only the save dialog result (%s) from the bootstrap',
    async result => {
      const restore = prepareBootstrap(['sea', 'save-dialog', 'report.csv'])
      const runSaveDialog = vi.fn(() => result)
      vi.doMock('../../../../src/sea/dialog/index.mts', () => ({
        runSaveDialog,
      }))
      const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
      try {
        await import('../../../../src/sea/bootstrap.mts')
        expect(runSaveDialog).toHaveBeenCalledExactlyOnceWith('report.csv')
        expect(write).toHaveBeenCalledWith(result ?? '')
      } finally {
        write.mockRestore()
        vi.doUnmock('../../../../src/sea/dialog/index.mts')
        restore()
      }
    },
  )

  it('exits with an error for an invalid save dialog name', async () => {
    const restore = prepareBootstrap(['sea', 'save-dialog', '../report.csv'])
    try {
      await import('../../../../src/sea/bootstrap.mts')
      expect(process.exitCode).toBe(1)
    } finally {
      restore()
    }
  })

  it('rejects an invalid internal completion mode in the bootstrap', async () => {
    const restore = prepareBootstrap([
      nativeCompletionRefreshArg,
      'invalid-mode',
    ])
    try {
      await import('../../../../src/sea/bootstrap.mts')
      expect(process.exitCode).toBe(2)
    } finally {
      restore()
    }
  })
})
