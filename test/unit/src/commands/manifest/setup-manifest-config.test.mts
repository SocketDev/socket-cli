import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

// Simulates a real prompt: pressing Enter with nothing typed returns
// whatever `default` was shown - the same contract inquirer honors. This is
// exactly the behavior that made `askForBin` freeze a hardcoded tool
// fallback (e.g. 'mvn') into socket.json when the user never typed anything.
vi.mock('../../../../../src/utils/prompts.mts', () => ({
  input: vi.fn(async ({ default: def }: { default?: string }) => def ?? ''),
  select: vi.fn(async ({ default: def }: { default?: string }) => def ?? ''),
}))

import { handleManifestSetup } from '../../../../../src/commands/manifest/handle-manifest-setup.mts'
import {
  setupDotnet,
  setupGradle,
  setupManifestConfig,
  setupMaven,
  setupReachability,
  setupSbt,
} from '../../../../../src/commands/manifest/setup-manifest-config.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import { input, select } from '../../../../../src/utils/prompts.mts'
import {
  BUILD_QUESTION,
  JDK_PROMPT,
  JDK_QUESTION,
  RUNTIME_PROMPT,
  RUNTIME_QUESTION,
  answerPrompts,
} from '../../../../setup-prompts.mts'

import type { BuildTool } from '../../../../../src/commands/manifest/scripts/build-tool.mts'
import type { ReachabilityDefaults } from '../../../../../src/utils/socket-json.mts'

// The wizards that end with the shared facts options.
const FACTS_SETUPS = [
  ['dotnet', setupDotnet],
  ['gradle', setupGradle],
  ['maven', setupMaven],
  ['sbt', setupSbt],
] as const

afterEach(() => {
  vi.restoreAllMocks()
  vi.mocked(input).mockReset()
  vi.mocked(select).mockReset()
  answerPrompts()
})

