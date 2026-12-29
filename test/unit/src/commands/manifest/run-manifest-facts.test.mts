import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import semver from 'semver'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../../../src/utils/coana/release.mts', () => ({
  spawnCoana: vi.fn(),
}))

vi.mock('../../../../../src/commands/manifest/bazel/bin-detect.mts', () => ({
  resolveBazelBinary: vi.fn(),
}))
import { resolveBazelBinary } from '../../../../../src/commands/manifest/bazel/bin-detect.mts'
import { cmdManifestGradle } from '../../../../../src/commands/manifest/cmd-manifest-gradle.mts'
import { cmdManifestKotlin } from '../../../../../src/commands/manifest/cmd-manifest-kotlin.mts'
import { cmdManifestMaven } from '../../../../../src/commands/manifest/cmd-manifest-maven.mts'
import {
  CONTINUE_ON_RESOLUTION_ERRORS_MIN_COANA_VERSION,
  generateManifestFacts,
  keepFacts,
  listBuildProjects,
  listDotnetSolutionMembers,
  rootBuildTime,
  runBazelFacts,
  runManifestFacts,
} from '../../../../../src/commands/manifest/run-manifest-facts.mts'
import { spawnCoana } from '../../../../../src/utils/coana/release.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import { mavenProject } from '../../../../socket-facts-projects.mts'

import type {
  BuildTimeout,
  ResolutionFailure,
  SocketFactsWorkDir,
} from '../../../../../src/commands/manifest/run-manifest-facts.mts'
import type { ResolvedCoana } from '../../../../../src/utils/coana/release.mts'

type Call = { args: string[]; request: any }

const baseArgs = {
  bin: 'mvn',
  buildOpts: ['-Pci'],
  ecosystem: 'maven' as const,
  excludeConfigs: '',
  ignoreUnresolved: false,
  includeConfigs: '',
  verbose: false,
}

let cwd = ''
let calls: Call[] = []
// The Coana spawnCoana resolves; local, as new as any, unless a test says.
let coana: ResolvedCoana = { atLeast: () => true }

function coanaRelease(version: string): ResolvedCoana {
  return { atLeast: minimum => semver.gte(version, minimum) }
}

function coanaWritesResultFile(text: string | undefined, ok = true): void {
  vi.mocked(spawnCoana).mockImplementation(async (args, _org, options) => {
    await options?.beforeSpawn?.(coana)
    const list = [...args]
    const request = JSON.parse(
      await fs.readFile(list[list.indexOf('--request') + 1]!, 'utf8'),
    )
    calls.push({ args: list, request })
    if (text !== undefined) {
      await fs.writeFile(list[list.indexOf('--output-file') + 1]!, text)
    }
    return ok
      ? { ok: true, data: '' }
      : { ok: false, message: 'Coana command failed', cause: 'exit code 3' }
  })
}

function coanaAnswers(result: unknown, ok = true): void {
  coanaWritesResultFile(
    result === undefined ? undefined : JSON.stringify(result),
    ok,
  )
}

beforeEach(async () => {
  cwd = await fs.realpath(
    await fs.mkdtemp(path.join(tmpdir(), 'run-manifest-facts-')),
  )
  calls = []
  coana = { atLeast: () => true }
  vi.mocked(spawnCoana).mockReset()
  process.exitCode = undefined
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(cwd, { recursive: true, force: true })
  delete process.env['SOCKET_CLI_MAVEN_PATH']
  process.exitCode = undefined
})

describe('Bazel facts generation', () => {
  const targets = ['//lib:all']
  it('fails before invoking Coana when the launcher is unavailable', async () => {
    vi.mocked(resolveBazelBinary).mockRejectedValueOnce(
      new Error('Bazel unavailable'),
    )
    const error = vi.spyOn(logger, 'fail').mockReturnValue(logger)
    expect(await runBazelFacts({ flags: [], root: cwd, targets })).toBeNull()
    expect(error).toHaveBeenCalledWith('Bazel unavailable')
    expect(spawnCoana).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(1)
  })
  it('reports an explicit failure when no project matches the selected targets', async () => {
    vi.mocked(resolveBazelBinary).mockResolvedValueOnce('bazel')
    coanaAnswers({ status: 'empty' })
    const error = vi.spyOn(logger, 'fail').mockReturnValue(logger)
    expect(await runBazelFacts({ flags: [], root: cwd, targets })).toBeNull()
    expect(error).toHaveBeenCalledWith(expect.stringContaining('//lib:all'))
    expect(process.exitCode).toBe(1)
  })
  it('requests compiled targets when generating facts for reachability', async () => {
    vi.mocked(resolveBazelBinary).mockResolvedValueOnce('bazel')
    const targetPath = path.join(cwd, 'bazel.socket.facts.json')
    coanaAnswers({
      status: 'generated',
      factsPath: targetPath,
      targetPath,
      projects: [],
      sidecarEntry: { factsFile: targetPath, stateDir: cwd },
    })
    const workDir: SocketFactsWorkDir = {
      dir: cwd,
      entries: new Map(),
      purpose: 'reachability',
    }
    expect(
      await runBazelFacts({
        context: { workDir },
        flags: ['--config=release'],
        root: cwd,
        targets,
      }),
    ).toMatchObject({ targetPath })
    expect(calls[0]?.request).toMatchObject({
      tool: 'bazel',
      config: {
        buildOpts: ['--config=release'],
        reachability: { build: 'compile' },
      },
    })
  })
})

