import path from 'node:path'

import { beforeEach, describe, expect, it, vi } from 'vitest'

// Mock the helpers BEFORE importing generateAutoManifest.
vi.mock(
  '../../../../../src/commands/manifest/bazel/extract_bazel_to_maven.mts',
  () => ({
    extractBazelToMaven: vi.fn(async () => ({
      artifactCount: 1,
      complete: true,
      manifestPaths: ['/tmp/repo/.socket-auto-manifest/maven_install.json'],
      status: 'complete',
      workspaceOutcomes: [],
    })),
  }),
)
vi.mock(
  '../../../../../src/commands/manifest/convert_gradle_to_maven.mts',
  () => ({
    convertGradleToMaven: vi.fn(async () => undefined),
  }),
)
vi.mock(
  '../../../../../src/commands/manifest/convert_sbt_to_maven.mts',
  () => ({
    convertSbtToMaven: vi.fn(async () => true),
  }),
)
vi.mock(
  '../../../../../src/commands/manifest/convert-dotnet-to-facts.mts',
  () => ({
    convertDotnetToFacts: vi.fn(async () => undefined),
  }),
)
vi.mock(
  '../../../../../src/commands/manifest/run-manifest-facts.mts',
  async importOriginal => ({
    ...(await importOriginal<
      typeof import('../../../../../src/commands/manifest/run-manifest-facts.mts')
    >()),
    runManifestFacts: vi.fn(async () => undefined),
  }),
)
vi.mock(
  '../../../../../src/commands/manifest/handle-manifest-conda.mts',
  () => ({
    handleManifestConda: vi.fn(async () => true),
  }),
)
vi.mock('../../../../../src/utils/socket-json.mts', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../../src/utils/socket-json.mts')
  >()),
  readOrDefaultSocketJson: vi.fn(() => ({})),
}))

import { extractBazelToMaven } from '../../../../../src/commands/manifest/bazel/extract_bazel_to_maven.mts'
import { convertDotnetToFacts } from '../../../../../src/commands/manifest/convert-dotnet-to-facts.mts'
import { convertGradleToMaven } from '../../../../../src/commands/manifest/convert_gradle_to_maven.mts'
import { convertSbtToMaven } from '../../../../../src/commands/manifest/convert_sbt_to_maven.mts'
import { generateAutoManifest } from '../../../../../src/commands/manifest/generate_auto_manifest.mts'
import { handleManifestConda } from '../../../../../src/commands/manifest/handle-manifest-conda.mts'
import { runManifestFacts } from '../../../../../src/commands/manifest/run-manifest-facts.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import { readOrDefaultSocketJson } from '../../../../../src/utils/socket-json.mts'

import type { SocketJson } from '../../../../../src/utils/socket-json.mts'

const baseDetected = {
  bazel: false,
  cdxgen: false,
  conda: false,
  condaFile: '',
  count: 0,
  dotnet: false,
  gradle: false,
  maven: false,
  sbt: false,
}