describe('manifest setup selection', () => {
  it('leaves the project unchanged when the user exits before choosing a generator', async () => {
    const cwd = await fs.mkdtemp(
      path.join(os.tmpdir(), 'socket-manifest-exit-'),
    )
    try {
      expect(await setupManifestConfig(cwd)).toEqual({
        ok: true,
        data: { canceled: true },
      })
      await expect(fs.readdir(cwd)).resolves.toEqual([])
    } finally {
      await fs.rm(cwd, { recursive: true, force: true })
    }
  })

  it('lists detected generators first while keeping choices for the same tool together', async () => {
    const cwd = await fs.mkdtemp(
      path.join(os.tmpdir(), 'socket-manifest-detection-order-'),
    )
    try {
      await Promise.all(
        ['pom.xml', 'build.gradle', 'build.sbt', 'App.csproj'].map(name =>
          fs.writeFile(path.join(cwd, name), ''),
        ),
      )
      answerPrompts()

      await expect(setupManifestConfig(cwd)).resolves.toEqual({
        ok: true,
        data: { canceled: true },
      })

      const choices = vi.mocked(select).mock.calls[0]?.[0].choices ?? []
      expect(choices.slice(0, 6).map(choice => choice.name)).toEqual([
        '.NET (dotnet)'.padEnd(30, ' ') + ' [detected]',
        'Gradle'.padEnd(30, ' ') + ' [detected]',
        'Kotlin (gradle)'.padEnd(30, ' ') + ' [detected]',
        'Scala (gradle)'.padEnd(30, ' ') + ' [detected]',
        'Maven'.padEnd(30, ' ') + ' [detected]',
        'Scala (sbt)'.padEnd(30, ' ') + ' [detected]',
      ])
    } finally {
      await fs.rm(cwd, { recursive: true, force: true })
    }
  })

  it('returns malformed existing configuration without overwriting the file', async () => {
    const cwd = await fs.mkdtemp(
      path.join(os.tmpdir(), 'socket-manifest-invalid-config-'),
    )
    const contents = '{invalid json'
    try {
      await fs.writeFile(path.join(cwd, 'socket.json'), contents)
      vi.mocked(select).mockResolvedValueOnce('maven')

      await expect(setupManifestConfig(cwd)).resolves.toMatchObject({
        ok: false,
      })
      await expect(
        fs.readFile(path.join(cwd, 'socket.json'), 'utf8'),
      ).resolves.toBe(contents)
    } finally {
      await fs.rm(cwd, { recursive: true, force: true })
    }
  })

  it('writes Maven defaults after the user selects Maven and confirms saving', async () => {
    const cwd = await fs.mkdtemp(
      path.join(os.tmpdir(), 'socket-manifest-maven-'),
    )
    try {
      vi.mocked(select)
        .mockResolvedValueOnce('maven')
        .mockResolvedValueOnce('')
        .mockResolvedValueOnce('')
        .mockResolvedValueOnce('')
        .mockResolvedValueOnce(true)

      const success = vi.spyOn(logger, 'success').mockReturnValue(logger)
      await handleManifestSetup(cwd, false)
      expect(success).toHaveBeenCalledWith('Setup complete')
      const savedConfig = JSON.parse(
        await fs.readFile(path.join(cwd, 'socket.json'), 'utf8'),
      ) as { defaults?: { manifest?: { maven?: { bin?: string } } } }
      expect(savedConfig.defaults?.manifest?.maven).toBeDefined()
    } finally {
      await fs.rm(cwd, { recursive: true, force: true })
    }
  })

  it.for([
    ['dotnet', 'dotnet'],
    ['gradle', 'gradle'],
    ['sbt', 'sbt'],
  ] as const)(
    'routes a selected %s generator through its wizard and persists its defaults',
    async ({ 0: ecosystem, 1: key }) => {
      const cwd = await fs.mkdtemp(
        path.join(os.tmpdir(), `socket-manifest-${ecosystem}-`),
      )
      answerPrompts()
      vi.mocked(select).mockImplementation(async ({ message }) => {
        if (message === 'Select ecosystem manifest generator to configure') {
          return ecosystem
        }
        if (message.startsWith('Do you want to write the new config')) {
          return true
        }
        return ''
      })

      try {
        expect(await setupManifestConfig(cwd)).toMatchObject({ ok: true })
        const savedConfig = JSON.parse(
          await fs.readFile(path.join(cwd, 'socket.json'), 'utf8'),
        ) as { defaults?: { manifest?: Record<string, unknown> } }
        expect(savedConfig.defaults?.manifest).toHaveProperty(key)
      } finally {
        await fs.rm(cwd, { recursive: true, force: true })
      }
    },
  )

  it('writes Conda defaults for a disabled generator and its environment files', async () => {
    const cwd = await fs.mkdtemp(
      path.join(os.tmpdir(), 'socket-manifest-conda-'),
    )
    try {
      vi.mocked(select)
        .mockResolvedValueOnce('conda')
        .mockResolvedValueOnce('')
        .mockResolvedValueOnce('')
        .mockResolvedValueOnce('')
        .mockResolvedValueOnce(true)

      expect(await setupManifestConfig(cwd)).toMatchObject({ ok: true })
      const savedConfig = JSON.parse(
        await fs.readFile(path.join(cwd, 'socket.json'), 'utf8'),
      ) as {
        defaults?: {
          manifest?: {
            conda?: {
              disabled?: boolean
              infile?: string
              outfile?: string
            }
          }
        }
      }
      expect(savedConfig.defaults?.manifest?.conda).toMatchObject({
        disabled: true,
        infile: 'environment.yml',
        outfile: 'requirements.txt',
      })
    } finally {
      await fs.rm(cwd, { recursive: true, force: true })
    }
  })

  it('leaves socket.json unchanged when the user declines the completed config', async () => {
    const cwd = await fs.mkdtemp(
      path.join(os.tmpdir(), 'socket-manifest-decline-save-'),
    )
    try {
      await fs.writeFile(
        path.join(cwd, 'socket.json'),
        JSON.stringify({
          version: 1,
          defaults: { manifest: { maven: { bin: 'mvn' } } },
        }),
      )
      vi.mocked(select)
        .mockResolvedValueOnce('maven')
        .mockResolvedValueOnce('')
        .mockResolvedValueOnce('')
        .mockResolvedValueOnce(false)

      expect(await setupManifestConfig(cwd)).toEqual({
        ok: true,
        data: { canceled: true },
      })
      await expect(
        fs.readFile(path.join(cwd, 'socket.json'), 'utf8'),
      ).resolves.toBe(
        JSON.stringify({
          version: 1,
          defaults: { manifest: { maven: { bin: 'mvn' } } },
        }),
      )
    } finally {
      await fs.rm(cwd, { recursive: true, force: true })
    }
  })

  it('configures Conda to read from stdin and print generated requirements', async () => {
    const cwd = await fs.mkdtemp(
      path.join(os.tmpdir(), 'socket-manifest-conda-stdout-'),
    )
    try {
      vi.mocked(select)
        .mockResolvedValueOnce('conda')
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce('yes')
        .mockResolvedValueOnce('yes')
        .mockResolvedValueOnce(true)
      vi.mocked(input).mockResolvedValueOnce('-')

      expect(await setupManifestConfig(cwd)).toMatchObject({ ok: true })
      const savedConfig = JSON.parse(
        await fs.readFile(path.join(cwd, 'socket.json'), 'utf8'),
      ) as {
        defaults?: {
          manifest?: {
            conda?: {
              disabled?: boolean
              infile?: string
              stdin?: boolean
              stdout?: boolean
              verbose?: boolean
            }
          }
        }
      }
      expect(savedConfig.defaults?.manifest?.conda).toEqual({
        stdin: true,
        stdout: true,
        verbose: true,
      })
    } finally {
      await fs.rm(cwd, { recursive: true, force: true })
    }
  })
})