describe('runManifestFacts', () => {
  it('asks Coana for one build root with its options as written', async () => {
    const projects = [mavenProject(cwd, '.')]
    coanaAnswers({
      factsPath: path.join(cwd, 'pom.xml.socket.facts.json'),
      projects,
      status: 'generated',
      targetPath: path.join(cwd, 'pom.xml.socket.facts.json'),
    })
    const result = await runManifestFacts({
      ...baseArgs,
      context: { coanaVersion: '1.2.3', orgSlug: 'acme' },
      cwd,
      entryFile: 'pom.xml',
      excludeConfigs: 'test*',
      excludePaths: ['docs/**'],
      javaHome: '$JAVA11_HOME',
    })
    expect(result).toEqual({
      factsPath: path.join(cwd, 'pom.xml.socket.facts.json'),
      projects,
      sidecarEntry: undefined,
      targetPath: path.join(cwd, 'pom.xml.socket.facts.json'),
    })
    expect(calls[0]!.args.slice(0, 1)).toEqual(['generate-socket-facts'])
    expect(calls[0]!.args).not.toContain('--work-dir')
    expect(calls[0]!.request).toEqual({
      contract: 1,
      config: {
        bin: 'mvn',
        buildOpts: ['-Pci'],
        excludeConfigs: 'test*',
        ignoreUnresolved: false,
        javaHome: '$JAVA11_HOME',
        verbose: false,
      },
      excludeBase: cwd,
      excludePaths: ['docs/**'],
      hints: {
        excludePathsFlag: '--exclude-paths',
        flags: ['excludeConfigs', 'ignoreUnresolved', 'verbose'],
        setupCommand: 'socket manifest setup',
        socketJson: 'socket.json',
      },
      includeTooling: true,
      root: { dir: cwd, entryFile: 'pom.xml' },
      tool: 'maven',
    })
    expect(vi.mocked(spawnCoana).mock.calls[0]![1]).toBe('acme')
    expect(vi.mocked(spawnCoana).mock.calls[0]![2]).toMatchObject({
      coanaVersion: '1.2.3',
      minimumVersion: '15.15.4',
    })
  })

  it.for([
    { build: 'compile', javaHome: '${JAVA17_HOME}' },
    { build: 'none', runtimeVersion: '8.0.11' },
  ] as const)(
    'sends the reachability settings %j as given',
    async reachability => {
      coanaAnswers({ status: 'empty' })
      await runManifestFacts({ ...baseArgs, cwd, reachability })
      expect(calls[0]!.request.config.reachability).toEqual(reachability)
    },
  )

  it('sends no reachability settings when none are set', async () => {
    coanaAnswers({ status: 'empty' })
    await runManifestFacts({ ...baseArgs, cwd })
    expect(calls[0]!.request.config).not.toHaveProperty('reachability')
  })

  it.for([
    { runs: '15.15.11', sent: true, skipTooling: undefined },
    { runs: '15.15.11', sent: true, skipTooling: false },
    { runs: '15.15.11', sent: undefined, skipTooling: true },
    { runs: '15.15.10', sent: undefined, skipTooling: undefined },
  ])(
    'sends includeTooling $sent for skipTooling $skipTooling to Coana $runs',
    async ({ runs, sent, skipTooling }) => {
      coana = coanaRelease(runs)
      coanaAnswers({ status: 'empty' })
      await runManifestFacts({ ...baseArgs, cwd, skipTooling })
      expect(calls[0]!.request.includeTooling).toBe(sent)
      expect(vi.mocked(spawnCoana).mock.calls[0]![2]?.minimumVersion).toBe(
        '15.15.4',
      )
    },
  )

  it("runs Coana in socket-cli's own cwd, so its logs show paths from there", async () => {
    coanaAnswers({ status: 'empty' })
    await runManifestFacts({ ...baseArgs, cwd })
    expect(vi.mocked(spawnCoana).mock.calls[0]![2]?.cwd).toBeUndefined()
  })

  it('sends the SOCKET_CLI_*_PATH override as the bin', async () => {
    const mvn = path.join(cwd, 'mvn')
    await fs.writeFile(mvn, '', { mode: 0o755 })
    process.env['SOCKET_CLI_MAVEN_PATH'] = mvn
    coanaAnswers({ status: 'empty' })
    await runManifestFacts({ ...baseArgs, cwd })
    expect(calls[0]!.request.config.bin).toBe(mvn)
  })

  it('fails the root without running Coana when the bin cannot be resolved', async () => {
    const fail = vi.spyOn(logger, 'fail')
    process.env['SOCKET_CLI_MAVEN_PATH'] = path.join(cwd, 'missing-mvn')
    expect(await runManifestFacts({ ...baseArgs, cwd })).toBeNull()
    expect(process.exitCode).toBe(1)
    expect(spawnCoana).not.toHaveBeenCalled()
    expect(fail).toHaveBeenCalledWith(
      expect.stringContaining('Could not run the maven build tool: '),
    )
  })

  it('stages into the work dir for reachability, leaving the facts there', async () => {
    const stateDir = path.join(cwd, 'state')
    const entry = {
      factsFile: path.join(cwd, 'pom.xml.socket.facts.json'),
      stateDir,
    }
    coanaAnswers({
      factsPath: path.join(stateDir, 'pom.xml.socket.facts.json'),
      projects: [],
      sidecarEntry: entry,
      status: 'generated',
      targetPath: entry.factsFile,
    })
    const workDir: SocketFactsWorkDir = {
      dir: '/w',
      entries: new Map(),
      purpose: 'reachability',
    }
    const result = await runManifestFacts({
      ...baseArgs,
      context: { workDir },
      cwd,
      staged: true,
    })
    expect(calls[0]!.args.slice(-4)).toEqual([
      '--purpose',
      'reachability',
      '--work-dir',
      '/w',
    ])
    expect(calls[0]!.request.hints.continueOnInstallErrorsFlag).toBe(
      '--reach-continue-on-install-errors',
    )
    expect(result).toMatchObject({ sidecarEntry: entry })
    expect(workDir.entries.size).toBe(0)
  })

  it('keeps state for socket fix', async () => {
    coanaAnswers({
      factsPath: '/w/y/f',
      projects: [],
      sidecarEntry: { factsFile: '/r/f', stateDir: '/w/y' },
      status: 'generated',
      targetPath: '/r/f',
    })
    const workDir: SocketFactsWorkDir = {
      dir: '/w',
      entries: new Map(),
      purpose: 'fix',
    }
    await runManifestFacts({
      ...baseArgs,
      context: { workDir },
      cwd,
      staged: true,
    })
    expect(calls[0]!.args.slice(-4)).toEqual([
      '--purpose',
      'fix',
      '--work-dir',
      '/w',
    ])
  })

  it('generates facts for upload without a work dir, or staged in one without its state', async () => {
    coanaAnswers({
      factsPath: '/w/y/f',
      projects: [],
      status: 'generated',
      targetPath: '/r/f',
    })
    const workDir: SocketFactsWorkDir = {
      dir: '/w',
      entries: new Map(),
      purpose: 'upload',
    }
    expect(
      await runManifestFacts({
        ...baseArgs,
        context: { workDir },
        cwd,
        staged: true,
      }),
    ).toMatchObject({ factsPath: '/w/y/f', targetPath: '/r/f' })
    expect(calls[0]!.args.slice(-4)).toEqual([
      '--purpose',
      'upload',
      '--work-dir',
      '/w',
    ])
    await runManifestFacts({ ...baseArgs, cwd, staged: true })
    expect(calls[1]!.args.slice(-2)).toEqual(['--purpose', 'upload'])
  })

  it('places the facts at their target with their sidecar entry unless staged', async () => {
    const stateDir = path.join(cwd, 'work', 'state')
    const factsPath = path.join(stateDir, 'pom.xml.socket.facts.json')
    const targetPath = path.join(cwd, 'pom.xml.socket.facts.json')
    await fs.mkdir(stateDir, { recursive: true })
    await fs.writeFile(factsPath, 'generated')
    const sidecarEntry = { factsFile: targetPath, stateDir }
    coanaAnswers({
      factsPath,
      projects: [],
      sidecarEntry,
      status: 'generated',
      targetPath,
    })
    const workDir: SocketFactsWorkDir = {
      dir: path.join(cwd, 'work'),
      entries: new Map(),
      purpose: 'reachability',
    }
    await runManifestFacts({ ...baseArgs, context: { workDir }, cwd })
    expect(await fs.readFile(targetPath, 'utf8')).toBe('generated')
    expect([...workDir.entries]).toEqual([[targetPath, sidecarEntry]])
  })

  it('fails when Coana keeps no sidecar entry in the work dir', async () => {
    coanaAnswers({
      factsPath: '/w/y/f',
      projects: [],
      status: 'generated',
      targetPath: '/r/f',
    })
    const workDir: SocketFactsWorkDir = {
      dir: '/w',
      entries: new Map(),
      purpose: 'reachability',
    }
    expect(
      await runManifestFacts({ ...baseArgs, context: { workDir }, cwd }),
    ).toBeNull()
    expect(process.exitCode).toBe(1)
  })

  it('is nothing to upload when the build resolves nothing', async () => {
    coanaAnswers({ status: 'empty' })
    expect(await runManifestFacts({ ...baseArgs, cwd })).toBeUndefined()
    expect(process.exitCode).toBeUndefined()
  })

  it.for([
    {
      name: 'reports a failed build, which Coana reports itself',
      answer: () => coanaAnswers({ status: 'failed' }, false),
      reported: undefined,
    },
    {
      name: 'writes no result, naming the build and the cause',
      answer: () => coanaAnswers(undefined, false),
      reported: (dir: string) =>
        `Could not generate Socket facts for the maven project at \`${path.join(dir, 'alt.pom.xml')}\`: Coana command failed`,
    },
    {
      name: 'writes an unreadable result',
      answer: () => coanaWritesResultFile('{"status":"gener'),
      reported: () => "Coana's result is unreadable",
    },
  ])('fails the root when Coana $name', async ({ answer, reported }) => {
    const fail = vi.spyOn(logger, 'fail')
    answer()

    expect(
      await runManifestFacts({ ...baseArgs, cwd, entryFile: 'alt.pom.xml' }),
    ).toBeNull()
    expect(process.exitCode).toBe(1)
    if (reported) {
      expect(fail).toHaveBeenCalledWith(expect.stringContaining(reported(cwd)))
    } else {
      expect(fail).not.toHaveBeenCalled()
    }
  })

  it('does not run Coana outside an sbt build', async () => {
    coanaAnswers({ status: 'empty' })
    expect(
      await runManifestFacts({
        ...baseArgs,
        bin: 'sbt',
        cwd,
        ecosystem: 'sbt',
      }),
    ).toBeNull()
    expect(spawnCoana).not.toHaveBeenCalled()
  })

  it.for([
    {
      name: 'the build, with the projects its tool read',
      result: {
        blame: 'customer',
        projects: [{ ...mavenProject(cwd, '.'), modules: 'unknown' }],
        reason: 'Non-resolvable import POM',
      },
      failure: {
        blame: 'project',
        projects: [{ ...mavenProject(cwd, '.'), modules: 'unknown' }],
        reason: 'Non-resolvable import POM',
      },
    },
    {
      name: 'the build, on a Coana that reports none of it',
      result: { blame: 'customer', reason: 'Non-resolvable import POM' },
      failure: {
        blame: 'project',
        projects: 'unreported',
        reason: 'Non-resolvable import POM',
      },
    },
    {
      name: 'the build, listing no project of it',
      result: {
        blame: 'customer',
        projects: [],
        reason: 'Non-resolvable import POM',
      },
      failure: {
        blame: 'project',
        projects: 'unreported',
        reason: 'Non-resolvable import POM',
      },
    },
    {
      name: 'Coana',
      result: { blame: 'coana', reason: 'crashed' },
      failure: { blame: 'other', reason: 'crashed' },
    },
    ...[
      {
        name: 'without what its tool read',
        projects: [mavenProject(cwd, '.')],
      },
      {
        name: 'with an unknown modules value',
        projects: [{ ...mavenProject(cwd, '.'), modules: 'partial' }],
      },
      { name: 'not as a list', projects: { dir: cwd } },
    ].map(({ name, projects }) => ({
      name: `Coana, when it reports the build's projects ${name}`,
      result: {
        blame: 'customer',
        projects,
        reason: 'Non-resolvable import POM',
      },
      failure: { blame: 'other', reason: 'Non-resolvable import POM' },
      logged:
        'Coana reported the projects of a failed build in a form the CLI cannot read. This is a Coana bug; please report it to Socket.',
    })),
  ] as Array<{
    failure: unknown
    logged?: string | undefined
    name: string
    result: Record<string, unknown>
  }>)(
    'blames a failure Coana blames on $name',
    async ({ failure, logged, result }) => {
      coanaAnswers({ ...result, status: 'failed' }, false)
      const failSpy = vi.spyOn(logger, 'fail').mockImplementation(() => logger)
      try {
        expect(await generateManifestFacts({ ...baseArgs, cwd })).toEqual({
          failure,
          status: 'failed',
        })
        expect(failSpy.mock.calls.map(c => c[0])).toEqual(
          logged ? [logged] : [],
        )
      } finally {
        failSpy.mockRestore()
      }
      expect(process.exitCode).toBe(1)
    },
  )

  it('blames the CLI, not the build, when Coana is too old to go on past failures', async () => {
    vi.mocked(spawnCoana).mockResolvedValue({
      ok: false,
      message: 'Coana 15.15.9 is too old for this command',
      cause: `It needs Coana ${CONTINUE_ON_RESOLUTION_ERRORS_MIN_COANA_VERSION} or newer.`,
    })
    expect(
      await generateManifestFacts({
        ...baseArgs,
        context: { continueOnResolutionErrors: true },
        cwd,
      }),
    ).toEqual({
      failure: {
        blame: 'other',
        reason: expect.stringContaining('is too old for this command'),
      },
      status: 'failed',
    })
    expect(vi.mocked(spawnCoana).mock.calls[0]?.[2]?.minimumVersion).toBe(
      CONTINUE_ON_RESOLUTION_ERRORS_MIN_COANA_VERSION,
    )
  })
})

