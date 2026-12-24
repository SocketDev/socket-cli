import {
  promises as fs,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockResolveBuildToolBin = vi.hoisted(() => vi.fn())
const mockIsSea = vi.hoisted(() => vi.fn(() => false))
const mockSpawn = vi.hoisted(() => vi.fn())
const mockSafeReadFile = vi.hoisted(() => vi.fn())
const mockLogger = vi.hoisted(() => ({
  error: vi.fn(),
  fail: vi.fn(),
  group: vi.fn(),
  groupEnd: vi.fn(),
  info: vi.fn(),
  log: vi.fn(),
  success: vi.fn(),
  warn: vi.fn(),
}))
const mockSpinner = vi.hoisted(() => ({
  start: vi.fn(),
  stop: vi.fn(),
}))

vi.mock('../../../../../src/commands/manifest/scripts/build-tool.mts', () => ({
  resolveBuildToolBin: mockResolveBuildToolBin,
}))
vi.mock('../../../../../src/sea/runtime.mts', () => ({ isSea: mockIsSea }))
vi.mock('../../../../../src/utils/errors.mts', () => ({
  errorMessage: (error: unknown) => String(error),
}))
vi.mock('../../../../../src/utils/fs.mts', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../../../src/utils/fs.mts')>()),
  safeReadFile: mockSafeReadFile,
}))
vi.mock('../../../../../src/utils/logger.mts', () => ({ logger: mockLogger }))
vi.mock('../../../../../src/utils/spawn.mts', () => ({ spawn: mockSpawn }))
vi.mock('../../../../../src/constants.mts', () => ({
  SOCKET_JSON: 'socket.json',
  default: { spinner: mockSpinner },
}))

import { convertSbtToMaven } from '../../../../../src/commands/manifest/convert_sbt_to_maven.mts'
import * as socketJsonPaths from '../../../../../src/utils/socket-json-paths.mts'

const tempDirs: string[] = []
let originalExitCode: number | undefined

function makeTempDir(): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'socket-sbt-maven-'))
  tempDirs.push(directory)
  return directory
}

function setupSuccess(poms: string[], newline = '\n'): void {
  mockResolveBuildToolBin.mockReturnValue('/tools/sbt')
  mockSpawn.mockResolvedValue({
    stdout: poms.map(pom => `Wrote ${pom}${newline}`).join(''),
    stderr: '',
  })
}

const run = (cwd: string, out = 'pom.xml', verbose = false) =>
  convertSbtToMaven({
    bin: 'sbt',
    cwd,
    out,
    sbtOpts: ['-batch'],
    verbose,
  })