describe('setup wizards', () => {
  it.for(FACTS_SETUPS)(
    '%s returns canceled when the user cancels a shared config filter',
    async ({ 1: setup }) => {
      answerPrompts()
      vi.mocked(input).mockImplementation(
        async ({ default: value, message }) =>
          message.startsWith('(--include-configs)')
            ? undefined
            : ((value as string | undefined) ?? ''),
      )

      await expect(setup({})).resolves.toEqual({
        ok: true,
        data: { canceled: true },
      })
    },
  )

  it.for(
    FACTS_SETUPS.flatMap(({ 0: tool, 1: setup }) => [
      { answer: 'yes', canceled: false, setup, stored: true, tool },
      { answer: 'no', canceled: false, setup, stored: false, tool },
      { answer: undefined, canceled: true, setup, stored: undefined, tool },
    ]),
  )(
    '$tool stores the --skip-tooling answer $answer',
    async ({ answer, canceled, setup, stored }) => {
      answerPrompts({ '(--skip-tooling)': answer })
      const config: { skipTooling?: boolean | undefined } = {}

      await expect(setup(config)).resolves.toEqual({
        ok: true,
        data: { canceled },
      })
      expect(config.skipTooling).toBe(stored)
    },
  )

  it.for(
    FACTS_SETUPS.flatMap(({ 0: tool, 1: setup }) => [
      {
        includeTooling: false,
        setup,
        shown: 'yes',
        skipTooling: undefined,
        tool,
      },
      {
        includeTooling: 'false',
        setup,
        shown: 'yes',
        skipTooling: undefined,
        tool,
      },
      { includeTooling: null, setup, shown: '', skipTooling: undefined, tool },
      {
        includeTooling: true,
        setup,
        shown: 'no',
        skipTooling: undefined,
        tool,
      },
      { includeTooling: false, setup, shown: 'no', skipTooling: false, tool },
    ]),
  )(
    '$tool replaces includeTooling $includeTooling, offering --skip-tooling $shown',
    async ({ includeTooling, setup, shown, skipTooling }) => {
      const prompts = answerPrompts({ '(--skip-tooling)': '' })
      const config: Record<string, unknown> = { includeTooling, skipTooling }

      await setup(config)

      expect(prompts.shown('(--skip-tooling)')).toEqual([shown])
      expect(config).not.toHaveProperty('includeTooling')
    },
  )

  it.for(FACTS_SETUPS)(
    '%s returns canceled when the user cancels the default verbose preference',
    async ({ 1: setup }) => {
      answerPrompts()
      vi.mocked(select).mockImplementation(
        async ({ default: value, message }) =>
          message.startsWith('(--verbose)')
            ? undefined
            : ((value as string | undefined) ?? ''),
      )

      await expect(setup({})).resolves.toEqual({
        ok: true,
        data: { canceled: true },
      })
    },
  )

  it.for(FACTS_SETUPS)(
    '%s leaves a fresh config empty when every prompt is left blank, instead of freezing the hardcoded bin fallback',
    async ({ 1: setup }) => {
      const config: Record<string, unknown> = {}

      const result = await setup(config)

      expect(result).toEqual({ ok: true, data: { canceled: false } })
      expect(config).toEqual({})
    },
  )

  it.for(FACTS_SETUPS)(
    '%s returns canceled when its executable prompt is canceled',
    async ({ 1: setup }) => {
      answerPrompts()
      vi.mocked(input).mockResolvedValueOnce(undefined)
      const config: Record<string, unknown> = {}

      expect(await setup(config)).toEqual({
        ok: true,
        data: { canceled: true },
      })
      expect(config).toEqual({})
    },
  )

  it.for([
    [setupDotnet, '(--dotnet-opts)'],
    [setupGradle, '(--gradle-opts)'],
    [setupMaven, '(--maven-opts)'],
    [setupSbt, '(--sbt-opts)'],
    [setupGradle, 'What JDK'],
    [setupMaven, 'What JDK'],
    [setupSbt, 'What JDK'],
    [setupGradle, '(--facts / --pom)'],
    [setupSbt, '(--facts / --pom)'],
    ...FACTS_SETUPS.flatMap(([, setup]) => [
      [setup, '(--exclude-configs)'] as const,
      [setup, '(--ignore-unresolved)'] as const,
    ]),
  ] as const)(
    '%s stops when the %s prompt is canceled',
    async ({ 0: setup, 1: question }) => {
      const { messages } = answerPrompts({ [question]: undefined })
      await expect(setup({})).resolves.toEqual({
        ok: true,
        data: { canceled: true },
      })
      expect(messages.at(-1)).toMatch(question)
    },
  )
})