describe('generateAutoManifest — bazel branch', () => {
  beforeEach(() => {
    vi.mocked(extractBazelToMaven).mockClear()
    vi.mocked(runManifestFacts).mockClear()
    vi.mocked(convertGradleToMaven).mockClear()
    vi.mocked(readOrDefaultSocketJson).mockReturnValue({} as SocketJson)
    vi.mocked(extractBazelToMaven).mockResolvedValue({
      artifactCount: 1,
      complete: true,
      manifestPaths: ['/tmp/repo/.socket-auto-manifest/maven_install.json'],
      status: 'complete',
      workspaceOutcomes: [],
    })
  })

  it('uses the configured sbt POM generator when facts are disabled', async () => {
    const settings = {
      version: 1,
      defaults: {
        manifest: {
          sbt: { facts: false, bin: 'sbt-custom', outfile: 'release.pom' },
        },
      },
    } as SocketJson
    vi.mocked(readOrDefaultSocketJson).mockReturnValue(settings)
    await generateAutoManifest({
      cwd: '/repo',
      detected: { ...baseDetected, sbt: true, count: 1 },
      outputKind: 'text',
      verbose: true,
      hints: { flags: new Set() },
    })
    expect(convertSbtToMaven).toHaveBeenCalledWith(
      expect.objectContaining({
        bin: 'sbt-custom',
        cwd: '/repo',
        out: 'release.pom',
      }),
    )
    expect(runManifestFacts).not.toHaveBeenCalled()
  })

  it('stops when the configured sbt POM generator fails', async () => {
    vi.mocked(readOrDefaultSocketJson).mockReturnValue({
      ...readOrDefaultSocketJson('/repo'),
      defaults: { manifest: { sbt: { facts: false } } },
    })
    vi.mocked(convertSbtToMaven).mockResolvedValueOnce(false)

    await expect(
      generateAutoManifest({
        cwd: '/repo',
        detected: { ...baseDetected, sbt: true, count: 1 },
        outputKind: 'text',
        verbose: false,
      }),
    ).rejects.toThrow('Auto-manifest generation failed for the sbt project')
  })

  it('fails when the Gradle generator sets a failing exit status', async () => {
    const previousExitCode = process.exitCode
    process.exitCode = 0
    vi.mocked(readOrDefaultSocketJson).mockReturnValue({
      ...readOrDefaultSocketJson('/repo'),
      defaults: { manifest: { gradle: { facts: false } } },
    })
    vi.mocked(convertGradleToMaven).mockImplementationOnce(async () => {
      process.exitCode = 1
    })
    try {
      await expect(
        generateAutoManifest({
          cwd: '/repo',
          detected: { ...baseDetected, gradle: true, count: 1 },
          outputKind: 'text',
          verbose: false,
        }),
      ).rejects.toThrow(
        'Auto-manifest generation failed for the gradle project',
      )
    } finally {
      process.exitCode = previousExitCode
    }
  })

  it('calls extractBazelToMaven with outLayout: "flat" and out===cwd when bazel detected and not disabled', async () => {
    await generateAutoManifest({
      cwd: '/tmp/repo',
      detected: { ...baseDetected, bazel: true, count: 1 },
      outputKind: 'text',
      verbose: false,
    })
    expect(extractBazelToMaven).toHaveBeenCalledTimes(1)
    expect(extractBazelToMaven).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: '/tmp/repo',
        out: '/tmp/repo',
        outLayout: 'flat',
        outSource: 'default',
      }),
    )
  })

  it('does NOT call extractBazelToMaven when defaults.manifest.bazel.disabled is true', async () => {
    vi.mocked(readOrDefaultSocketJson).mockReturnValue({
      defaults: { manifest: { bazel: { disabled: true } } },
    } as SocketJson)
    await generateAutoManifest({
      cwd: '/tmp/repo',
      detected: { ...baseDetected, bazel: true, count: 1 },
      outputKind: 'text',
      verbose: false,
    })
    expect(extractBazelToMaven).not.toHaveBeenCalled()
  })

  it('uses the standalone command for project-defined Bazel execution settings', async () => {
    vi.mocked(readOrDefaultSocketJson).mockReturnValue({
      defaults: {
        manifest: {
          bazel: {
            bazel: '/usr/local/bin/bazelisk',
            bazelFlags: '--config=ci',
          },
        },
      },
    } as SocketJson)
    await expect(
      generateAutoManifest({
        cwd: '/tmp/repo',
        detected: { ...baseDetected, bazel: true, count: 1 },
        outputKind: 'text',
        verbose: false,
        hints: { flags: new Set() },
      }),
    ).rejects.toMatchObject({
      message: expect.stringContaining(
        'socket manifest bazel --trust-socket-json',
      ),
    })
    expect(extractBazelToMaven).not.toHaveBeenCalled()
  })

  it('returns generated Bazel Maven sidecar manifest by default', async () => {
    const result = await generateAutoManifest({
      cwd: '/tmp/repo',
      detected: { ...baseDetected, bazel: true, count: 1 },
      outputKind: 'text',
      verbose: false,
    })

    expect(result.generatedFiles).toEqual([
      '/tmp/repo/.socket-auto-manifest/maven_install.json',
    ])
  })

  it('returns no manifests when Bazel finds no Maven dependencies', async () => {
    vi.mocked(extractBazelToMaven).mockResolvedValueOnce({
      artifactCount: 0,
      complete: false,
      manifestPaths: [],
      status: 'noEcosystem',
      workspaceOutcomes: [],
    })
    const result = await generateAutoManifest({
      cwd: '/tmp/repo',
      detected: { ...baseDetected, bazel: true, count: 1 },
      outputKind: 'text',
      verbose: false,
    })

    expect(result.generatedFiles).toEqual([])
  })

  it('throws when Maven hard-fails', async () => {
    vi.mocked(extractBazelToMaven).mockResolvedValueOnce({
      artifactCount: 0,
      complete: false,
      manifestPaths: [],
      status: 'hardFailure',
      workspaceOutcomes: [],
    })
    await expect(
      generateAutoManifest({
        cwd: '/tmp/repo',
        detected: { ...baseDetected, bazel: true, count: 1 },
        outputKind: 'text',
        verbose: false,
      }),
    ).rejects.toThrow(
      'Bazel auto-manifest generation failed for ecosystem(s): maven',
    )
  })

  it('pushes the partial manifests and warns loudly with the incompleteness detail', async () => {
    vi.mocked(extractBazelToMaven).mockResolvedValueOnce({
      artifactCount: 2,
      complete: false,
      manifestPaths: [
        '/tmp/repo/.socket-auto-manifest/maven_install.json',
        '/tmp/repo/.socket-auto-manifest/sub/maven_install.json',
      ],
      status: 'partial',
      workspaceOutcomes: [
        {
          hubs: [{ hub: 'maven', reason: 'cquery-timeout', state: 'failed' }],
          load: 'loaded',
          relPath: 'sub',
        },
      ],
    })
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger)
    try {
      const result = await generateAutoManifest({
        cwd: '/tmp/repo',
        detected: { ...baseDetected, bazel: true, count: 1 },
        outputKind: 'text',
        verbose: false,
      })
      // Hybrid: the partial SBOM is still uploaded.
      expect(result.generatedFiles).toEqual([
        '/tmp/repo/.socket-auto-manifest/maven_install.json',
        '/tmp/repo/.socket-auto-manifest/sub/maven_install.json',
      ])
      const warned = warnSpy.mock.calls.map(c => String(c[0])).join('\n')
      expect(warned).toMatch(/PARTIAL/)
      expect(warned).toMatch(/known-incomplete/)
      // The structured outcome detail surfaces the failing hub.
      expect(warned).toMatch(/sub@maven \(failed\)/)
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('runs BOTH bazel and gradle branches when both are detected', async () => {
    await generateAutoManifest({
      cwd: '/tmp/repo',
      detected: {
        ...baseDetected,
        bazel: true,
        gradle: true,
        count: 2,
      },
      outputKind: 'text',
      verbose: false,
    })
    expect(extractBazelToMaven).toHaveBeenCalledTimes(1)
    // Socket facts is the default for the gradle branch.
    expect(runManifestFacts).toHaveBeenCalledTimes(1)
    expect(convertGradleToMaven).not.toHaveBeenCalled()
  })

  it.for([['--exclude-paths'], [undefined]] as const)(
    'names the exclude-paths flag %s in remedies only when the command takes one',
    async ({ 0: excludePathsFlag }) => {
      await generateAutoManifest({
        cwd: '/tmp/repo',
        detected: { ...baseDetected, maven: true, count: 1 },
        hints: { excludePathsFlag, flags: new Set() },
        outputKind: 'text',
        verbose: false,
      })
      expect(vi.mocked(runManifestFacts).mock.calls[0]?.[0].hints).toEqual(
        expect.objectContaining({ excludePathsFlag }),
      )
    },
  )

  it('uses the gradle pom generator when the scan config disables facts', async () => {
    await generateAutoManifest({
      cwd: '/tmp/repo',
      detected: { ...baseDetected, gradle: true, count: 1 },
      outputKind: 'text',
      sockJson: {
        defaults: { manifest: { gradle: { facts: false } } },
      } as SocketJson,
      verbose: false,
    })
    expect(convertGradleToMaven).toHaveBeenCalledTimes(1)
    expect(runManifestFacts).not.toHaveBeenCalled()
  })

  it('honors socket.json out override (user-supplied .socket-auto-manifest dir)', async () => {
    vi.mocked(readOrDefaultSocketJson).mockReturnValue({
      defaults: {
        manifest: { bazel: { out: './.socket-auto-manifest' } },
      },
    } as SocketJson)
    await generateAutoManifest({
      cwd: process.cwd(),
      detected: { ...baseDetected, bazel: true, count: 1 },
      outputKind: 'text',
      verbose: false,
    })
    expect(extractBazelToMaven).toHaveBeenCalledWith(
      expect.objectContaining({
        out: path.join(process.cwd(), '.socket-auto-manifest'),
        outLayout: 'flat',
        outSource: 'socket.json',
      }),
    )
  })
})

