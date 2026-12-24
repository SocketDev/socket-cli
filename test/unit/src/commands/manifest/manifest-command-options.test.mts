import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { cmdManifestAuto } from '../../../../../src/commands/manifest/cmd-manifest-auto.mts'
import { cmdManifestConda } from '../../../../../src/commands/manifest/cmd-manifest-conda.mts'
import { cmdManifestDotnet } from '../../../../../src/commands/manifest/cmd-manifest-dotnet.mts'
import { cmdManifestGradle } from '../../../../../src/commands/manifest/cmd-manifest-gradle.mts'
import { cmdManifestKotlin } from '../../../../../src/commands/manifest/cmd-manifest-kotlin.mts'
import { cmdManifestMaven } from '../../../../../src/commands/manifest/cmd-manifest-maven.mts'
import { cmdManifestScala } from '../../../../../src/commands/manifest/cmd-manifest-scala.mts'
import { convertDotnetToFacts } from '../../../../../src/commands/manifest/convert-dotnet-to-facts.mts'
import { convertGradleToMaven } from '../../../../../src/commands/manifest/convert_gradle_to_maven.mts'
import { convertSbtToMaven } from '../../../../../src/commands/manifest/convert_sbt_to_maven.mts'
import { generateAutoManifest } from '../../../../../src/commands/manifest/generate_auto_manifest.mts'
import { handleManifestConda } from '../../../../../src/commands/manifest/handle-manifest-conda.mts'
import { runManifestFacts } from '../../../../../src/commands/manifest/run-manifest-facts.mts'
import { logger } from '../../../../../src/utils/logger.mts'

vi.mock(
  '../../../../../src/commands/manifest/convert-dotnet-to-facts.mts',
  () => ({
    convertDotnetToFacts: vi.fn(),
  }),
)
vi.mock(
  '../../../../../src/commands/manifest/convert_gradle_to_maven.mts',
  () => ({
    convertGradleToMaven: vi.fn(),
  }),
)
vi.mock(
  '../../../../../src/commands/manifest/convert_sbt_to_maven.mts',
  () => ({
    convertSbtToMaven: vi.fn(),
  }),
)
vi.mock(
  '../../../../../src/commands/manifest/generate_auto_manifest.mts',
  () => ({
    generateAutoManifest: vi.fn(),
  }),
)
vi.mock(
  '../../../../../src/commands/manifest/handle-manifest-conda.mts',
  () => ({
    handleManifestConda: vi.fn(),
  }),
)
vi.mock(
  import('../../../../../src/commands/manifest/run-manifest-facts.mts'),
  async original => ({
    ...(await original()),
    runManifestFacts: vi.fn(),
  }),
)

const context = { parentName: 'socket manifest' }

let cwd: string
let exitCode: typeof process.exitCode

beforeEach(async () => {
  cwd = await mkdtemp(path.join(tmpdir(), 'socket-manifest-options-'))
  exitCode = process.exitCode
  process.exitCode = 0
  vi.clearAllMocks()
  for (const method of [
    'fail',
    'group',
    'groupEnd',
    'info',
    'log',
    'success',
    'warn',
  ] as const) {
    vi.spyOn(logger, method).mockReturnValue(logger)
  }
})

afterEach(async () => {
  process.exitCode = exitCode
  vi.restoreAllMocks()
  await rm(cwd, { force: true, recursive: true })
})

async function defaults(manifest: Record<string, unknown>) {
  await writeFile(
    path.join(cwd, 'socket.json'),
    JSON.stringify({ defaults: { manifest } }),
  )
}