describe('setupGradle/setupMaven/setupSbt', () => {
  it.each([
    ['yes', '', { stdout: true }],
    ['', '-', { stdout: true }],
    ['', '', {}],
  ] as const)(
    'stores sbt pom output for stdout %j and outfile %j',
    async (stdout, outfile, expected) => {
      answerPrompts({
        '(--facts / --pom)': 'no',
        '(--stdout)': stdout,
        '(--out)': outfile,
      })
      const config = {}
      await expect(setupSbt(config)).resolves.toEqual({
        ok: true,
        data: { canceled: false },
      })
      expect(config).toEqual({ facts: false, ...expected })
    },
  )

  it.each(['(--stdout)', '(--out)'])(
    'cancels sbt pom setup at %s',
    async question => {
      answerPrompts({
        '(--facts / --pom)': 'no',
        '(--stdout)': 'no',
        [question]: undefined,
      })
      await expect(setupSbt({})).resolves.toEqual({
        ok: true,
        data: { canceled: true },
      })
    },
  )

  it('still shows and accepts a prior explicit bin value unchanged', async () => {
    const config: Record<string, unknown> = {
      bin: './custom-gradlew',
    }

    await setupGradle(config)

    expect(config['bin']).toBe('./custom-gradlew')
  })

  it('preserves an explicit null (already-cleared) field on a blank re-prompt, instead of deleting it back into inheriting', async () => {
    const config: Record<string, unknown> = {
      bin: null,
      gradleOpts: null,
      javaHome: null,
    }

    await setupGradle(config)

    expect(config['bin']).toBeNull()
    expect(config['javaHome']).toBeNull()
    expect(config['gradleOpts']).toBeNull()
  })

  it('asks the facts/pom question by default', async () => {
    const { messages } = answerPrompts()

    await setupGradle({})
    await setupSbt({})

    expect(messages.some(m => m.includes('--facts / --pom'))).toBe(true)
  })

  it('saves the selected sbt pom output path without asking facts-only options', async () => {
    const { messages } = answerPrompts()
    vi.mocked(select)
      .mockResolvedValueOnce('no')
      .mockResolvedValueOnce('no')
      .mockResolvedValueOnce('')
    vi.mocked(input)
      .mockResolvedValueOnce('')
      .mockResolvedValueOnce('')
      .mockResolvedValueOnce('')
      .mockResolvedValueOnce('project.pom.xml')

    const config: Record<string, unknown> = {}

    expect(await setupSbt(config)).toEqual({
      ok: true,
      data: { canceled: false },
    })
    expect(config).toEqual({ facts: false, outfile: 'project.pom.xml' })
    expect(
      messages.some(message => message.includes('--include-configs')),
    ).toBe(false)
  })

  it.for([
    ['gradle', setupGradle],
    ['sbt', setupSbt],
  ] as const)(
    '%s in pom mode replaces includeTooling without asking',
    async ({ 1: setup }) => {
      const { messages } = answerPrompts()
      const config: Record<string, unknown> = {
        facts: false,
        includeTooling: false,
      }

      await setup(config)

      expect(config['facts']).toBe(false)
      expect(config).not.toHaveProperty('includeTooling')
      expect(config['skipTooling']).toBe(true)
      expect(messages.some(m => m.includes('--skip-tooling'))).toBe(false)
    },
  )

  it('skips the facts/pom question entirely when factsOnly is set, going straight to facts-only options', async () => {
    const { messages } = answerPrompts()

    await setupGradle({}, { factsOnly: true })
    await setupSbt({}, { factsOnly: true })

    expect(messages.some(m => m.includes('--facts / --pom'))).toBe(false)
    // The facts-only options (config filters) still ask, just without the
    // facts/pom choice gating them.
    expect(messages.some(m => m.includes('--ignore-unresolved'))).toBe(true)
  })
})