function callFor(ecosystem: string) {
  return vi
    .mocked(runManifestFacts)
    .mock.calls.find(([opts]) => opts.ecosystem === ecosystem)?.[0]
}

describe('generateAutoManifest — JVM facts', () => {
  beforeEach(() => {
    vi.mocked(runManifestFacts).mockReset()
    vi.mocked(readOrDefaultSocketJson).mockReturnValue({} as SocketJson)
  })

  it('runs Maven where the scan starts, leaving it to find its POM', async () => {
    await generateAutoManifest({
      cwd: '/tmp/repo',
      detected: { ...baseDetected, gradle: true, maven: true, count: 2 },
      outputKind: 'text',
      verbose: false,
    })
    expect(callFor('maven')).toMatchObject({ buildOpts: [], cwd: '/tmp/repo' })
    expect(callFor('maven')?.entryFile).toBeUndefined()
    expect(callFor('gradle')).toMatchObject({ cwd: '/tmp/repo' })
  })

  it.for(['dotnet', 'maven'] as const)(
    'fails on a stored includeTooling opt-out of %s before running it',
    async tool => {
      vi.mocked(convertDotnetToFacts).mockClear()
      vi.mocked(readOrDefaultSocketJson).mockReturnValue({
        defaults: { manifest: { [tool]: { includeTooling: false } } },
      } as SocketJson)
      await expect(
        generateAutoManifest({
          cwd: '/tmp/repo',
          detected: { ...baseDetected, [tool]: true, count: 1 },
          outputKind: 'text',
          verbose: false,
        }),
      ).rejects.toThrow(
        `defaults.manifest.${tool} in socket.json: \`includeTooling: false\` is no longer read`,
      )
      expect(convertDotnetToFacts).not.toHaveBeenCalled()
      expect(runManifestFacts).not.toHaveBeenCalled()
    },
  )

  it('takes each JVM build tool its socket.json section as the walk does', async () => {
    vi.mocked(readOrDefaultSocketJson).mockReturnValue({
      defaults: {
        manifest: {
          gradle: {
            excludeConfigs: 'test*',
            gradleOpts: '--offline',
            ignoreUnresolved: true,
            skipTooling: true,
            javaHome: '$GRADLE_JDK',
          },
          maven: { bin: 'mvn', includeConfigs: 'compile', verbose: true },
          sbt: { sbtOpts: '-Dx=1' },
        },
      },
    } as SocketJson)
    await generateAutoManifest({
      cwd: '/tmp/repo',
      detected: { ...baseDetected, gradle: true, maven: true, sbt: true },
      excludePaths: ['docs/**'],
      outputKind: 'text',
      verbose: false,
    })
    expect(callFor('gradle')).toMatchObject({
      buildOpts: ['--offline'],
      excludeBase: '/tmp/repo',
      excludeConfigs: 'test*',
      excludePaths: ['docs/**'],
      ignoreUnresolved: true,
      skipTooling: true,
      javaHome: '$GRADLE_JDK',
    })
    expect(callFor('maven')).toMatchObject({
      bin: 'mvn',
      includeConfigs: 'compile',
      verbose: true,
    })
    expect(callFor('sbt')).toMatchObject({ bin: 'sbt', buildOpts: ['-Dx=1'] })
  })

  // Maven resolves `--settings` from where it starts, and reports a `--file`
  // without its argument.
  it.for(['-f sub/pom.xml -s settings.xml', '-Pci --file'])(
    'passes mavenOpts `%s` to Maven as written, from the scan root',
    async mavenOpts => {
      vi.mocked(readOrDefaultSocketJson).mockReturnValue({
        defaults: { manifest: { maven: { bin: './mvnw', mavenOpts } } },
      } as SocketJson)
      await generateAutoManifest({
        cwd: '/tmp/repo',
        detected: { ...baseDetected, maven: true, count: 1 },
        outputKind: 'text',
        verbose: false,
      })
      expect(callFor('maven')).toMatchObject({
        bin: './mvnw',
        buildOpts: mavenOpts.split(' '),
        cwd: '/tmp/repo',
        excludeBase: '/tmp/repo',
      })
      expect(callFor('maven')?.entryFile).toBeUndefined()
    },
  )

  it('neither sends nor checks the reachability settings, which only dynamic SBOM inference reads', async () => {
    vi.mocked(readOrDefaultSocketJson).mockReturnValue({
      defaults: {
        manifest: {
          dotnet: { reachability: { runtimeVersion: 'latest' } },
          maven: { reachability: { build: 'compile' } },
        },
      },
    } as SocketJson)
    vi.mocked(convertDotnetToFacts).mockClear()

    await generateAutoManifest({
      context: {
        workDir: { dir: '/w', entries: new Map(), purpose: 'reachability' },
      },
      cwd: '/tmp/repo',
      detected: { ...baseDetected, dotnet: true, maven: true, count: 2 },
      outputKind: 'text',
      verbose: false,
    })

    expect(callFor('maven')?.reachability).toBeUndefined()
    expect(
      vi.mocked(convertDotnetToFacts).mock.calls[0]?.[0].config,
    ).not.toHaveProperty('reachability')
  })
})