describe('JVM manifest options', () => {
  const commands = [
    {
      command: cmdManifestGradle,
      ecosystem: 'gradle',
      bin: 'gradle',
      opts: 'gradleOpts',
    },
    {
      command: cmdManifestKotlin,
      ecosystem: 'gradle',
      bin: 'gradle',
      opts: 'gradleOpts',
    },
    {
      command: cmdManifestMaven,
      ecosystem: 'maven',
      bin: 'mvn',
      opts: 'mavenOpts',
    },
    {
      command: cmdManifestScala,
      ecosystem: 'sbt',
      bin: 'sbt',
      opts: 'sbtOpts',
    },
  ] as const

  it.each(commands)(
    'uses defaults for $command.description',
    async ({ bin, command, ecosystem }) => {
      await command.run([cwd], import.meta, context)

      expect(runManifestFacts).toHaveBeenCalledExactlyOnceWith({
        bin,
        buildOpts: [],
        cwd,
        ecosystem,
        excludeConfigs: '',
        excludePaths: [],
        ignoreUnresolved: false,
        includeConfigs: '',
        javaHome: undefined,
        skipTooling: false,
        verbose: false,
      })
    },
  )

  it.each(commands)(
    'combines flags with socket.json for $command.description',
    async ({ command, ecosystem, opts }) => {
      const javaHome = path.join(cwd, 'jdk')
      await defaults({
        [ecosystem]: {
          bin: 'configured-tool',
          [opts]: '--profile "test build"',
          excludeConfigs: 'test',
          ignoreUnresolved: true,
          includeConfigs: 'runtime',
          javaHome,
          skipTooling: true,
          verbose: true,
        },
      })

      await command.run(
        [
          cwd,
          '--include-configs=compile',
          '--exclude-paths=vendor,fixtures/**',
        ],
        import.meta,
        context,
      )

      expect(runManifestFacts).toHaveBeenCalledExactlyOnceWith({
        bin: 'configured-tool',
        buildOpts: ['--profile', 'test build'],
        cwd,
        ecosystem,
        excludeConfigs: 'test',
        excludePaths: ['vendor', 'fixtures/**'],
        ignoreUnresolved: true,
        includeConfigs: 'compile',
        javaHome,
        skipTooling: true,
        verbose: true,
      })
    },
  )

  it.each(commands)(
    'stops before running a build for $command.description',
    async ({ command }) => {
      await command.run([cwd, cwd], import.meta, context)
      expect(logger.fail).toHaveBeenCalled()
      expect(runManifestFacts).not.toHaveBeenCalled()

      await command.run([cwd, '--dry-run'], import.meta, context)
      expect(logger.log).toHaveBeenCalledWith(expect.stringContaining('DryRun'))
      expect(runManifestFacts).not.toHaveBeenCalled()
    },
  )

  it.each([cmdManifestGradle, cmdManifestKotlin])(
    'keeps legacy Gradle output available for $description',
    async command => {
      await defaults({ gradle: { facts: true } })
      await command.run(
        [cwd, '--pom', '--include-configs=compile'],
        import.meta,
        context,
      )
      expect(convertGradleToMaven).toHaveBeenCalledExactlyOnceWith({
        bin: 'gradle',
        cwd,
        excludePaths: [],
        gradleOpts: [],
        verbose: false,
      })
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('only apply'),
      )
      expect(runManifestFacts).not.toHaveBeenCalled()

      await command.run([cwd, '--pom', '--facts'], import.meta, context)
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('mutually exclusive'),
      )
      expect(runManifestFacts).toHaveBeenCalledOnce()
    },
  )

  it('uses configured Scala POM and stdout defaults before applying explicit flags', async () => {
    await defaults({
      sbt: {
        facts: false,
        includeConfigs: 'compile',
        stdout: true,
      },
    })
    await cmdManifestScala.run([cwd], import.meta, context)
    expect(convertSbtToMaven).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ cwd, out: '-' }),
    )
    expect(runManifestFacts).not.toHaveBeenCalled()

    await cmdManifestScala.run([cwd, '--facts', '--pom'], import.meta, context)
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('mutually exclusive'),
    )
    expect(runManifestFacts).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ cwd, includeConfigs: 'compile' }),
    )
  })

  it('preserves the source of Scala output paths and rejects facts output overrides', async () => {
    await defaults({ sbt: { outfile: 'generated.xml' } })
    await cmdManifestScala.run([cwd, '--pom'], import.meta, context)
    expect(convertSbtToMaven).toHaveBeenNthCalledWith(1, {
      bin: 'sbt',
      cwd,
      out: 'generated.xml',
      outSource: 'socket.json',
      sbtOpts: [],
      verbose: false,
    })

    await cmdManifestScala.run(
      [cwd, '--pom', '--stdout', '--skip-tooling'],
      import.meta,
      context,
    )
    expect(convertSbtToMaven).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ out: '-' }),
    )
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('only apply'),
    )

    await cmdManifestScala.run([cwd, '--out=custom.xml'], import.meta, context)
    expect(logger.fail).toHaveBeenCalled()
    expect(runManifestFacts).not.toHaveBeenCalled()
  })
})