describe('setup wizards without dynamic SBOM inference', () => {
  it.for(FACTS_SETUPS)(
    '%s never asks for the reachability settings, leaving them as they are',
    async ({ 1: setup }) => {
      const { messages } = answerPrompts()
      const config: Record<string, unknown> = {
        reachability: { build: 'compile' },
      }

      await setup(config)

      for (const question of [BUILD_QUESTION, JDK_QUESTION, RUNTIME_QUESTION]) {
        expect(messages).not.toContain(question)
      }
      expect(config['reachability']).toEqual({ build: 'compile' })
    },
  )
})

describe('Conda setup wizard', () => {
  it.for([
    'enabled',
    'input file',
    'stdout',
    'output file',
    'verbose',
  ] as const)(
    'returns canceled when the user cancels the %s prompt',
    async canceledPrompt => {
      const cwd = await fs.mkdtemp(
        path.join(os.tmpdir(), 'socket-manifest-conda-cancel-'),
      )
      vi.mocked(select).mockImplementation(async ({ message }) => {
        if (message === 'Select ecosystem manifest generator to configure') {
          return 'conda'
        }
        if (message.startsWith('Do you want to enable or disable')) {
          return canceledPrompt === 'enabled' ? undefined : true
        }
        if (message.startsWith('(--stdout)')) {
          return canceledPrompt === 'stdout' ? undefined : 'no'
        }
        if (message.startsWith('(--verbose)')) {
          return canceledPrompt === 'verbose' ? undefined : 'no'
        }
        return true
      })
      vi.mocked(input).mockImplementation(
        async ({ default: value, message }) => {
          if (message.startsWith('(--file)')) {
            return canceledPrompt === 'input file'
              ? undefined
              : ((value as string | undefined) ?? '')
          }
          if (message.startsWith('(--out)')) {
            return canceledPrompt === 'output file'
              ? undefined
              : ((value as string | undefined) ?? '')
          }
          return (value as string | undefined) ?? ''
        },
      )

      try {
        await expect(setupManifestConfig(cwd)).resolves.toEqual({
          ok: true,
          data: { canceled: true },
        })
        await expect(fs.readdir(cwd)).resolves.toEqual([])
      } finally {
        await fs.rm(cwd, { recursive: true, force: true })
      }
    },
  )

  it('clears prior Conda input and output paths when both answers are blank', async () => {
    const cwd = await fs.mkdtemp(
      path.join(os.tmpdir(), 'socket-manifest-conda-clear-paths-'),
    )
    try {
      await fs.writeFile(
        path.join(cwd, 'socket.json'),
        JSON.stringify({
          version: 1,
          defaults: {
            manifest: {
              conda: { infile: 'old.yml', outfile: 'old.txt' },
            },
          },
        }),
      )
      vi.mocked(select).mockImplementation(async ({ message }) => {
        if (message === 'Select ecosystem manifest generator to configure') {
          return 'conda'
        }
        if (message.startsWith('Do you want to enable or disable')) {
          return true
        }
        if (message.startsWith('(--stdout)')) {
          return 'no'
        }
        if (message.startsWith('Do you want to write the new config')) {
          return true
        }
        return ''
      })
      vi.mocked(input).mockImplementation(async ({ message }) =>
        message.startsWith('(--file)') || message.startsWith('(--out)')
          ? ''
          : '',
      )

      await expect(setupManifestConfig(cwd)).resolves.toMatchObject({
        ok: true,
      })
      const savedConfig = JSON.parse(
        await fs.readFile(path.join(cwd, 'socket.json'), 'utf8'),
      ) as { defaults: { manifest: { conda: Record<string, unknown> } } }
      expect(savedConfig.defaults.manifest.conda).not.toHaveProperty('infile')
      expect(savedConfig.defaults.manifest.conda).not.toHaveProperty('outfile')
    } finally {
      await fs.rm(cwd, { recursive: true, force: true })
    }
  })

  it('uses stdout when the Conda output file answer is a dash', async () => {
    const cwd = await fs.mkdtemp(
      path.join(os.tmpdir(), 'socket-manifest-conda-out-stdout-'),
    )
    try {
      vi.mocked(select).mockImplementation(async ({ message }) => {
        if (message === 'Select ecosystem manifest generator to configure') {
          return 'conda'
        }
        if (message.startsWith('Do you want to enable or disable')) {
          return true
        }
        if (message.startsWith('(--stdout)')) {
          return 'no'
        }
        if (message.startsWith('Do you want to write the new config')) {
          return true
        }
        return ''
      })
      vi.mocked(input).mockImplementation(
        async ({ default: value, message }) =>
          message.startsWith('(--out)')
            ? '-'
            : ((value as string | undefined) ?? ''),
      )

      await setupManifestConfig(cwd)
      const savedConfig = JSON.parse(
        await fs.readFile(path.join(cwd, 'socket.json'), 'utf8'),
      ) as { defaults: { manifest: { conda: Record<string, unknown> } } }
      expect(savedConfig.defaults.manifest.conda).toMatchObject({
        stdout: true,
      })
      expect(savedConfig.defaults.manifest.conda).not.toHaveProperty('outfile')
    } finally {
      await fs.rm(cwd, { recursive: true, force: true })
    }
  })

  it('clears prior stdin and file settings when output is redirected to a named file', async () => {
    const cwd = await fs.mkdtemp(
      path.join(os.tmpdir(), 'socket-manifest-conda-clear-'),
    )
    try {
      await fs.writeFile(
        path.join(cwd, 'socket.json'),
        JSON.stringify({
          version: 1,
          defaults: {
            manifest: {
              conda: {
                stdin: true,
                stdout: true,
                infile: 'old.yml',
                outfile: 'old.txt',
              },
            },
          },
        }),
      )
      vi.mocked(select)
        .mockResolvedValueOnce('conda')
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce('no')
        .mockResolvedValueOnce('yes')
        .mockResolvedValueOnce(true)
      vi.mocked(input)
        .mockResolvedValueOnce('environment.prod.yml')
        .mockResolvedValueOnce('requirements-prod.txt')

      expect(await setupManifestConfig(cwd)).toMatchObject({ ok: true })
      const savedConfig = JSON.parse(
        await fs.readFile(path.join(cwd, 'socket.json'), 'utf8'),
      ) as { defaults: { manifest: { conda: Record<string, unknown> } } }
      expect(savedConfig.defaults.manifest.conda).toEqual({
        infile: 'environment.prod.yml',
        outfile: 'requirements-prod.txt',
        verbose: true,
      })
    } finally {
      await fs.rm(cwd, { recursive: true, force: true })
    }
  })
})

