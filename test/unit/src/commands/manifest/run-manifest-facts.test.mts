import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../../../src/utils/coana/release.mts', () => ({
  spawnCoana: vi.fn(),
}))

vi.mock('../../../../../src/commands/manifest/bazel/bin-detect.mts', () => ({
  resolveBazelBinary: vi.fn(),
}))
import { resolveBazelBinary } from '../../../../../src/commands/manifest/bazel/bin-detect.mts'
import {
  keepFacts,
  listBuildProjects,
  listDotnetSolutionMembers,
  runBazelFacts,
  runManifestFacts,
} from '../../../../../src/commands/manifest/run-manifest-facts.mts'
import { spawnCoana } from '../../../../../src/utils/coana/release.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import { mavenProject } from '../../../../socket-facts-projects.mts'

import type { SocketFactsWorkDir } from '../../../../../src/commands/manifest/run-manifest-facts.mts'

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

function coanaWritesResultFile(text: string | undefined, ok = true): void {
  vi.mocked(spawnCoana).mockImplementation(async args => {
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
    expect(await runBazelFacts({ root: cwd, targets })).toBeNull()
    expect(error).toHaveBeenCalledWith('Bazel unavailable')
    expect(spawnCoana).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(1)
  })
  it('reports an explicit failure when no project matches the selected targets', async () => {
    vi.mocked(resolveBazelBinary).mockResolvedValueOnce('bazel')
    coanaAnswers({ status: 'empty' })
    const error = vi.spyOn(logger, 'fail').mockReturnValue(logger)
    expect(await runBazelFacts({ root: cwd, targets })).toBeNull()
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
      await runBazelFacts({ root: cwd, targets, context: { workDir } }),
    ).toMatchObject({ targetPath })
    expect(calls[0]?.request).toMatchObject({
      tool: 'bazel',
      config: { reachability: { build: 'compile' } },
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
      root: { dir: cwd, entryFile: 'All.sln' },
      tool: 'dotnet',
    })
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

  it.for([true, false])(
    'lists and generates offline on Coana 15.15.8 only when its context disables downloads (%s)',
    async disableDependencyDownloads => {
      const context = { disableDependencyDownloads }
      const minimumVersion = disableDependencyDownloads ? '15.15.8' : '15.15.4'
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
          disableDependencyDownloads,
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

  it('lists nothing without running Coana when the bin cannot be resolved', async () => {
    process.env['SOCKET_CLI_MAVEN_PATH'] = path.join(cwd, 'missing-mvn')
    expect(await listBuildProjects({ ...listArgs, cwd })).toBeUndefined()
    expect(spawnCoana).not.toHaveBeenCalled()
  })

  it('lists nothing when the build cannot list its projects', async () => {
    coanaAnswers({ status: 'failed' }, false)
    expect(await listBuildProjects({ ...listArgs, cwd })).toBeUndefined()
  })

  it('lists nothing when Coana writes no result', async () => {
    coanaAnswers(undefined, false)
    expect(await listBuildProjects({ ...listArgs, cwd })).toBeUndefined()
  })

  it('lists nothing when Coana writes an unreadable result', async () => {
    coanaWritesResultFile('')
    expect(await listBuildProjects({ ...listArgs, cwd })).toBeUndefined()
  })
})