describe('keepFacts', () => {
  it('copies the facts to their target and keeps the sidecar entry', async () => {
    const factsPath = path.join(cwd, 'state', 'pom.xml.socket.facts.json')
    const targetPath = path.join(cwd, 'pom.xml.socket.facts.json')
    await fs.mkdir(path.dirname(factsPath))
    await fs.writeFile(factsPath, 'generated')
    await fs.writeFile(targetPath, 'committed')
    const sidecarEntry = { factsFile: targetPath, stateDir: '/w/x' }
    const workDir: SocketFactsWorkDir = {
      dir: '/w',
      entries: new Map(),
      purpose: 'reachability',
    }

    await keepFacts(workDir, {
      factsPath,
      projects: [],
      sidecarEntry,
      targetPath,
    })

    expect(await fs.readFile(targetPath, 'utf8')).toBe('generated')
    expect([...workDir.entries]).toEqual([[targetPath, sidecarEntry]])
  })

  it('leaves facts Coana wrote in place where they are', async () => {
    const targetPath = path.join(cwd, 'pom.xml.socket.facts.json')
    await fs.writeFile(targetPath, 'generated')

    await keepFacts(undefined, {
      factsPath: targetPath,
      projects: [],
      targetPath,
    })

    expect(await fs.readFile(targetPath, 'utf8')).toBe('generated')
  })
})