// Runs the reachability step on the settings in effect, `reachability`.
// Returns what it leaves in their place.
async function step(
  tool: BuildTool,
  reachability: unknown,
  inherited?: unknown,
): Promise<unknown> {
  // Invalid values are written as a user would.
  const config = {
    reachability: structuredClone(reachability) as
      | ReachabilityDefaults
      | undefined,
  }
  expect(await setupReachability(tool, config, inherited)).toEqual({
    ok: true,
    data: { canceled: false },
  })
  return config.reachability
}

describe('reachability step', () => {
  it('returns canceled when the build preference prompt is canceled', async () => {
    vi.mocked(select).mockResolvedValueOnce(undefined)
    expect(await setupReachability('maven', {}, undefined)).toEqual({
      ok: true,
      data: { canceled: true },
    })
  })

  it('returns canceled when the JDK choice or its value prompt is canceled', async () => {
    vi.mocked(select)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(undefined)
    expect(await setupReachability('maven', {}, undefined)).toEqual({
      ok: true,
      data: { canceled: true },
    })

    vi.mocked(select).mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    vi.mocked(input).mockResolvedValueOnce(undefined)
    expect(await setupReachability('maven', {}, undefined)).toEqual({
      ok: true,
      data: { canceled: true },
    })
  })

  it.for(['gradle', 'maven', 'sbt'] as const)(
    '%s writes the JDK named after a yes to reachability.javaHome',
    async tool => {
      answerPrompts({ [JDK_PROMPT]: '$JAVA17_HOME', [JDK_QUESTION]: true })

      expect(await step(tool, undefined)).toEqual({ javaHome: '$JAVA17_HOME' })
    },
  )

  it('writes nothing on a no and never asks for the JDK', async () => {
    const { asked } = answerPrompts({
      [JDK_PROMPT]: '/never-asked',
      [JDK_QUESTION]: false,
    })

    expect(await step('maven', undefined)).toBeUndefined()
    expect(asked[JDK_PROMPT]).toBeUndefined()
  })

  it('leaves a value it shows as is on a no, neither clearing nor restating it', async () => {
    answerPrompts({ [JDK_QUESTION]: false })

    expect(await step('maven', { javaHome: '/opt/jdk-17' })).toEqual({
      javaHome: '/opt/jdk-17',
    })
  })

  it.for([
    [
      { javaHome: '/opt/jdk-17' },
      {},
      'Keep /opt/jdk-17 as the JDK for reachability analysis',
    ],
    [{}, {}, 'Leave the JDK for reachability analysis unset'],
    [
      { javaHome: '/opt/jdk-11' },
      { javaHome: '/opt/jdk-11' },
      'Keep /opt/jdk-11 as the JDK for reachability analysis, which it inherits',
    ],
    [
      { javaHome: null },
      { javaHome: '/opt/jdk-11' },
      'Leave the JDK for reachability analysis unset',
    ],
  ] as const)(
    'labels the no to the JDK %j, inheriting %j, by what it does',
    async ({ 0: reachability, 1: inherited, 2: label }) => {
      const { noChoice } = answerPrompts({ [JDK_QUESTION]: false })

      await step('maven', reachability, inherited)

      expect(noChoice(JDK_QUESTION)).toEqual([label])
    },
  )

  it.for([
    {
      name: 'its own JDK',
      inherited: undefined,
      left: undefined,
      offered: '/opt/jdk-17',
    },
    {
      name: 'an inherited JDK',
      inherited: { javaHome: '/opt/jdk-17' },
      left: { javaHome: null },
      offered: '/opt/jdk-17',
    },
  ])(
    'offers $name as the default and clears it on a blank answer',
    async ({ inherited, left, offered }) => {
      const { shown } = answerPrompts({
        [JDK_PROMPT]: '',
        [JDK_QUESTION]: true,
      })

      expect(
        await step('maven', { javaHome: '/opt/jdk-17' }, inherited),
      ).toEqual(left)
      expect(shown(JDK_PROMPT)).toEqual([offered])
    },
  )
})

