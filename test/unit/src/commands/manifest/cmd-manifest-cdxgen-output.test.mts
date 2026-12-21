import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { constants as osConstants, tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { cmdManifestCdxgen } from '../../../../../src/commands/manifest/cmd-manifest-cdxgen.mts'
import { runCdxgen } from '../../../../../src/commands/manifest/run-cdxgen.mts'
import { isSea } from '../../../../../src/sea/runtime.mts'
import { logger } from '../../../../../src/utils/logger.mts'

vi.mock('../../../../../src/commands/manifest/run-cdxgen.mts', () => ({
  runCdxgen: vi.fn(),
}))
vi.mock('../../../../../src/sea/runtime.mts', () => ({ isSea: vi.fn() }))

describe('socket manifest cdxgen output', () => {
  let dir: string
  let exitCode: typeof process.exitCode

  beforeEach(async () => {
    exitCode = process.exitCode
    dir = await mkdtemp(path.join(tmpdir(), 'socket-cdxgen-'))
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
    vi.spyOn(logger, 'info').mockReturnValue(logger)
    vi.spyOn(logger, 'log').mockReturnValue(logger)
    vi.spyOn(logger, 'warn').mockReturnValue(logger)
  })

  afterEach(async () => {
    process.exitCode = exitCode
    vi.restoreAllMocks()
    await rm(dir, { force: true, recursive: true })
  })

  it('shows standalone help without loading the optional cdxgen payload', async () => {
    vi.mocked(isSea).mockReturnValue(true)
    vi.mocked(runCdxgen).mockClear()
    await cmdManifestCdxgen.run(['--help'], import.meta, {
      parentName: 'socket manifest',
    })
    expect(logger.log).toHaveBeenCalledWith(
      expect.stringContaining('package-lock.json v3'),
    )
    expect(runCdxgen).not.toHaveBeenCalled()
  })

  it('reports unknown positional arguments before starting cdxgen', async () => {
    const fail = vi.spyOn(logger, 'fail').mockReturnValue(logger)
    vi.mocked(runCdxgen).mockClear()
    await cmdManifestCdxgen.run(['missing-project-name'], import.meta, {
      parentName: 'socket manifest',
    })
    expect(process.exitCode).toBe(2)
    expect(fail).toHaveBeenCalledWith(
      expect.stringContaining('missing-project-name'),
    )
    expect(runCdxgen).not.toHaveBeenCalled()
  })

  it('accepts a project directory for dry runs without starting cdxgen', async () => {
    vi.mocked(runCdxgen).mockClear()
    await cmdManifestCdxgen.run(['--dry-run', dir], import.meta, {
      parentName: 'socket manifest',
    })
    expect(runCdxgen).not.toHaveBeenCalled()
    expect(logger.log).toHaveBeenCalledWith(expect.stringContaining('DryRun'))
  })

  it('preserves the signal exit code when the standalone scanner stops', async () => {
    vi.mocked(isSea).mockReturnValue(true)
    vi.mocked(runCdxgen).mockResolvedValue({
      spawnPromise: Object.assign(
        Promise.resolve({ signal: 'SIGTERM', code: null }),
        { process: new EventEmitter() },
      ),
    } as Awaited<ReturnType<typeof runCdxgen>>)
    await cmdManifestCdxgen.run([dir], import.meta, {
      parentName: 'socket manifest',
    })
    expect(process.exitCode).toBe(128 + osConstants.signals.SIGTERM)
    expect(logger.log).not.toHaveBeenCalledWith(
      expect.stringContaining('created!'),
    )
  })

  it('propagates a scanner transport failure without an exit status', async () => {
    vi.mocked(isSea).mockReturnValue(false)
    const failure = new Error('scanner transport closed')
    vi.mocked(runCdxgen).mockImplementationOnce(
      async () =>
        ({
          spawnPromise: Object.assign(Promise.reject(failure), {
            process: Object.assign(new EventEmitter(), {
              exitCode: null,
              signalCode: null,
            }),
          }),
        }) as Awaited<ReturnType<typeof runCdxgen>>,
    )

    await expect(
      cmdManifestCdxgen.run([dir], import.meta, {
        parentName: 'socket manifest',
      }),
    ).rejects.toBe(failure)
  })

  it('waits for cleanup and returns the child failure code', async () => {
    vi.mocked(isSea).mockReturnValue(false)
    const child = Object.assign(new EventEmitter(), {
      exitCode: 7,
      signalCode: null,
    })
    let finishCleanup!: () => void
    const cleanup = new Promise<void>(resolve => {
      finishCleanup = resolve
    })
    vi.mocked(runCdxgen).mockImplementation(
      async () =>
        ({
          spawnPromise: Object.assign(
            cleanup.then(() => {
              throw Object.assign(new Error('command failed'), {
                args: [],
                cmd: 'cdxgen',
                code: 7,
              })
            }),
            { process: child },
          ),
        }) as Awaited<ReturnType<typeof runCdxgen>>,
    )
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation(() => undefined as never)
    const command = cmdManifestCdxgen.run([dir], import.meta, {
      parentName: 'socket manifest',
    })
    try {
      await vi.waitFor(() => expect(runCdxgen).toHaveBeenCalled())
      child.emit('exit', 7, null)
      expect(exit).not.toHaveBeenCalled()
      expect(process.exitCode).toBe(1)
    } finally {
      finishCleanup()
      await command
    }
    expect(process.exitCode).toBe(7)
  })

  it.each(['missing', 'invalid', 'stdout'])(
    'does not warn about empty components for %s output',
    async state => {
      const output = state === 'stdout' ? '-' : path.join(dir, 'bom.json')
      if (state === 'invalid') {
        await writeFile(output, '{')
      }
      vi.mocked(isSea).mockReturnValue(true)
      vi.mocked(runCdxgen).mockResolvedValue({
        spawnPromise: Object.assign(
          Promise.resolve({ signal: null, code: 0 }),
          { process: new EventEmitter() },
        ),
      } as Awaited<ReturnType<typeof runCdxgen>>)
      await cmdManifestCdxgen.run([`--output=${output}`], import.meta, {
        parentName: 'socket manifest',
      })
      expect(process.exitCode).toBe(0)
      expect(logger.warn).not.toHaveBeenCalled()
    },
  )

  it.each([
    { standalone: false, components: [], warns: true },
    {
      standalone: false,
      components: [{ type: 'library', name: 'example' }],
      warns: false,
    },
    { standalone: true, components: [], warns: true },
    {
      standalone: true,
      components: [{ type: 'library', name: 'example' }],
      warns: false,
    },
  ])(
    'handles a successful scan with $components (standalone: $standalone)',
    async ({ components, standalone, warns }) => {
      vi.mocked(isSea).mockReturnValue(standalone)
      const output = 'bom.json'
      const child = new EventEmitter()
      const exit = vi
        .spyOn(process, 'exit')
        .mockImplementation(() => undefined as never)
      vi.mocked(runCdxgen).mockImplementation(async () => {
        const spawnPromise = writeFile(
          path.join(dir, output),
          JSON.stringify({ bomFormat: 'CycloneDX', components }),
        ).then(() => {
          child.emit('exit', 0, null)
          return { code: 0, signal: null }
        })
        return {
          spawnPromise: Object.assign(spawnPromise, { process: child }),
        } as Awaited<ReturnType<typeof runCdxgen>>
      })

      await cmdManifestCdxgen.run(['-t', 'java', '-o', output], import.meta, {
        parentName: 'socket manifest',
      })

      expect(logger.log).toHaveBeenCalledWith(
        expect.stringContaining('created!'),
      )
      expect(logger.warn).toHaveBeenCalledTimes(warns ? 1 : 0)
      if (warns) {
        const warning = vi.mocked(logger.warn).mock.calls[0]?.[0]
        expect(warning).toContain(JSON.stringify(output))
        expect(warning).toContain('"components"')
        if (standalone) {
          expect(warning).toContain('lockfile')
          expect(warning).not.toContain('--fail-on-error')
        } else {
          expect(warning).toContain('--fail-on-error')
        }
      }
      expect(exit).not.toHaveBeenCalled()
      expect(process.exitCode).toBe(0)
    },
  )
})