describe('convertSbtToMaven', () => {
  beforeEach(() => {
    originalExitCode = process.exitCode
    process.exitCode = undefined
    mockResolveBuildToolBin.mockReset()
    mockIsSea.mockReset().mockReturnValue(false)
    mockSpawn.mockReset()
    mockSafeReadFile.mockReset()
    for (const fn of Object.values(mockLogger)) {
      fn.mockReset()
    }
    mockSpinner.start.mockReset()
    mockSpinner.stop.mockReset()
  })

  afterEach(() => {
    process.exitCode = originalExitCode
    for (const directory of tempDirs.splice(0)) {
      rmSync(directory, { force: true, recursive: true })
    }
  })

  it('copies one generated POM to the requested path and forwards SBT options', async () => {
    const cwd = makeTempDir()
    const project = path.join(cwd, 'service')
    const generated = path.join(project, 'target/scala-3.3.0/compile/pom.pom')
    await fs.mkdir(path.dirname(generated), { recursive: true })
    writeFileSync(generated, '<project/>')
    setupSuccess([generated])

    await run(cwd, 'manifests/custom.pom')

    expect(mockLogger.fail).not.toHaveBeenCalled()
    expect(mockLogger.warn).not.toHaveBeenCalled()
    expect(mockLogger.success).toHaveBeenCalledWith('Generated 1 pom file')
    expect(mockLogger.log).toHaveBeenCalledWith(
      '-',
      path.join(cwd, 'manifests/custom.pom'),
    )
    expect(mockResolveBuildToolBin).toHaveBeenCalledWith(
      'sbt',
      cwd,
      'sbt',
      false,
    )
    expect(mockSpawn).toHaveBeenCalledWith(
      '/tools/sbt',
      ['makePom', '-batch'],
      { cwd },
    )
    expect(mockSpinner.stop).toHaveBeenCalledOnce()
  })

  it('copies multiple generated POMs beside each project target directory', async () => {
    const cwd = makeTempDir()
    const first = path.join(cwd, 'service-a/target/pom.pom')
    const second = path.join(cwd, 'service-b/module/target/pom.pom')
    await fs.mkdir(path.dirname(first), { recursive: true })
    await fs.mkdir(path.dirname(second), { recursive: true })
    writeFileSync(first, '<project>a</project>')
    writeFileSync(second, '<project>b</project>')
    setupSuccess([first, second], '\r\n')

    await run(cwd)

    expect(readFileSync(path.join(cwd, 'service-a/pom.xml'), 'utf8')).toBe(
      '<project>a</project>',
    )
    expect(
      readFileSync(path.join(cwd, 'service-b/module/pom.xml'), 'utf8'),
    ).toBe('<project>b</project>')
    expect(mockLogger.success).toHaveBeenCalledWith('Generated 2 pom files')
  })

  it('prints a single generated POM when stdout is the requested output', async () => {
    const cwd = makeTempDir()
    const pom = path.join(cwd, 'target/pom.pom')
    await fs.mkdir(path.dirname(pom), { recursive: true })
    writeFileSync(pom, '<project/>')
    setupSuccess([pom])
    mockSafeReadFile.mockResolvedValue('<project/>')

    await run(cwd, '-')

    expect(mockSafeReadFile).toHaveBeenCalledWith(pom)
    expect(mockLogger.log).toHaveBeenCalledWith('<project/>')
    expect(mockLogger.success).toHaveBeenCalledWith('OK')
  })

  it('fails when the POM selected for stdout cannot be read', async () => {
    const cwd = makeTempDir()
    const pom = path.join(cwd, 'target/pom.pom')
    setupSuccess([pom])
    mockSafeReadFile.mockResolvedValue(undefined)

    await expect(run(cwd, '-')).resolves.toBe(false)

    expect(mockLogger.fail).toHaveBeenCalledWith(
      `Could not read generated POM at ${pom}`,
    )
    expect(mockLogger.success).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(1)
  })

  it('fails when stdout was requested but SBT generated multiple POMs', async () => {
    const cwd = makeTempDir()
    setupSuccess(['/a/target/pom.pom', '/b/target/pom.pom'])

    await run(cwd, '-')

    expect(process.exitCode).toBe(1)
    expect(mockLogger.fail).toHaveBeenCalledWith(
      'sbt made more than one POM file. Run again without --stdout to save them.',
    )
  })

  it('reports one error and lists every POM when there are more than ten', async () => {
    const cwd = makeTempDir()
    setupSuccess(
      Array.from(
        { length: 11 },
        (_, index) => `/service-${index}/target/pom.pom`,
      ),
    )

    await run(cwd, '-')

    expect(mockLogger.fail).toHaveBeenCalledOnce()
    expect(process.exitCode).toBe(1)
    expect(mockLogger.info).toHaveBeenCalledWith(
      '-',
      '/service-10/target/pom.pom',
    )
  })

  it('fails when SBT reports errors and includes stderr for non-verbose runs', async () => {
    const cwd = makeTempDir()
    mockResolveBuildToolBin.mockReturnValue('/tools/sbt')
    mockSpawn.mockResolvedValue({ stdout: '', stderr: 'build failed' })

    await run(cwd)

    expect(process.exitCode).toBe(1)
    expect(mockLogger.fail).toHaveBeenCalledWith(
      'There were errors while running sbt',
    )
    expect(mockLogger.error).toHaveBeenCalledWith('build failed')
  })

  it('includes SBT output in verbose mode and avoids duplicating stderr', async () => {
    const cwd = makeTempDir()
    mockResolveBuildToolBin.mockReturnValue('/tools/sbt')
    const output = { stdout: 'build log', stderr: 'build failed' }
    mockSpawn.mockResolvedValue(output)

    await run(cwd, 'pom.xml', true)

    expect(mockLogger.log).toHaveBeenCalledWith(output)
    expect(mockLogger.error).not.toHaveBeenCalled()
    expect(mockLogger.fail).toHaveBeenCalledWith(
      'There were errors while running sbt',
    )
  })

  it('shows an unexpected spawn error only in verbose mode', async () => {
    const cwd = makeTempDir()
    mockResolveBuildToolBin.mockReturnValue('/tools/sbt')
    const failure = new Error('spawn failed')
    mockSpawn.mockRejectedValue(failure)

    await run(cwd, 'pom.xml', true)

    expect(process.exitCode).toBe(1)
    expect(mockLogger.fail).toHaveBeenCalledWith(
      'There was an unexpected error while running this',
    )
    expect(mockLogger.log).toHaveBeenCalledWith(failure)
  })

  it('fails when SBT succeeds without generating POMs', async () => {
    const cwd = makeTempDir()
    mockResolveBuildToolBin.mockReturnValue('/tools/sbt')
    mockSpawn.mockResolvedValue({ stdout: 'success', stderr: '' })

    await run(cwd)

    expect(process.exitCode).toBe(1)
    expect(mockLogger.fail).toHaveBeenCalledWith(
      'sbt made no POM files. Check the project folder and run sbt makePom.',
    )
  })

  it('reports build-tool resolution errors without spawning SBT', async () => {
    const cwd = makeTempDir()
    mockResolveBuildToolBin.mockImplementation(() => {
      throw new Error('sbt not found')
    })

    await run(cwd)

    expect(process.exitCode).toBe(1)
    expect(mockLogger.fail).toHaveBeenCalledWith('sbt not found')
    expect(mockSpawn).not.toHaveBeenCalled()
  })

  it('leaves a reported POM in place when it has no target directory ancestor', async () => {
    const cwd = makeTempDir()
    const pom = path.join(cwd, 'generated.pom')
    writeFileSync(pom, '<project/>')
    setupSuccess([pom])

    await expect(run(cwd)).resolves.toBe(false)

    expect(mockLogger.warn).toHaveBeenCalledWith(
      `Could not locate \`target/\` ancestor for \`${pom}\`, leaving in place`,
    )
    expect(mockLogger.success).not.toHaveBeenCalled()
    expect(mockLogger.fail).toHaveBeenCalledWith('Copied 0 of 1 generated POMs')
    expect(process.exitCode).toBe(1)
  })

  it('continues reporting when copying one generated POM fails', async () => {
    const cwd = makeTempDir()
    const pom = path.join(cwd, 'service/target/pom.pom')
    await fs.mkdir(path.dirname(pom), { recursive: true })
    writeFileSync(pom, '<project/>')
    setupSuccess([pom])
    vi.spyOn(fs, 'copyFile').mockRejectedValueOnce(new Error('disk full'))

    await expect(run(cwd)).resolves.toBe(false)

    expect(mockLogger.warn).toHaveBeenCalledWith(
      `Failed to copy \`${pom}\` to \`${path.join(cwd, 'service/pom.xml')}\`: Error: disk full`,
    )
    expect(mockLogger.success).not.toHaveBeenCalled()
    expect(mockLogger.fail).toHaveBeenCalledWith('Copied 0 of 1 generated POMs')
    expect(process.exitCode).toBe(1)
  })

  it('refuses an outfile outside the project before running sbt', async () => {
    const cwd = makeTempDir()
    setupSuccess([path.join(cwd, 'target', 'demo.pom')])

    await convertSbtToMaven({
      bin: 'sbt',
      cwd,
      out: '../outside/pom.xml',
      outSource: 'socket.json',
      sbtOpts: [],
      verbose: false,
    })

    expect(process.exitCode).toBe(1)
    expect(mockSpawn).not.toHaveBeenCalled()
    expect(mockLogger.fail).toHaveBeenCalledWith(
      expect.stringContaining('defaults.manifest.sbt.outfile'),
    )
    expect(mockLogger.fail).toHaveBeenCalledWith(
      expect.stringContaining('Pass a trusted path with --pom --out'),
    )
  })

  it('checks every planned POM destination before copying any', async () => {
    const cwd = makeTempDir()
    const poms = ['first', 'second'].map(name =>
      path.join(cwd, name, 'target', 'demo.pom'),
    )
    await Promise.all(
      poms.map(async pom => {
        await fs.mkdir(path.dirname(pom), { recursive: true })
        writeFileSync(pom, '<project/>')
      }),
    )
    setupSuccess(poms)
    const firstOutput = path.join(cwd, 'first', 'pom.xml')
    const secondOutput = path.join(cwd, 'second', 'pom.xml')
    const original = socketJsonPaths.checkSocketJsonPathInside
    const check = vi.spyOn(socketJsonPaths, 'checkSocketJsonPathInside')
    check.mockImplementation(options =>
      options.resolved === secondOutput
        ? { ok: false, message: 'Cannot verify destination' }
        : original(options),
    )
    try {
      await expect(
        convertSbtToMaven({
          bin: 'sbt',
          cwd,
          out: 'pom.xml',
          outSource: 'socket.json',
          sbtOpts: [],
          verbose: false,
        }),
      ).resolves.toBe(false)
      expect(check).toHaveBeenCalledWith(
        expect.objectContaining({ resolved: secondOutput }),
      )
      await expect(fs.stat(firstOutput)).rejects.toMatchObject({
        code: 'ENOENT',
      })
    } finally {
      check.mockRestore()
    }
  })
})
