import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { loggerFail, loggerLog, loggerWarn, resolveBuildToolBin, spawn } =
  vi.hoisted(() => ({
    loggerFail: vi.fn(),
    loggerLog: vi.fn(),
    loggerWarn: vi.fn(),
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
    log: loggerLog,
    success: vi.fn(),
    warn: loggerWarn,
  },
}))

import { convertGradleToMaven } from '../../../../../src/commands/manifest/convert_gradle_to_maven.mts'

describe('Gradle POM conversion', () => {
  let cwd: string

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-gradle-pom-'))
    await fs.writeFile(path.join(cwd, 'gradlew'), '')
    resolveBuildToolBin.mockClear()
    spawn.mockReset()
    loggerFail.mockClear()
    loggerLog.mockClear()
    loggerWarn.mockClear()
    process.exitCode = 0
  })

  afterEach(async () => {
    process.exitCode = 0
    await fs.rm(cwd, { recursive: true, force: true })
  })

  it('passes exclusions to Gradle and reports each generated POM', async () => {
    spawn.mockResolvedValue({
      code: 0,
      stdout: 'POM file copied to: service/pom.xml\n',
      stderr: '',
    })

    await convertGradleToMaven({
      bin: './gradlew',
      cwd,
      excludePaths: [':docs', ':examples'],
      gradleOpts: ['--offline'],
      verbose: false,
    })

    expect(spawn).toHaveBeenCalledWith(
      path.join(cwd, 'gradlew'),
      expect.arrayContaining([
        '-Psocket.excludePaths=:docs,:examples',
        '--offline',
        'pom',
      ]),
      { cwd },
    )
    expect(loggerLog).toHaveBeenCalledWith('- ', 'service/pom.xml')
  })

  it('streams Gradle output directly when verbose mode is enabled', async () => {
    spawn.mockResolvedValue({ code: 0, stdout: '', stderr: '' })

    await convertGradleToMaven({
      bin: './gradlew',
      cwd,
      gradleOpts: [],
      verbose: true,
    })

    expect(spawn).toHaveBeenCalledWith(
      path.join(cwd, 'gradlew'),
      expect.any(Array),
      { cwd, stdio: 'inherit' },
    )
  })

  it('surfaces a failed Gradle exit and sets a nonzero process status', async () => {
    spawn.mockResolvedValue({
      code: 17,
      stdout: '',
      stderr: 'configuration error',
    })

    await convertGradleToMaven({
      bin: './gradlew',
      cwd,
      gradleOpts: [],
      verbose: false,
    })

    expect(process.exitCode).toBe(1)
    expect(loggerFail).toHaveBeenCalledWith('Gradle exited with exit code 17')
  })

  it('reports launcher resolution errors before starting Gradle', async () => {
    resolveBuildToolBin.mockImplementationOnce(() => {
      throw new Error('Gradle unavailable')
    })
    await convertGradleToMaven({
      bin: './gradlew',
      cwd,
      gradleOpts: [],
      verbose: false,
    })
    expect(process.exitCode).toBe(1)
    expect(loggerFail).toHaveBeenCalledWith('Gradle unavailable')
    expect(spawn).not.toHaveBeenCalled()
  })

  it.each([true, false])(
    'reports a Gradle launch failure in verbose mode %s',
    async verbose => {
      const error = new Error('spawn ENOENT')
      spawn.mockRejectedValueOnce(error)
      await convertGradleToMaven({
        bin: './gradlew',
        cwd: path.join(cwd, 'missing'),
        gradleOpts: [],
        verbose,
      })
      expect(process.exitCode).toBe(1)
      expect(loggerWarn).toHaveBeenCalledWith(
        expect.stringContaining('src dir could not be found'),
      )
      expect(loggerFail).toHaveBeenCalledWith(
        expect.stringContaining('unexpected error while generating manifests'),
      )
      if (verbose) {
        expect(loggerLog).toHaveBeenCalledWith(error)
      } else {
        expect(loggerFail).toHaveBeenCalledWith(
          expect.stringContaining('use --verbose'),
        )
      }
    },
  )
})