describe('reachability build step', () => {
  it.for(['dotnet', 'gradle', 'maven', 'sbt'] as const)(
    '%s writes compile to reachability.build after a yes',
    async tool => {
      answerPrompts({ [BUILD_QUESTION]: true })

      expect(await step(tool, undefined)).toEqual({ build: 'compile' })
    },
  )

  it.for(['dotnet', 'gradle', 'maven', 'sbt'] as const)(
    '%s leaves reachability.build unset after a no at the top level, never writing none',
    async tool => {
      answerPrompts({ [BUILD_QUESTION]: false })

      expect(await step(tool, undefined)).toBeUndefined()
    },
  )

  it.for(['dotnet', 'gradle', 'maven', 'sbt'] as const)(
    '%s writes none after a no when the project inherits compile',
    async tool => {
      const { shown } = answerPrompts({ [BUILD_QUESTION]: false })

      expect(
        await step(tool, { build: 'compile' }, { build: 'compile' }),
      ).toEqual({ build: 'none' })
      expect(shown(BUILD_QUESTION)).toEqual([true])
    },
  )

  it('leaves the build unset after a no when the project inherits none', async () => {
    answerPrompts({ [BUILD_QUESTION]: false })

    expect(
      await step('gradle', { build: 'none' }, { build: 'none' }),
    ).toBeUndefined()
  })

  it('unsets a build it shows as the default after a no, keeping the JDK', async () => {
    const { shown } = answerPrompts({ [BUILD_QUESTION]: false })

    expect(
      await step('maven', { build: 'compile', javaHome: '/opt/jdk-17' }),
    ).toEqual({ javaHome: '/opt/jdk-17' })
    expect(shown(BUILD_QUESTION)).toEqual([true])
  })

  it('removes a written none after a no', async () => {
    const { shown } = answerPrompts({ [BUILD_QUESTION]: false })

    expect(await step('dotnet', { build: 'none' })).toBeUndefined()
    expect(shown(BUILD_QUESTION)).toEqual([false])
  })

  it('never asks dotnet for a reachability JDK', async () => {
    const { messages } = answerPrompts({ [BUILD_QUESTION]: true })

    expect(await step('dotnet', undefined)).toEqual({ build: 'compile' })
    expect(messages).toContain(BUILD_QUESTION)
    expect(messages.some(m => m.includes('Java'))).toBe(false)
  })
})