describe('listDotnetSolutionMembers', () => {
  it('lists the members once for the same request, which takes no Java', async () => {
    coanaAnswers({ members: ['/r/A/A.csproj'], status: 'members' })
    const request = {
      buildOpts: [],
      cwd,
      entryFile: 'All.sln',
      javaHome: '$JAVA11_HOME',
    }
    expect(await listDotnetSolutionMembers(request)).toEqual(['/r/A/A.csproj'])
    expect(await listDotnetSolutionMembers(request)).toEqual(['/r/A/A.csproj'])
    expect(spawnCoana).toHaveBeenCalledOnce()
    expect(calls[0]!.args).toContain('--list-members')
    expect(calls[0]!.request).toEqual({
      contract: 1,
      config: {
        bin: 'dotnet',
        buildOpts: [],
        ignoreUnresolved: false,
        verbose: false,
      },
      excludeBase: cwd,
      hints: {
        excludePathsFlag: '--exclude-paths',
        flags: ['excludeConfigs', 'ignoreUnresolved', 'verbose'],
        setupCommand: 'socket manifest setup',
        socketJson: 'socket.json',
      },
      includeTooling: true,
      root: { dir: cwd, entryFile: 'All.sln' },
      tool: 'dotnet',
    })
  })

  it('uses the requested .NET executable when listing solution members', async () => {
    coanaAnswers({ members: [], status: 'members' })
    await expect(
      listDotnetSolutionMembers({
        bin: 'custom-dotnet',
        buildOpts: [],
        cwd,
        entryFile: 'App.sln',
      }),
    ).resolves.toEqual([])
    expect(calls).toHaveLength(1)
    expect(calls[0]?.request.config.bin).toBe('custom-dotnet')
  })

  it('cannot tell when the SDK cannot read the solution', async () => {
    coanaAnswers({ members: null, status: 'members' })
    expect(
      await listDotnetSolutionMembers({
        buildOpts: [],
        cwd,
        entryFile: 'All.slnx',
      }),
    ).toBeUndefined()
  })

  it('lists nothing when Coana reports a failed listing', async () => {
    coanaAnswers({ blame: 'coana', reason: 'crashed', status: 'failed' }, false)
    expect(
      await listDotnetSolutionMembers({
        buildOpts: [],
        cwd,
        entryFile: 'Crashed.sln',
      }),
    ).toEqual([])
  })

  it('lists nothing when Coana fails', async () => {
    coanaAnswers(undefined, false)
    expect(
      await listDotnetSolutionMembers({
        buildOpts: [],
        cwd,
        entryFile: 'Broken.sln',
      }),
    ).toEqual([])
  })
})