describe('generateAutoManifest — conda branch', () => {
  beforeEach(() => {
    vi.mocked(handleManifestConda).mockClear()
    vi.mocked(readOrDefaultSocketJson).mockReturnValue({} as SocketJson)
    process.exitCode = undefined
  })

  it('reads the detected environment.yaml rather than the .yml default', async () => {
    await generateAutoManifest({
      cwd: '/tmp/repo',
      detected: {
        ...baseDetected,
        conda: true,
        condaFile: 'environment.yaml',
        count: 1,
      },
      outputKind: 'text',
      verbose: false,
    })
    expect(handleManifestConda).toHaveBeenCalledWith(
      expect.objectContaining({ filename: 'environment.yaml' }),
    )
  })

  it('reads the detected environment.yml', async () => {
    await generateAutoManifest({
      cwd: '/tmp/repo',
      detected: {
        ...baseDetected,
        conda: true,
        condaFile: 'environment.yml',
        count: 1,
      },
      outputKind: 'text',
      verbose: false,
    })
    expect(handleManifestConda).toHaveBeenCalledWith(
      expect.objectContaining({ filename: 'environment.yml' }),
    )
  })

  it('lets a socket.json infile win over the detected file', async () => {
    vi.mocked(readOrDefaultSocketJson).mockReturnValue({
      defaults: { manifest: { conda: { infile: 'conda-env.yml' } } },
    } as SocketJson)
    await generateAutoManifest({
      cwd: '/tmp/repo',
      detected: {
        ...baseDetected,
        conda: true,
        condaFile: 'environment.yaml',
        count: 1,
      },
      outputKind: 'text',
      verbose: false,
    })
    expect(handleManifestConda).toHaveBeenCalledWith(
      expect.objectContaining({ filename: 'conda-env.yml' }),
    )
  })

  it('aborts when Conda fails even if the exit code is already set', async () => {
    process.exitCode = 1
    vi.mocked(handleManifestConda).mockResolvedValueOnce(false)
    await expect(
      generateAutoManifest({
        cwd: '/tmp/repo',
        detected: {
          ...baseDetected,
          conda: true,
          condaFile: 'environment.yaml',
          count: 1,
        },
        outputKind: 'text',
        verbose: false,
      }),
    ).rejects.toThrowError(
      expect.objectContaining({
        message: expect.stringContaining(
          'Auto-manifest generation failed for the conda project',
        ),
        name: 'Error',
      }),
    )
    process.exitCode = undefined
  })

  it('aborts on a failed facts generator even when the exit code was already set', async () => {
    process.exitCode = 1
    vi.mocked(runManifestFacts).mockResolvedValueOnce(null)
    await expect(
      generateAutoManifest({
        cwd: '/tmp/repo',
        detected: { ...baseDetected, gradle: true, count: 1 },
        outputKind: 'text',
        verbose: false,
      }),
    ).rejects.toThrow(/Auto-manifest generation failed for the gradle project/)
    process.exitCode = undefined
  })
})