describe('reachability runtime step', () => {
  it('writes the runtime named after a yes to reachability.runtimeVersion', async () => {
    answerPrompts({ [RUNTIME_PROMPT]: '8.0', [RUNTIME_QUESTION]: true })

    expect(await step('dotnet', undefined)).toEqual({ runtimeVersion: '8.0' })
  })

  it.for([
    ['8.0', true],
    ['8.0.11', true],
    ['', true],
    ['net8.0', false],
    ['8', false],
  ] as const)('takes %j as an answer: %j', async ({ 0: answer, 1: valid }) => {
    const { asked } = answerPrompts({
      [RUNTIME_PROMPT]: '8.0',
      [RUNTIME_QUESTION]: true,
    })

    await step('dotnet', undefined)

    const result = await asked[RUNTIME_PROMPT]?.[0]?.validate?.(answer)
    if (valid) {
      expect(result).toBe(true)
    } else {
      expect(result).toEqual(expect.stringContaining('major.minor'))
    }
  })

  it('offers an inherited runtime as the default and clears it on a blank answer', async () => {
    const { shown } = answerPrompts({
      [RUNTIME_PROMPT]: '',
      [RUNTIME_QUESTION]: true,
    })

    expect(
      await step(
        'dotnet',
        { runtimeVersion: '9.0' },
        { runtimeVersion: '9.0' },
      ),
    ).toEqual({ runtimeVersion: null })
    expect(shown(RUNTIME_PROMPT)).toEqual(['9.0'])
  })

  it('never asks a JVM build tool for a .NET runtime', async () => {
    const { messages } = answerPrompts()

    await step('maven', undefined)

    expect(messages).not.toContain(RUNTIME_QUESTION)
  })
})

describe('reachability settings written invalid', () => {
  it.for([
    [
      'maven',
      { build: 'always', java_home: '/jdk', javaHome: '/opt/jdk-17' },
      { javaHome: '/opt/jdk-17' },
      ['reachability.build', 'reachability.java_home'],
    ],
    [
      'dotnet',
      { javaHome: '/jdk', runtimeVersion: 'net8.0' },
      undefined,
      ['reachability.javaHome', 'reachability.runtimeVersion'],
    ],
    ['gradle', 'compile', undefined, ['`reachability`']],
  ] as const)(
    '%s replaces %j, keeping only what its builds take',
    async ({ 0: tool, 1: reachability, 2: kept, 3: warned }) => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => logger)

      expect(await step(tool, reachability)).toEqual(kept)
      for (const field of warned) {
        expect(warn).toHaveBeenCalledWith(expect.stringContaining(field))
      }
    },
  )

  it('ignores an invalid inherited value for its defaults, saying where to fix it', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => logger)
    const { shown } = answerPrompts({ [BUILD_QUESTION]: false })
    const inherited = { build: 'always', javaHome: 17 }

    expect(await step('gradle', inherited, inherited)).toBeUndefined()
    expect(shown(BUILD_QUESTION)).toEqual([false])
    expect(warn.mock.calls.map(c => c[0])).toEqual([
      expect.stringContaining(
        '`reachability.build` ("always"), which this build inherits',
      ),
      expect.stringContaining(
        '`reachability.javaHome` (17), which this build inherits',
      ),
    ])
  })

  it('replaces its own invalid values and names the inherited ones', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => logger)
    const inherited = { build: 'compile', javaHome: 17 }

    await step('gradle', { ...inherited, build: 'always' }, inherited)

    expect(warn.mock.calls.map(c => c[0])).toEqual([
      expect.stringContaining('Replacing `reachability.build`'),
      expect.stringContaining(
        '`reachability.javaHome` (17), which this build inherits',
      ),
    ])
  })

  it('shows the inherited value its own invalid value leaves in effect', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => logger)
    const { noChoice } = answerPrompts({ [JDK_QUESTION]: false })

    expect(
      await step('maven', { javaHome: 5 }, { javaHome: '/opt/jdk-11' }),
    ).toBeUndefined()
    expect(noChoice(JDK_QUESTION)).toEqual([
      'Keep /opt/jdk-11 as the JDK for reachability analysis, which it inherits',
    ])
  })
})

describe('setupDotnet', () => {
  it('preserves explicit nulls on a blank re-prompt', async () => {
    const config: Record<string, unknown> = { bin: null, dotnetOpts: null }

    await setupDotnet(config)

    expect(config).toEqual({ bin: null, dotnetOpts: null })
  })

  it('asks for target framework filters, never the facts/pom choice', async () => {
    vi.mocked(input).mockClear()
    vi.mocked(select).mockClear()

    await setupDotnet({})

    const messages = [
      ...vi.mocked(input).mock.calls,
      ...vi.mocked(select).mock.calls,
    ].map(c => c[0].message)
    expect(messages).toEqual(
      expect.arrayContaining(
        ['--dotnet-opts', 'target framework globs', '--ignore-unresolved'].map(
          s => expect.stringContaining(s),
        ),
      ),
    )
    expect(messages).not.toContainEqual(
      expect.stringContaining('--facts / --pom'),
    )
  })
})