it('passes a .NET solution filename together with the resolved project options', async () => {
  await defaults({
    dotnet: {
      bin: 'configured-dotnet',
      excludeConfigs: 'test',
      includeConfigs: 'runtime',
      ignoreUnresolved: true,
      skipTooling: true,
      verbose: true,
    },
  })
  const solution = path.join(cwd, 'Example.sln')
  await writeFile(solution, '')

  await cmdManifestDotnet.run(
    [solution, '--dotnet-opts=--verbosity minimal', '--exclude-paths=fixtures'],
    import.meta,
    context,
  )

  expect(convertDotnetToFacts).toHaveBeenCalledExactlyOnceWith({
    config: expect.objectContaining({
      bin: 'configured-dotnet',
      buildOpts: ['--verbosity', 'minimal'],
      excludeConfigs: 'test',
      ignoreUnresolved: true,
      includeConfigs: 'runtime',
      skipTooling: true,
      verbose: true,
    }),
    cwd,
    entryFile: 'Example.sln',
    excludePaths: ['fixtures'],
  })
})

it.each([cmdManifestConda, cmdManifestDotnet])(
  'rejects too many manifest inputs for $description',
  async command => {
    await command.run([cwd, cwd], import.meta, context)
    expect(logger.fail).toHaveBeenCalled()
  },
)

it('does not start .NET generation on a dry run or invalid exclusion', async () => {
  await cmdManifestDotnet.run([cwd, '--dry-run'], import.meta, context)
  expect(logger.log).toHaveBeenCalledWith(expect.stringContaining('DryRun'))

  await expect(
    cmdManifestDotnet.run(
      [cwd, '--exclude-paths=../outside'],
      import.meta,
      context,
    ),
  ).rejects.toThrow('cannot escape the scan root')
  expect(convertDotnetToFacts).not.toHaveBeenCalled()
})

describe('Conda manifest paths', () => {
  it('discovers environment.yaml for the default requirements output', async () => {
    await writeFile(path.join(cwd, 'environment.yaml'), '')

    await cmdManifestConda.run([cwd], import.meta, context)

    expect(handleManifestConda).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        cwd,
        filename: 'environment.yaml',
        filenameSource: 'default',
        out: 'requirements.txt',
        outSource: 'default',
      }),
    )
  })

  it('uses the configured paths with socket.json provenance', async () => {
    await defaults({
      conda: { infile: 'input.yaml', outfile: 'output.txt', verbose: true },
    })

    await cmdManifestConda.run([cwd], import.meta, context)

    expect(handleManifestConda).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        filename: 'input.yaml',
        filenameSource: 'socket.json',
        out: 'output.txt',
        outSource: 'socket.json',
        verbose: true,
      }),
    )
  })

  it('honors explicit paths when the configuration defaults to streams', async () => {
    await defaults({ conda: { stdin: true, stdout: true } })
    await cmdManifestConda.run([cwd], import.meta, context)
    expect(handleManifestConda).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ filename: '-', out: '-' }),
    )

    await cmdManifestConda.run(
      [cwd, '--file=input.yaml', '--out=output.txt'],
      import.meta,
      context,
    )
    expect(handleManifestConda).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        filename: 'input.yaml',
        filenameSource: 'cli',
        out: 'output.txt',
        outSource: 'cli',
      }),
    )
  })
})

it('reports empty auto discovery, then delegates once a lock input is present', async () => {
  await cmdManifestAuto.run([cwd], import.meta, context)
  expect(logger.fail).toHaveBeenCalledWith(
    'Could not find a supported project in this folder.',
  )
  expect(process.exitCode).toBe(1)
  expect(generateAutoManifest).not.toHaveBeenCalled()

  await writeFile(path.join(cwd, 'environment.yml'), 'dependencies: []\n')
  await cmdManifestAuto.run(
    [cwd, '--verbose', '--exclude-paths=fixtures'],
    import.meta,
    context,
  )

  expect(generateAutoManifest).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      cwd,
      detected: expect.objectContaining({ count: 1 }),
      excludePaths: ['fixtures'],
      verbose: true,
    }),
  )
})