function generateForDotnet() {
  return generateAutoManifest({
    cwd: '/tmp/repo',
    detected: { ...baseDetected, dotnet: true, count: 1 },
    outputKind: 'text',
    verbose: false,
  })
}

describe('generateAutoManifest — dotnet branch', () => {
  beforeEach(() => {
    vi.mocked(convertDotnetToFacts).mockClear()
    vi.mocked(readOrDefaultSocketJson).mockReturnValue({} as SocketJson)
  })

  it('generates facts with the socket.json dotnet defaults', async () => {
    vi.mocked(readOrDefaultSocketJson).mockReturnValue({
      defaults: {
        manifest: {
          dotnet: {
            bin: '/opt/dotnet/dotnet',
            dotnetOpts: '-p:Configuration=Release',
            includeConfigs: 'net8.0',
            ignoreUnresolved: true,
            skipTooling: true,
          },
        },
      },
    } as SocketJson)
    await generateForDotnet()
    expect(convertDotnetToFacts).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          bin: '/opt/dotnet/dotnet',
          buildOpts: ['-p:Configuration=Release'],
          ignoreUnresolved: true,
          includeConfigs: 'net8.0',
          skipTooling: true,
        }),
        cwd: '/tmp/repo',
      }),
    )
  })

  it('does not run when defaults.manifest.dotnet.disabled is true', async () => {
    vi.mocked(readOrDefaultSocketJson).mockReturnValue({
      defaults: { manifest: { dotnet: { disabled: true } } },
    } as SocketJson)
    await generateForDotnet()
    expect(convertDotnetToFacts).not.toHaveBeenCalled()
  })

  it('aborts the run when the facts generator fails', async () => {
    vi.mocked(convertDotnetToFacts).mockResolvedValueOnce(null)
    await expect(generateForDotnet()).rejects.toThrow(
      /Auto-manifest generation failed for the dotnet project/,
    )
  })
})
