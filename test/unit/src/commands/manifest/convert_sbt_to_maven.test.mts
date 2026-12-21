import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { log, loggerFail, loggerSuccess, resolveBuildToolBin, spawn } =
  vi.hoisted(() => ({
    log: vi.fn(),
    loggerFail: vi.fn(),
    loggerSuccess: vi.fn(),
    resolveBuildToolBin: vi.fn(
      (_tool: string, _cwd: string, bin: string) => bin,
    ),
    spawn: vi.fn(),
  }))

vi.mock('../../../../../src/commands/manifest/scripts/build-tool.mts', () => ({
  resolveBuildToolBin,
}))
vi.mock('../../../../../src/sea/runtime.mts', () => ({ isSea: () => false }))
vi.mock('../../../../../src/utils/spawn.mts', () => ({ spawn }))
vi.mock('../../../../../src/utils/logger.mts', () => ({
  logger: {
    error: vi.fn(),
    fail: loggerFail,
    group: vi.fn(),
    groupEnd: vi.fn(),
    info: vi.fn(),
    log,
    success: loggerSuccess,
    warn: vi.fn(),
  },
}))

import { convertSbtToMaven } from '../../../../../src/commands/manifest/convert_sbt_to_maven.mts'

describe('sbt POM conversion', () => {
  let cwd: string

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-sbt-pom-'))
    resolveBuildToolBin.mockClear()
    spawn.mockReset()
    log.mockClear()
    loggerFail.mockClear()
    loggerSuccess.mockClear()
    process.exitCode = 0
  })

  afterEach(async () => {
    process.exitCode = 0
    await fs.rm(cwd, { recursive: true, force: true })
  })

  it('copies one generated POM out of target into the requested project file', async () => {
    const targetPom = path.join(cwd, 'module', 'target', 'generated.pom')
    await fs.mkdir(path.dirname(targetPom), { recursive: true })
    await fs.writeFile(targetPom, '<project />')
    spawn.mockResolvedValue({
      stdout: `Wrote ${targetPom}\n`,
      stderr: '',
    })

    await convertSbtToMaven({
      bin: './sbt',
      cwd,
      out: 'module/pom.xml',
      sbtOpts: ['-Dsbt.supershell=false'],
      verbose: false,
    })

    expect(await fs.readFile(path.join(cwd, 'module', 'pom.xml'), 'utf8')).toBe(
      '<project />',
    )
    expect(spawn).toHaveBeenCalledWith(
      './sbt',
      ['makePom', '-Dsbt.supershell=false'],
      { cwd },
    )
    expect(loggerSuccess).toHaveBeenCalledWith('Generated 1 pom file')
  })

  it('prints a generated POM when stdout is requested for one project', async () => {
    const targetPom = path.join(cwd, 'target', 'generated.pom')
    await fs.mkdir(path.dirname(targetPom), { recursive: true })
    await fs.writeFile(targetPom, '<project id="one" />')
    spawn.mockResolvedValue({ stdout: `Wrote ${targetPom}\n`, stderr: '' })

    await convertSbtToMaven({
      bin: 'sbt',
      cwd,
      out: '-',
      sbtOpts: [],
      verbose: false,
    })

    expect(log).toHaveBeenCalledWith('<project id="one" />')
    expect(loggerSuccess).toHaveBeenCalledWith('OK')
  })

  it('rejects stdout when sbt generates multiple project POMs', async () => {
    const firstPom = path.join(cwd, 'first', 'target', 'first.pom')
    const secondPom = path.join(cwd, 'second', 'target', 'second.pom')
    spawn.mockResolvedValue({
      stdout: `Wrote ${firstPom}\nWrote ${secondPom}\n`,
      stderr: '',
    })

    await convertSbtToMaven({
      bin: 'sbt',
      cwd,
      out: '-',
      sbtOpts: [],
      verbose: false,
    })

    expect(process.exitCode).toBe(1)
    expect(loggerFail).toHaveBeenCalledWith(
      'Requested output target was stdout but there are multiple generated files',
    )
  })

  it('sets a failing exit code when sbt reports errors on stderr', async () => {
    spawn.mockResolvedValue({ stdout: '', stderr: 'build failed' })

    await convertSbtToMaven({
      bin: 'sbt',
      cwd,
      out: 'pom.xml',
      sbtOpts: [],
      verbose: false,
    })

    expect(process.exitCode).toBe(1)
    expect(loggerFail).toHaveBeenCalledWith(
      'There were errors while running sbt',
    )
  })

  it('atomically writes POMs into projects using the configured output name', async () => {
    const projects = ['core', 'tools']
    const poms = await Promise.all(
      projects.map(async project => {
        const file = path.join(cwd, project, 'target', 'generated.pom')
        await fs.mkdir(path.dirname(file), { recursive: true })
        await fs.writeFile(file, `<project id="${project}" />`)
        return file
      }),
    )
    spawn.mockResolvedValue({
      stdout: poms.map(file => `Wrote ${file}\n`).join(''),
      stderr: '',
    })

    await expect(
      convertSbtToMaven({
        bin: 'sbt',
        cwd,
        out: 'pom.xml',
        outSource: 'socket.json',
        sbtOpts: [],
        verbose: false,
      }),
    ).resolves.toBe(true)
    const saved = await Promise.all(
      projects.map(project =>
        fs.readFile(path.join(cwd, project, 'pom.xml'), 'utf8'),
      ),
    )
    expect(saved).toEqual(['<project id="core" />', '<project id="tools" />'])
    expect(loggerSuccess).toHaveBeenCalledWith('Generated 2 pom files')
  })

  it.each(['before-mkdir', 'after-mkdir'])(
    'rejects a newly redirected configured POM destination (%s)',
    async phase => {
      const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'sbt-outside-'))
      const poms = await Promise.all(
        ['first', 'second'].map(async project => {
          const file = path.join(cwd, project, 'target', 'generated.pom')
          await fs.mkdir(path.dirname(file), { recursive: true })
          await fs.writeFile(file, '<project />')
          return file
        }),
      )
      spawn.mockResolvedValue({
        stdout: poms.map(file => `Wrote ${file}\n`).join(''),
        stderr: '',
      })
      const destDir = path.join(cwd, 'second')
      const redirect = async () => {
        await fs.rename(destDir, path.join(cwd, 'previous-second'))
        await fs.symlink(outside, destDir, 'junction')
      }
      const copyFile = fs.copyFile
      const mkdir = fs.mkdir
      const copy = vi.spyOn(fs, 'copyFile')
      const create = vi.spyOn(fs, 'mkdir')
      if (phase === 'before-mkdir') {
        copy.mockImplementationOnce(async (source, target, flags) => {
          await copyFile(source, target, flags)
          await redirect()
        })
      } else {
        create.mockImplementation(
          async (dir, options?: { recursive?: boolean }) => {
            const result = await mkdir(dir, options)
            if (dir === destDir) {
              await redirect()
            }
            return result
          },
        )
      }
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
        expect(await fs.readdir(outside)).toEqual([])
        expect(process.exitCode).toBe(1)
      } finally {
        copy.mockRestore()
        create.mockRestore()
        await fs.rm(outside, { recursive: true, force: true })
      }
    },
  )

  it('reports a missing POM instead of printing a successful stdout conversion', async () => {
    const missing = path.join(cwd, 'target', 'missing.pom')
    spawn.mockResolvedValue({ stdout: `Wrote ${missing}\n`, stderr: '' })

    await expect(
      convertSbtToMaven({
        bin: 'sbt',
        cwd,
        out: '-',
        sbtOpts: [],
        verbose: false,
      }),
    ).resolves.toBe(false)
    expect(loggerFail).toHaveBeenCalledWith(
      expect.stringContaining('Could not read generated POM'),
    )
    expect(loggerSuccess).not.toHaveBeenCalled()
  })

  it('reports how many generated POMs could be copied when the source disappears', async () => {
    const missing = path.join(cwd, 'target', 'missing.pom')
    spawn.mockResolvedValue({ stdout: `Wrote ${missing}\n`, stderr: '' })

    await expect(
      convertSbtToMaven({
        bin: 'sbt',
        cwd,
        out: 'pom.xml',
        sbtOpts: [],
        verbose: false,
      }),
    ).resolves.toBe(false)
    expect(loggerFail).toHaveBeenCalledWith('Copied 0 of 1 generated POMs')
  })

  it('reports when sbt exits successfully without generating a POM', async () => {
    spawn.mockResolvedValue({ stdout: '', stderr: '' })

    await convertSbtToMaven({
      bin: 'sbt',
      cwd,
      out: 'pom.xml',
      sbtOpts: [],
      verbose: false,
    })

    expect(process.exitCode).toBe(1)
    expect(loggerFail).toHaveBeenCalledWith(
      'There were no errors from sbt but it seems to not have generated any poms either',
    )
  })
})