describe('listBuildProjects', () => {
  const listArgs = {
    bin: 'mvn',
    buildOpts: ['-Pci'],
    ecosystem: 'maven' as const,
    verbose: false,
  }

  it('asks Coana to list the build root, unresolved, with its options as written', async () => {
    const projects = [mavenProject(cwd, '.')]
    coanaAnswers({ buildRoot: cwd, projects, status: 'listed' })
    expect(
      await listBuildProjects({
        ...listArgs,
        cwd: path.join(cwd, 'reactor'),
        entryFile: 'pom.xml',
        excludeBase: cwd,
        excludePaths: ['reactor/moduleB'],
        javaHome: '$JAVA11_HOME',
      }),
    ).toEqual(projects)
    expect(calls[0]!.args).toContain('--list-projects')
    expect(calls[0]!.args).not.toContain('--work-dir')
    expect(calls[0]!.request).toMatchObject({
      contract: 1,
      config: {
        bin: 'mvn',
        buildOpts: ['-Pci'],
        ignoreUnresolved: false,
        javaHome: '$JAVA11_HOME',
        verbose: false,
      },
      excludeBase: cwd,
      excludePaths: ['reactor/moduleB'],
      root: { dir: path.join(cwd, 'reactor'), entryFile: 'pom.xml' },
      tool: 'maven',
    })
  })

  it.for([
    { name: 'online', context: {}, minimumVersion: '15.15.4' },
    {
      name: 'offline',
      context: { disableDependencyDownloads: true },
      minimumVersion: '15.15.8',
    },
    {
      name: 'continuing on resolution errors',
      context: { continueOnResolutionErrors: true },
      minimumVersion: CONTINUE_ON_RESOLUTION_ERRORS_MIN_COANA_VERSION,
    },
    {
      name: 'offline and continuing on resolution errors',
      context: {
        continueOnResolutionErrors: true,
        disableDependencyDownloads: true,
      },
      minimumVersion: CONTINUE_ON_RESOLUTION_ERRORS_MIN_COANA_VERSION,
    },
  ])(
    'lists and generates $name on the Coana that supports it',
    async ({ context, minimumVersion }) => {
      coanaAnswers({ projects: [], status: 'listed' })
      await listBuildProjects({ ...listArgs, context, cwd })
      coanaAnswers({
        factsPath: '/r/f',
        projects: [],
        status: 'generated',
        targetPath: '/r/f',
      })
      await runManifestFacts({ ...baseArgs, context, cwd, staged: true })
      for (const { args } of calls) {
        expect(args.includes('--disable-dependency-downloads')).toBe(
          !!context.disableDependencyDownloads,
        )
      }
      for (const { 2: options } of vi.mocked(spawnCoana).mock.calls) {
        expect(options?.minimumVersion).toBe(minimumVersion)
      }
      expect(calls).toHaveLength(2)
    },
  )

  it('lists with the Coana version and org of its context', async () => {
    coanaAnswers({ projects: [], status: 'listed' })
    await listBuildProjects({
      ...listArgs,
      context: { coanaVersion: '1.2.3', orgSlug: 'acme' },
      cwd,
    })
    expect(spawnCoana).toHaveBeenCalledWith(
      expect.arrayContaining(['--list-projects']),
      'acme',
      expect.objectContaining({ coanaVersion: '1.2.3' }),
    )
  })

  it('fails without running Coana when the bin cannot be resolved', async () => {
    process.env['SOCKET_CLI_MAVEN_PATH'] = path.join(cwd, 'missing-mvn')
    expect(await listBuildProjects({ ...listArgs, cwd })).toEqual({
      failure: { blame: 'other', reason: expect.any(String) },
    })
    expect(spawnCoana).not.toHaveBeenCalled()
  })

  it.for<{ arrange: () => void; failure: ResolutionFailure; name: string }>([
    {
      name: "the project's own build cannot list its projects",
      arrange: () =>
        coanaAnswers(
          {
            blame: 'customer',
            projects: [{ ...mavenProject('/repo', '.'), modules: 'unknown' }],
            reason: 'Non-parseable POM',
            status: 'failed',
          },
          false,
        ),
      failure: {
        blame: 'project',
        projects: [{ ...mavenProject('/repo', '.'), modules: 'unknown' }],
        reason: 'Non-parseable POM',
      },
    },
    {
      name: 'Coana returns a failed project as a string',
      arrange: () =>
        coanaAnswers(
          {
            blame: 'customer',
            projects: ['pom.xml'],
            reason: 'Invalid build output',
            status: 'failed',
          },
          false,
        ),
      failure: { blame: 'other', reason: 'Invalid build output' },
    },
    {
      name: 'Coana fails to list them',
      arrange: () =>
        coanaAnswers(
          { blame: 'coana', reason: 'crashed', status: 'failed' },
          false,
        ),
      failure: { blame: 'other', reason: 'crashed' },
    },
    {
      name: 'Coana writes no result',
      arrange: () => coanaAnswers(undefined, false),
      failure: { blame: 'other', reason: expect.any(String) },
    },
    {
      name: 'Coana writes an unreadable result',
      arrange: () => coanaWritesResultFile(''),
      failure: { blame: 'other', reason: expect.any(String) },
    },
  ])('fails when $name', async ({ arrange, failure }) => {
    arrange()
    expect(await listBuildProjects({ ...listArgs, cwd })).toEqual({ failure })
  })
})

function timeout(source: BuildTimeout['source'], seconds = 600): BuildTimeout {
  const flag = '--build-timeout'
  return source === 'flag' ? { flag, seconds, source } : { flag, source }
}

function listSharedMembers(cwd: string, seconds: number) {
  return listDotnetSolutionMembers({
    buildOpts: [],
    buildTime: rootBuildTime(timeout('flag', seconds), false),
    cwd,
    entryFile: 'Shared.sln',
  })
}

describe('build timeout', () => {
  it.for([
    { compiles: false, expected: 600, name: 'the default', source: 'default' },
    {
      compiles: true,
      expected: 1200,
      name: 'the default for a root that compiles',
      source: 'default',
    },
    {
      compiles: true,
      expected: 300,
      name: 'a timeout the user set, even for a root that compiles',
      source: 'flag',
    },
  ] as const)('gives a root $name', ({ compiles, expected, source }) => {
    expect(rootBuildTime(timeout(source, 300), compiles)?.timeout.seconds).toBe(
      expected,
    )
  })

  const SENT = {
    buildTimeout: { seconds: 600, spentMs: 0 },
    buildTimeoutFlag: '--build-timeout',
  }

  it.for([
    {
      name: 'the default to a Coana that applies it',
      buildTimeout: timeout('default'),
      offline: false,
      runs: '15.15.11',
      minimumVersion: '15.15.4',
      sent: SENT,
    },
    {
      name: 'no default to an older Coana',
      buildTimeout: timeout('default'),
      offline: false,
      runs: '15.15.10',
      minimumVersion: '15.15.4',
      sent: undefined,
    },
    {
      name: 'a timeout the user set, which needs a Coana that applies it',
      buildTimeout: timeout('flag'),
      offline: false,
      runs: '15.15.11',
      minimumVersion: '15.15.11',
      sent: SENT,
    },
    {
      name: 'a timeout the user set, offline too',
      buildTimeout: timeout('flag'),
      offline: true,
      runs: '15.15.11',
      minimumVersion: '15.15.11',
      sent: SENT,
    },
    {
      name: 'the default, offline',
      buildTimeout: timeout('default'),
      offline: true,
      runs: '15.15.10',
      minimumVersion: '15.15.8',
      sent: undefined,
    },
    {
      name: 'nothing without a timeout',
      buildTimeout: undefined,
      offline: false,
      runs: '15.15.11',
      minimumVersion: '15.15.4',
      sent: undefined,
    },
  ])(
    'sends $name',
    async ({ buildTimeout, minimumVersion, offline, runs, sent }) => {
      coana = coanaRelease(runs)
      coanaAnswers({ status: 'empty' })
      await runManifestFacts({
        ...baseArgs,
        buildTime: rootBuildTime(buildTimeout, false),
        context: { disableDependencyDownloads: offline },
        cwd,
      })
      const { request } = calls[0]!
      expect(request.buildTimeout).toEqual(sent?.buildTimeout)
      expect(request.hints.buildTimeoutFlag).toEqual(sent?.buildTimeoutFlag)
      expect(vi.mocked(spawnCoana).mock.calls[0]![2]?.minimumVersion).toBe(
        minimumVersion,
      )
    },
  )

  it("charges every Coana run for a root to the root's one timeout", async () => {
    const buildTime = rootBuildTime(timeout('default'), false)
    const members = { buildOpts: [], buildTime, cwd, entryFile: 'App.sln' }
    // Two Coana runs take 50.6 ms and 48.4 ms, with a gap between them.
    vi.spyOn(performance, 'now')
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(50.6)
      .mockReturnValueOnce(80)
      .mockReturnValueOnce(128.4)
    coanaAnswers({ members: ['/r/A/A.csproj'], status: 'members' })
    await listDotnetSolutionMembers(members)
    coanaAnswers({ status: 'empty' })
    await runManifestFacts({ ...members, buildTime, ecosystem: 'dotnet' })
    const { 0: listing, 1: generation } = calls.map(
      c => c.request.buildTimeout.spentMs,
    )
    expect(listing).toBe(0)
    expect(generation).toBe(51)
    expect(buildTime!.spentMs).toBe(99)
  })

  it("lists a solution's members once, whichever root's timeout the listing ran in", async () => {
    coanaAnswers({ members: ['/r/A/A.csproj'], status: 'members' })
    expect(await listSharedMembers(cwd, 600)).toEqual(['/r/A/A.csproj'])
    expect(await listSharedMembers(cwd, 300)).toEqual(['/r/A/A.csproj'])
    expect(spawnCoana).toHaveBeenCalledOnce()
  })

  it.for([
    { listings: 1, name: 'shares a failed listing', spent: false },
    {
      listings: 2,
      name: "lists a solution again in another root's timeout after it ran out of one",
      spent: true,
    },
  ])('$name', async ({ listings, spent }) => {
    const twin = (buildTime: ReturnType<typeof rootBuildTime>) =>
      listDotnetSolutionMembers({
        buildOpts: [],
        buildTime,
        cwd,
        entryFile: 'App.slnx',
      })
    const failedIn = rootBuildTime(timeout('default'), false)!
    if (spent) {
      failedIn.spentMs = 600_000
    }
    coanaAnswers({ blame: 'customer', reason: 'failed', status: 'failed' })
    expect(await twin(failedIn)).toEqual([])
    expect(await twin(failedIn)).toEqual([])
    expect(spawnCoana).toHaveBeenCalledOnce()

    coanaAnswers({ members: ['/r/A/A.csproj'], status: 'members' })
    expect(await twin(rootBuildTime(timeout('default'), false))).toEqual(
      spent ? ['/r/A/A.csproj'] : [],
    )
    expect(spawnCoana).toHaveBeenCalledTimes(listings)
  })
})

it.each([
  ['maven', cmdManifestMaven, 'compile,runtime'],
  ['gradle', cmdManifestGradle, '*CompileClasspath'],
  ['kotlin', cmdManifestKotlin, '*CompileClasspath'],
] as const)(
  'reads configured %s dependency scopes and honors an explicit flag',
  async (language, command, scopes) => {
    await fs.writeFile(
      path.join(cwd, 'socket.json'),
      JSON.stringify({
        defaults: {
          manifest: {
            [language === 'maven' ? 'maven' : 'gradle']: {
              includeConfigs: scopes,
            },
          },
        },
      }),
    )
    const info = vi.spyOn(logger, 'info').mockReturnValue(logger)
    const context = { parentName: 'socket manifest' }

    await command.run([cwd, '--dry-run'], import.meta, context)
    expect(info).toHaveBeenCalledWith(
      'Using default --include-configs from socket.json:',
      scopes,
    )

    info.mockClear()
    await command.run(
      [cwd, '--dry-run', '--include-configs=custom'],
      import.meta,
      context,
    )
    expect(info).not.toHaveBeenCalledWith(
      'Using default --include-configs from socket.json:',
      scopes,
    )
    expect(spawnCoana).not.toHaveBeenCalled()
  },
)
