import { existsSync, promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../../../src/utils/socket-json.mts', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../../src/utils/socket-json.mts')
  >()),
  readOrDefaultSocketJson: vi.fn(() => ({})),
  // Default: no nested socket.json anywhere in the fixture tree.
  readSocketJsonChain: vi.fn(() => []),
}))
vi.mock(
  '../../../../../src/commands/manifest/run-manifest-facts.mts',
  async importOriginal => ({
    ...(await importOriginal<
      typeof import('../../../../../src/commands/manifest/run-manifest-facts.mts')
    >()),
    generateManifestFacts: vi.fn(),
    listBuildProjects: vi.fn(),
    listDotnetSolutionMembers: vi.fn(async () => undefined),
    runManifestFacts: vi.fn(),
  }),
)

import {
  buildUncoveredRoot,
  generateRecursiveManifests,
  resolveEcosystemConfig,
} from '../../../../../src/commands/manifest/generate-recursive-manifests.mts'
import {
  EXCLUDE_PATHS_HINTS,
  generateManifestFacts,
  listBuildProjects,
  listDotnetSolutionMembers,
  runManifestFacts,
} from '../../../../../src/commands/manifest/run-manifest-facts.mts'
import { buildRootPath } from '../../../../../src/commands/manifest/scripts/build-tool.mts'
import { withoutDiscardedFacts } from '../../../../../src/commands/scan/run-dynamic-sbom-inference.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import {
  readOrDefaultSocketJson,
  readSocketJsonChain,
} from '../../../../../src/utils/socket-json.mts'
import {
  mavenProject,
  socketFactsProject,
  unlistable,
} from '../../../../socket-facts-projects.mts'
import { testPath } from '../../../../utils.mts'

import type {
  ManifestFactsRun,
  ResolutionFailure,
  SocketFactsProject,
  SocketFactsWorkDir,
} from '../../../../../src/commands/manifest/run-manifest-facts.mts'
import type { SocketJson } from '../../../../../src/utils/socket-json.mts'

function relativePosixPath(from: string, to: string): string {
  return (path.relative(from, to) || '.').replaceAll('\\', '/')
}

function messageText(value: unknown): string {
  return String(value).replaceAll('\\', '/')
}

// `targetPath` is `factsPath` unless the run wrote into a work dir.
type TestFacts = {
  factsPath: string
  projects: SocketFactsProject[]
  sidecarEntry?: { factsFile: string; stateDir: string } | undefined
  targetPath?: string | undefined
}

// Answers like Coana given a work dir: the facts go into a state dir of the
// run's own, keyed by its build root as Coana's are.
async function writeIntoWorkDir(
  workDir: SocketFactsWorkDir,
  cwd: string,
  targetPath: string,
  content: string,
): Promise<Pick<TestFacts, 'factsPath' | 'sidecarEntry' | 'targetPath'>> {
  const stateDir = path.join(workDir.dir, Buffer.from(cwd).toString('hex'))
  const factsPath = path.join(stateDir, path.basename(targetPath))
  await fs.mkdir(stateDir, { recursive: true })
  await fs.writeFile(factsPath, content)
  return {
    factsPath,
    sidecarEntry: { factsFile: targetPath, stateDir },
    targetPath,
  }
}

function newWorkDir(parent = '/'): SocketFactsWorkDir {
  return {
    dir: path.join(parent, 'work'),
    entries: new Map(),
    purpose: 'reachability',
  }
}

// A run's facts, `undefined` for nothing to resolve, `null` for a failure
// Coana is blamed for, or `{ failure }` for any other failure.
function mockFacts(
  impl: (
    options: Parameters<typeof generateManifestFacts>[0],
  ) => Promise<TestFacts | { failure: ResolutionFailure } | null | undefined>,
): void {
  vi.mocked(generateManifestFacts).mockImplementation(
    async (options): Promise<ManifestFactsRun> => {
      const facts = await impl(options)
      if (facts === undefined) {
        return { status: 'empty' }
      }
      if (facts === null) {
        return {
          failure: { blame: 'other', reason: 'Coana failed.' },
          status: 'failed',
        }
      }
      if ('failure' in facts) {
        return { ...facts, status: 'failed' }
      }
      return {
        facts: { ...facts, targetPath: facts.targetPath ?? facts.factsPath },
        status: 'generated',
      }
    },
  )
}

// The settings each build root's directory resolves to, as one socket.json at
// the filesystem root.
function mockCascade(cascade: (dir: string) => unknown): void {
  vi.mocked(readSocketJsonChain).mockImplementation(dir => [
    { dir: path.parse(dir).root, sockJson: cascade(dir) as SocketJson },
  ])
}

// `dir`'s own socket.json, with `builds` entries for the builds there.
function mockOwnSettings(own: Record<string, unknown>): void {
  vi.mocked(readSocketJsonChain).mockImplementation(dir =>
    own[dir] ? [{ dir, sockJson: own[dir] as SocketJson }] : [],
  )
}

const monorepo = path.join(
  testPath,
  'fixtures/commands/manifest/dynamic-sbom-inference/monorepo',
)
const pomNames = path.join(
  testPath,
  'fixtures/commands/manifest/dynamic-sbom-inference/pom-names',
)
const reactor = path.join(monorepo, 'reactor')
const dualMarkerDir = path.join(monorepo, 'dual-marker-dir')

// Build options the walk takes for every build, over each build's socket.json.
const SOCKET_JSON_OVERRIDES = ['ignoreUnresolved', 'skipTooling'] as const

function gradleFacts(cwd: string, dirs: string[]) {
  return {
    factsPath: path.join(cwd, 'gradle.socket.facts.json'),
    projects: dirs.map(dir => socketFactsProject(cwd, dir)),
  }
}

function reactorFailure(
  projects: (ResolutionFailure & { blame: 'project' })['projects'],
): ResolutionFailure {
  return { blame: 'project', projects, reason: 'Non-resolvable import POM' }
}

function relOf(dir: string): string {
  return path.relative(monorepo, dir).replaceAll('\\', '/')
}

function sentReachability() {
  return Object.fromEntries(
    vi
      .mocked(generateManifestFacts)
      .mock.calls.map(({ 0: opts }) => [opts.ecosystem, opts.reachability]),
  )
}

describe('generateRecursiveManifests', () => {
  beforeEach(() => {
    vi.mocked(generateManifestFacts).mockReset()
    vi.mocked(readOrDefaultSocketJson).mockReturnValue({} as SocketJson)
    mockCascade(() => ({}))
  })
  afterEach(() => {
    process.exitCode = undefined
  })

  it('invokes the reactor root once and skips its declared members, but still visits an undeclared nested submodule and a differently-tooled nested project', async () => {
    mockFacts(async ({ cwd, ecosystem }) => {
      if (cwd === reactor && ecosystem === 'maven') {
        return {
          factsPath: path.join(cwd, '.socket.facts.json'),
          projects: [
            mavenProject(cwd, 'moduleA'),
            mavenProject(cwd, 'moduleB'),
          ],
        }
      }
      return { factsPath: path.join(cwd, '.socket.facts.json'), projects: [] }
    })

    const outcomes = await generateRecursiveManifests({
      cwd: monorepo,
      verbose: false,
    })

    const calledDirs = vi
      .mocked(generateManifestFacts)
      .mock.calls.map(({ 0: opts }) => `${opts.ecosystem}:${relOf(opts.cwd)}`)
      .sort()
    expect(calledDirs).toEqual(
      [
        'gradle:dual-marker-dir',
        'gradle:reactor/moduleA/nested-gradle',
        'gradle:standalone-gradle',
        'maven:dual-marker-dir',
        'maven:reactor',
        'maven:reactor/moduleB/independent-submodule',
      ].sort(),
    )

    const skipped = outcomes
      .filter(o => o.status === 'skippedCovered')
      .map(o => `${o.ecosystem}:${relOf(o.dir)}`)
      .sort()
    expect(skipped).toEqual(
      ['maven:reactor/moduleA', 'maven:reactor/moduleB'].sort(),
    )
  })

  it.each([
    // Sorting before the reactor ('aaa-shared-lib'), the member is built on
    // its own first and dropped once the reactor turns out to load it; after
    // it ('zzz-shared-lib'), it is never built on its own.
    ['aaa-shared-lib', true],
    ['zzz-shared-lib', false],
  ])(
    'builds a member outside its reactor directory only inside the reactor (name: %s)',
    async (sharedLibName, builtAlone) => {
      const outer = await fs.realpath(
        await fs.mkdtemp(path.join(tmpdir(), 'escaping-subproject-')),
      )
      const reactorA = path.join(outer, 'reactor-a')
      const sharedLib = path.join(outer, sharedLibName)
      const sharedFacts = path.join(sharedLib, 'pom.xml.socket.facts.json')
      const workDir = newWorkDir(outer)
      try {
        await fs.mkdir(reactorA, { recursive: true })
        await fs.mkdir(sharedLib, { recursive: true })
        await fs.writeFile(path.join(reactorA, 'pom.xml'), '<project/>')
        await fs.writeFile(path.join(sharedLib, 'pom.xml'), '<project/>')
        await fs.writeFile(sharedFacts, 'committed')

        mockFacts(async ({ context, cwd }) => {
          return {
            ...(await writeIntoWorkDir(
              context!.workDir!,
              cwd,
              path.join(cwd, 'pom.xml.socket.facts.json'),
              'generated',
            )),
            projects:
              cwd === reactorA
                ? [mavenProject(cwd, `../${sharedLibName}`)]
                : [],
          }
        })

        const outcomes = await generateRecursiveManifests({
          context: { workDir },
          cwd: outer,
          verbose: false,
        })

        const byDir = new Map(outcomes.map(o => [o.dir, o.status]))
        expect(byDir.get(reactorA)).toBe('generated')
        expect(byDir.get(sharedLib)).toBe('skippedCovered')
        expect(
          vi
            .mocked(generateManifestFacts)
            .mock.calls.some(({ 0: opts }) => opts.cwd === sharedLib),
        ).toBe(builtAlone)
        expect(await fs.readFile(sharedFacts, 'utf8')).toBe('committed')
        expect(
          await fs.readFile(
            path.join(reactorA, 'pom.xml.socket.facts.json'),
            'utf8',
          ),
        ).toBe('generated')
        expect([...workDir.entries.keys()]).toEqual([
          path.join(reactorA, 'pom.xml.socket.facts.json'),
        ])
        // A discarded independent build of the module excludes its old file
        // from the scan.
        expect(
          outcomes.find(o => o.dir === sharedLib)?.discardedFactsPath,
        ).toBe(builtAlone ? sharedFacts : undefined)
      } finally {
        await fs.rm(outer, { recursive: true, force: true })
      }
    },
  )

  it.for([
    // The build that redirects Gradle with `-p` runs second, then first.
    ['a-main', 'z-alias'],
    ['z-main', 'a-alias'],
  ])(
    'keeps the facts and sidecar entry of the kept run together when two runs write one facts file (%s, %s)',
    async ([mainName, aliasName]) => {
      const outer = await fs.realpath(
        await fs.mkdtemp(path.join(tmpdir(), 'shared-facts-')),
      )
      const main = path.join(outer, mainName!)
      const alias = path.join(outer, aliasName!)
      const workDir = newWorkDir(outer)
      try {
        for (const dir of [main, alias]) {
          for (const file of ['settings.gradle', 'build.gradle']) {
            // eslint-disable-next-line no-await-in-loop
            await fs.mkdir(dir, { recursive: true })
            // eslint-disable-next-line no-await-in-loop
            await fs.writeFile(path.join(dir, file), '')
          }
        }
        mockFacts(async ({ context, cwd }) => {
          return {
            ...(await writeIntoWorkDir(
              context!.workDir!,
              cwd,
              path.join(main, 'gradle.socket.facts.json'),
              cwd,
            )),
            projects: [socketFactsProject(main, '.')],
          }
        })

        const outcomes = await generateRecursiveManifests({
          context: { workDir },
          cwd: outer,
          verbose: false,
        })

        expect(
          vi
            .mocked(generateManifestFacts)
            .mock.calls.map(({ 0: o }) => o.staged),
        ).toEqual([true, true])
        const generated = outcomes.filter(o => o.status === 'generated')
        expect(generated).toHaveLength(1)
        const { factsPath } = generated[0]!
        expect(generated[0]!.discardedFactsPath).toBeUndefined()
        // The kept build's own facts and sidecar entry, whichever ran last.
        expect(await fs.readFile(factsPath!, 'utf8')).toBe(generated[0]!.dir)
        expect([...workDir.entries.values()]).toEqual([
          {
            factsFile: factsPath,
            stateDir: path.join(
              workDir.dir,
              Buffer.from(generated[0]!.dir).toString('hex'),
            ),
          },
        ])
      } finally {
        await fs.rm(outer, { recursive: true, force: true })
      }
    },
  )

  it("places only the kept runs' facts, from a work dir of its own that it removes", async () => {
    const outer = await fs.realpath(
      await fs.mkdtemp(path.join(tmpdir(), 'dropped-run-')),
    )
    const lib = path.join(outer, 'aaa-lib')
    const app = path.join(outer, 'app')
    let ownWorkDir: SocketFactsWorkDir | undefined
    try {
      for (const dir of [lib, app]) {
        // eslint-disable-next-line no-await-in-loop
        await fs.mkdir(dir, { recursive: true })
        // eslint-disable-next-line no-await-in-loop
        await fs.writeFile(path.join(dir, 'pom.xml'), '<project/>')
      }
      mockFacts(async ({ context, cwd }) => {
        ownWorkDir = context!.workDir
        return {
          ...(await writeIntoWorkDir(
            context!.workDir!,
            cwd,
            path.join(cwd, 'pom.xml.socket.facts.json'),
            'generated',
          )),
          projects: cwd === app ? [mavenProject(cwd, '../aaa-lib')] : [],
        }
      })

      await generateRecursiveManifests({ cwd: outer, verbose: false })

      expect(existsSync(path.join(lib, 'pom.xml.socket.facts.json'))).toBe(
        false,
      )
      expect(existsSync(path.join(app, 'pom.xml.socket.facts.json'))).toBe(true)
      expect(ownWorkDir?.purpose).toBe('upload')
      expect(existsSync(ownWorkDir!.dir)).toBe(false)
    } finally {
      await fs.rm(outer, { recursive: true, force: true })
    }
  })

  it('covers only the build files a build reports, so an independent build sharing a member directory still runs', async () => {
    const outer = await fs.realpath(
      await fs.mkdtemp(path.join(tmpdir(), 'co-located-builds-')),
    )
    const shared = path.join(outer, 'shared')
    const gradleMember = path.join(outer, 'gradle-member')
    try {
      await fs.mkdir(shared, { recursive: true })
      await fs.mkdir(gradleMember, { recursive: true })
      await fs.writeFile(path.join(outer, 'pom.xml'), '<project/>')
      // The reactor declares `<module>shared/alt.xml</module>`.
      await fs.writeFile(path.join(shared, 'alt.xml'), '<project/>')
      await fs.writeFile(path.join(shared, 'pom.xml'), '<project/>')
      await fs.writeFile(path.join(outer, 'settings.gradle'), '')
      await fs.writeFile(path.join(gradleMember, 'build.gradle'), '')
      await fs.writeFile(path.join(gradleMember, 'pom.xml'), '<project/>')

      mockFacts(async ({ cwd, ecosystem }) => {
        if (cwd === outer && ecosystem === 'maven') {
          return {
            factsPath: path.join(cwd, 'pom.xml.socket.facts.json'),
            projects: [mavenProject(cwd, 'shared', 'alt.xml')],
          }
        }
        if (cwd === outer && ecosystem === 'gradle') {
          return {
            factsPath: path.join(cwd, 'gradle.socket.facts.json'),
            projects: [
              socketFactsProject(cwd, 'gradle-member', ['build.gradle']),
            ],
          }
        }
        return {
          factsPath: path.join(cwd, `${ecosystem}.socket.facts.json`),
          projects: [],
        }
      })

      const outcomes = await generateRecursiveManifests({
        cwd: outer,
        verbose: false,
      })

      const byKey = new Map(
        outcomes.map(o => [`${o.ecosystem}:${o.dir}`, o.status]),
      )
      expect(byKey.get(`maven:${shared}`)).toBe('generated')
      expect(byKey.get(`gradle:${gradleMember}`)).toBe('skippedCovered')
      expect(byKey.get(`maven:${gradleMember}`)).toBe('generated')
    } finally {
      await fs.rm(outer, { recursive: true, force: true })
    }
  })

  it('covers a build root through any of its build files, not only the one a build was run on', async () => {
    const outer = await fs.realpath(
      await fs.mkdtemp(path.join(tmpdir(), 'sbt-member-')),
    )
    const member = path.join(outer, 'member')
    try {
      await fs.mkdir(member, { recursive: true })
      await fs.writeFile(path.join(outer, 'build.sbt'), '')
      await fs.writeFile(path.join(member, 'build.sbt'), '')

      mockFacts(async ({ cwd }) => ({
        factsPath: path.join(cwd, 'sbt.socket.facts.json'),
        projects:
          cwd === outer
            ? [socketFactsProject(cwd, 'member', ['../build.sbt', 'build.sbt'])]
            : [],
      }))

      const outcomes = await generateRecursiveManifests({
        cwd: outer,
        verbose: false,
      })

      const byDir = new Map(outcomes.map(o => [o.dir, o.status]))
      expect(byDir.get(member)).toBe('skippedCovered')
      expect(generateManifestFacts).toHaveBeenCalledTimes(1)
    } finally {
      await fs.rm(outer, { recursive: true, force: true })
    }
  })

  it('retains a Gradle run whose facts are still needed by a discarded build', async () => {
    const root = await fs.realpath(
      await fs.mkdtemp(path.join(tmpdir(), 'gradle-cover-dropped-')),
    )
    const members: Record<string, string[]> = {
      a: ['.', '../c'],
      b: ['.', '../a'],
      c: ['.'],
    }
    try {
      await Promise.all(
        Object.keys(members).map(async name => {
          const dir = path.join(root, name)
          await fs.mkdir(dir)
          await fs.writeFile(path.join(dir, 'build.gradle'), '')
          if (name !== 'a') {
            await fs.writeFile(path.join(dir, 'settings.gradle'), '')
          }
        }),
      )
      mockFacts(async ({ cwd }) =>
        gradleFacts(cwd, members[path.basename(cwd)]!),
      )

      const outcomes = await generateRecursiveManifests({
        cwd: root,
        verbose: false,
      })

      expect(
        vi
          .mocked(generateManifestFacts)
          .mock.calls.map(([run]) => path.basename(run.cwd)),
      ).toEqual(['a', 'b', 'c'])
      expect(outcomes.map(run => [path.basename(run.dir), run.status])).toEqual(
        [
          ['a', 'generated'],
          ['b', 'generated'],
          ['c', 'skippedCovered'],
        ],
      )
    } finally {
      await fs.rm(root, { force: true, recursive: true })
    }
  })

  it('does not cover a build root through a reported build file that is absent on disk', async () => {
    const outer = await fs.realpath(
      await fs.mkdtemp(path.join(tmpdir(), 'absent-build-file-')),
    )
    const tools = path.join(outer, 'tools')
    try {
      await fs.mkdir(tools, { recursive: true })
      await fs.writeFile(path.join(outer, 'settings.gradle'), "include 'tools'")
      await fs.writeFile(path.join(tools, 'settings.gradle'), '')

      mockFacts(async ({ cwd }) => ({
        factsPath: path.join(cwd, 'gradle.socket.facts.json'),
        projects:
          cwd === outer
            ? [socketFactsProject(cwd, 'tools', ['build.gradle'])]
            : [],
      }))

      const outcomes = await generateRecursiveManifests({
        cwd: outer,
        verbose: false,
      })

      const byDir = new Map(outcomes.map(o => [o.dir, o.status]))
      expect(byDir.get(tools)).toBe('generated')
    } finally {
      await fs.rm(outer, { recursive: true, force: true })
    }
  })

  it('judges coverage against the reported build root, not the discovery directory, anywhere in the scan root', async () => {
    const outer = await fs.realpath(
      await fs.mkdtemp(path.join(tmpdir(), 'relocated-build-root-')),
    )
    const buildRoot = path.join(outer, 'build')
    const member = path.join(buildRoot, 'member')
    const escaped = path.join(outer, 'escaped')
    try {
      for (const dir of [outer, member, escaped]) {
        // eslint-disable-next-line no-await-in-loop
        await fs.mkdir(dir, { recursive: true })
        // eslint-disable-next-line no-await-in-loop
        await fs.writeFile(path.join(dir, 'pom.xml'), '<project/>')
      }
      mockFacts(async ({ cwd }) => {
        if (cwd === outer) {
          return {
            factsPath: path.join(buildRoot, 'x.xml.socket.facts.json'),
            projects: [
              mavenProject(buildRoot, 'member'),
              mavenProject(buildRoot, '../escaped'),
            ],
          }
        }
        return {
          factsPath: path.join(cwd, 'pom.xml.socket.facts.json'),
          projects: [],
        }
      })

      const outcomes = await generateRecursiveManifests({
        cwd: outer,
        verbose: false,
      })

      const byDir = new Map(outcomes.map(o => [o.dir, o.status]))
      expect(byDir.get(member)).toBe('skippedCovered')
      // Inside the scan root, though outside its build root.
      expect(byDir.get(escaped)).toBe('skippedCovered')
    } finally {
      await fs.rm(outer, { recursive: true, force: true })
    }
  })

  it("runs both ecosystems unconditionally at a dual-marker directory (matches auto's existing behavior)", async () => {
    mockFacts(async ({ cwd }) => ({
      factsPath: path.join(cwd, '.socket.facts.json'),
      projects: [],
    }))

    const outcomes = await generateRecursiveManifests({
      cwd: monorepo,
      verbose: false,
    })

    const atDualMarkerDir = outcomes.filter(o => o.dir === dualMarkerDir)
    expect(atDualMarkerDir.map(o => o.ecosystem).sort()).toEqual([
      'gradle',
      'maven',
    ])
    expect(atDualMarkerDir.every(o => o.status === 'generated')).toBe(true)
  })

  it('aborts only the build roots in and under a failed one, which may be its members, while siblings and other ecosystems proceed', async () => {
    mockFacts(async ({ cwd, ecosystem }) => {
      if (ecosystem === 'maven' && cwd === reactor) {
        process.exitCode = 1
        return null
      }
      return { factsPath: path.join(cwd, '.socket.facts.json'), projects: [] }
    })
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger)

    try {
      const outcomes = await generateRecursiveManifests({
        cwd: monorepo,
        verbose: false,
      })

      const byKey = new Map(
        outcomes.map(o => [`${o.ecosystem}:${relOf(o.dir)}`, o.status]),
      )
      expect(byKey.get('maven:reactor')).toBe('failed')
      // Without reactor's projects[], its members can't be told apart from
      // independent projects beneath it.
      for (const member of [
        'maven:reactor/moduleA',
        'maven:reactor/moduleB',
        'maven:reactor/moduleB/independent-submodule',
      ]) {
        expect(byKey.get(member)).toBe('aborted')
      }
      expect(
        vi
          .mocked(generateManifestFacts)
          .mock.calls.filter(({ 0: opts }) => opts.ecosystem === 'maven')
          .map(({ 0: opts }) => relOf(opts.cwd))
          .sort(),
      ).toEqual(['dual-marker-dir', 'reactor'])
      expect(byKey.get('maven:dual-marker-dir')).toBe('generated')
      expect(byKey.get('gradle:reactor/moduleA/nested-gradle')).toBe(
        'generated',
      )
      expect(
        warnSpy.mock.calls.some(c =>
          /Not building 3 maven build root\(s\) in or under \S*reactor:/.test(
            messageText(c[0]),
          ),
        ),
      ).toBe(true)
      expect(process.exitCode).toBe(1)
    } finally {
      warnSpy.mockRestore()
    }
  })

  describe('a failed build', () => {
    const members = [
      'maven:reactor/moduleA',
      'maven:reactor/moduleB',
      'maven:reactor/moduleB/independent-submodule',
    ]

    it.for([
      {
        name: 'leaves out the modules its build tool read, and builds a build of its own beneath it',
        failure: reactorFailure([
          { ...mavenProject(reactor, '.'), modules: 'known' },
          { ...mavenProject(reactor, 'moduleA'), modules: 'known' },
          { ...mavenProject(reactor, 'moduleB'), modules: 'known' },
        ]),
        continueOnResolutionErrors: true,
        aborted: ['maven:reactor/moduleA', 'maven:reactor/moduleB'],
        skipped: true,
      },
      {
        name: 'leaves out a module outside its directory that ran before it',
        failure: reactorFailure([
          { ...mavenProject(reactor, '.'), modules: 'known' },
          { ...mavenProject(reactor, '../dual-marker-dir'), modules: 'known' },
        ]),
        continueOnResolutionErrors: true,
        aborted: ['maven:dual-marker-dir'],
        skipped: true,
      },
      {
        name: 'leaves out what is in or under a project whose modules its build tool could not read',
        failure: reactorFailure([
          { ...mavenProject(reactor, '.'), modules: 'unknown' },
        ]),
        continueOnResolutionErrors: true,
        aborted: members,
        skipped: true,
      },
      {
        name: 'leaves out its whole directory when Coana reports none of it',
        failure: reactorFailure('unreported'),
        continueOnResolutionErrors: true,
        aborted: members,
        skipped: true,
      },
      {
        name: 'aborts its whole directory without continuing on resolution errors',
        failure: reactorFailure([
          { ...mavenProject(reactor, '.'), modules: 'known' },
        ]),
        continueOnResolutionErrors: false,
        aborted: members,
        skipped: false,
      },
      {
        name: 'fails, aborting its whole directory, when Coana or the CLI failed',
        failure: { blame: 'other', reason: 'Coana failed.' },
        continueOnResolutionErrors: true,
        aborted: members,
        skipped: false,
      },
    ] satisfies Array<{
      aborted: string[]
      continueOnResolutionErrors: boolean
      failure: ResolutionFailure
      name: string
      skipped: boolean
    }>)(
      '$name',
      async ({ aborted, continueOnResolutionErrors, failure, skipped }) => {
        mockFacts(async ({ cwd, ecosystem }) => {
          if (ecosystem === 'maven' && cwd === reactor) {
            process.exitCode = 1
            return { failure }
          }
          return {
            factsPath: path.join(cwd, '.socket.facts.json'),
            projects: [],
          }
        })
        const warnSpy = vi
          .spyOn(logger, 'warn')
          .mockImplementation(() => logger)

        try {
          const outcomes = await generateRecursiveManifests({
            context: { continueOnResolutionErrors },
            cwd: monorepo,
            verbose: false,
          })

          const byKey = new Map(
            outcomes.map(o => [`${o.ecosystem}:${relOf(o.dir)}`, o]),
          )
          expect(byKey.get('maven:reactor')).toMatchObject({
            blame: failure.blame,
            reason: failure.reason,
            skipped,
            status: 'failed',
          })
          for (const member of new Set([...members, ...aborted])) {
            expect(byKey.get(member)).toMatchObject(
              aborted.includes(member)
                ? { abortedBy: [buildRootPath(byKey.get('maven:reactor')!)] }
                : { status: 'generated' },
            )
          }
          expect(
            outcomes.filter(o => o.status === 'aborted').map(o => o.abortedBy),
          ).toHaveLength(aborted.length)
          expect(
            warnSpy.mock.calls.filter(c =>
              /Leaving out \S*reactor\S* \(maven\), whose build failed, and the \d build root\(s\)[^]*No Socket facts are generated for them\.$/.test(
                messageText(c[0]),
              ),
            ),
          ).toHaveLength(skipped ? 1 : 0)
          expect(process.exitCode).toBe(skipped ? undefined : 1)
        } finally {
          warnSpy.mockRestore()
        }
      },
    )

    it('reports a module it holds back as covered by a later build that loads it', async () => {
      const marker = path.join(monorepo, 'dual-marker-dir')
      const independent = path.join(reactor, 'moduleB', 'independent-submodule')
      mockFacts(async ({ cwd, ecosystem }) => {
        if (ecosystem === 'maven' && cwd === reactor) {
          process.exitCode = 1
          return {
            failure: reactorFailure([
              { ...mavenProject(reactor, '.'), modules: 'known' },
              { ...mavenProject(marker, '.'), modules: 'known' },
            ]),
          }
        }
        return {
          factsPath: path.join(cwd, '.socket.facts.json'),
          projects:
            cwd === independent
              ? [mavenProject(cwd, '.'), mavenProject(marker, '.')]
              : [],
        }
      })
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger)

      try {
        const outcomes = await generateRecursiveManifests({
          context: { continueOnResolutionErrors: true },
          cwd: monorepo,
          verbose: false,
        })

        const byKey = new Map(
          outcomes.map(o => [`${o.ecosystem}:${relOf(o.dir)}`, o]),
        )
        expect(byKey.get('maven:dual-marker-dir')?.status).toBe(
          'skippedCovered',
        )
        expect(
          byKey.get('maven:reactor/moduleB/independent-submodule')?.status,
        ).toBe('generated')
      } finally {
        warnSpy.mockRestore()
      }
    })
  })

  it.for([
    { continueOnResolutionErrors: true, tools: 'generated' },
    { continueOnResolutionErrors: false, tools: 'aborted' },
  ])(
    'leaves out the directory of a failed build that reports nothing, except a build of its own beneath it (continuing on resolution errors: $continueOnResolutionErrors)',
    async ({ continueOnResolutionErrors, tools }) => {
      const outer = await fs.realpath(
        await fs.mkdtemp(path.join(tmpdir(), 'unreported-failure-')),
      )
      const sub = path.join(outer, 'sub')
      const toolsDir = path.join(outer, 'tools')
      try {
        await fs.mkdir(sub, { recursive: true })
        await fs.mkdir(toolsDir, { recursive: true })
        await fs.writeFile(path.join(outer, 'settings.gradle'), '')
        await fs.writeFile(path.join(sub, 'build.gradle'), '')
        await fs.writeFile(path.join(toolsDir, 'settings.gradle'), '')
        mockFacts(async ({ cwd }) =>
          cwd === outer
            ? { failure: reactorFailure('unreported') }
            : {
                factsPath: path.join(cwd, 'gradle.socket.facts.json'),
                projects: [],
              },
        )
        const warnSpy = vi
          .spyOn(logger, 'warn')
          .mockImplementation(() => logger)

        try {
          const outcomes = await generateRecursiveManifests({
            context: { continueOnResolutionErrors },
            cwd: outer,
            verbose: false,
          })

          const byDir = new Map(outcomes.map(o => [o.dir, o.status]))
          expect(byDir.get(sub)).toBe('aborted')
          expect(byDir.get(toolsDir)).toBe(tools)
        } finally {
          warnSpy.mockRestore()
        }
      } finally {
        await fs.rm(outer, { recursive: true, force: true })
      }
    },
  )

  it('excuses the failure of a member built on its own before the build that loads it', async () => {
    const outer = await fs.realpath(
      await fs.mkdtemp(path.join(tmpdir(), 'misordered-member-')),
    )
    const core = path.join(outer, 'core')
    const parent = path.join(outer, 'parent')
    try {
      for (const dir of [core, parent]) {
        // eslint-disable-next-line no-await-in-loop
        await fs.mkdir(dir, { recursive: true })
        // eslint-disable-next-line no-await-in-loop
        await fs.writeFile(path.join(dir, 'pom.xml'), '<project/>')
      }
      mockFacts(async ({ cwd }) => {
        if (cwd === core) {
          process.exitCode = 1
          return null
        }
        return {
          factsPath: path.join(cwd, 'pom.xml.socket.facts.json'),
          projects: [mavenProject(cwd, '../core')],
        }
      })

      const outcomes = await generateRecursiveManifests({
        cwd: outer,
        verbose: false,
      })

      const byDir = new Map(outcomes.map(o => [o.dir, o.status]))
      expect(byDir.get(core)).toBe('skippedCovered')
      expect(byDir.get(parent)).toBe('generated')
      expect(process.exitCode).toBeUndefined()
    } finally {
      await fs.rm(outer, { recursive: true, force: true })
    }
  })

  it('keeps the facts of a build a failure held back, once a later build loads that failure', async () => {
    const outer = await fs.realpath(
      await fs.mkdtemp(path.join(tmpdir(), 'released-run-')),
    )
    const lib = path.join(outer, 'aaa-lib')
    const app = path.join(outer, 'app')
    const parent = path.join(outer, 'parent')
    try {
      for (const dir of [lib, app, parent]) {
        // eslint-disable-next-line no-await-in-loop
        await fs.mkdir(dir, { recursive: true })
        // eslint-disable-next-line no-await-in-loop
        await fs.writeFile(path.join(dir, 'pom.xml'), '<project/>')
      }
      mockFacts(async ({ context, cwd }) => {
        if (cwd === app) {
          process.exitCode = 1
          // As under a profile that includes the library.
          return {
            failure: reactorFailure([
              { ...mavenProject(app, '.'), modules: 'known' },
              { ...mavenProject(app, '../aaa-lib'), modules: 'known' },
            ]),
          }
        }
        return {
          ...(await writeIntoWorkDir(
            context!.workDir!,
            cwd,
            path.join(cwd, 'pom.xml.socket.facts.json'),
            'generated',
          )),
          projects:
            cwd === parent
              ? [mavenProject(cwd, '.'), mavenProject(cwd, '../app')]
              : [mavenProject(cwd, '.')],
        }
      })
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger)

      try {
        const outcomes = await generateRecursiveManifests({
          context: { continueOnResolutionErrors: true },
          cwd: outer,
          verbose: false,
        })

        const byDir = new Map(outcomes.map(o => [o.dir, o.status]))
        expect(byDir.get(lib)).toBe('generated')
        expect(byDir.get(app)).toBe('skippedCovered')
        expect(byDir.get(parent)).toBe('generated')
        expect(existsSync(path.join(lib, 'pom.xml.socket.facts.json'))).toBe(
          true,
        )
      } finally {
        warnSpy.mockRestore()
      }
    } finally {
      await fs.rm(outer, { recursive: true, force: true })
    }
  })

  it('does not collect the facts an earlier scan left for a build that now fails or is held back', async () => {
    const outer = await fs.realpath(
      await fs.mkdtemp(path.join(tmpdir(), 'stale-facts-')),
    )
    const app = path.join(outer, 'app')
    const module = path.join(app, 'module')
    const other = path.join(outer, 'other')
    const factsOf = (dir: string) => path.join(dir, 'pom.xml.socket.facts.json')
    try {
      for (const dir of [app, module, other]) {
        // eslint-disable-next-line no-await-in-loop
        await fs.mkdir(dir, { recursive: true })
        // eslint-disable-next-line no-await-in-loop
        await fs.writeFile(path.join(dir, 'pom.xml'), '<project/>')
      }
      const scan = async (failing: boolean) => {
        mockFacts(async ({ context, cwd }) => {
          if (failing && cwd === app) {
            process.exitCode = 1
            return { failure: reactorFailure('unreported') }
          }
          return {
            ...(await writeIntoWorkDir(
              context!.workDir!,
              cwd,
              factsOf(cwd),
              'generated',
            )),
            projects: [mavenProject(cwd, '.')],
          }
        })
        const outcomes = await generateRecursiveManifests({
          context: { continueOnResolutionErrors: true },
          cwd: outer,
          verbose: false,
        })
        return await withoutDiscardedFacts(
          [app, module, other].map(factsOf).filter(p => existsSync(p)),
          outcomes.flatMap(o =>
            o.discardedFactsPath ? [o.discardedFactsPath] : [],
          ),
        )
      }
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger)

      try {
        expect(await scan(false)).toEqual([app, module, other].map(factsOf))
        expect(await scan(true)).toEqual([factsOf(other)])
      } finally {
        warnSpy.mockRestore()
      }
    } finally {
      await fs.rm(outer, { recursive: true, force: true })
    }
  })

  it('still classifies a failure as failed (not empty) when process.exitCode was already non-zero beforehand', async () => {
    process.exitCode = 1
    mockFacts(async ({ cwd, ecosystem }) => {
      if (ecosystem === 'maven' && cwd === dualMarkerDir) {
        process.exitCode = 1
        return null
      }
      return { factsPath: path.join(cwd, '.socket.facts.json'), projects: [] }
    })
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger)

    try {
      const outcomes = await generateRecursiveManifests({
        cwd: monorepo,
        verbose: false,
      })

      const byKey = new Map(
        outcomes.map(o => [`${o.ecosystem}:${relOf(o.dir)}`, o.status]),
      )
      expect(byKey.get('maven:dual-marker-dir')).toBe('failed')
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('reports a non-fatal empty result distinctly from a failure', async () => {
    mockFacts(async ({ cwd, ecosystem }) => {
      if (ecosystem === 'maven' && cwd === dualMarkerDir) {
        // No resolvable dependencies, which is not a failure.
        return undefined
      }
      return { factsPath: path.join(cwd, '.socket.facts.json'), projects: [] }
    })

    const outcomes = await generateRecursiveManifests({
      cwd: monorepo,
      verbose: false,
    })

    const byKey = new Map(
      outcomes.map(o => [`${o.ecosystem}:${relOf(o.dir)}`, o.status]),
    )
    expect(byKey.get('maven:dual-marker-dir')).toBe('empty')
  })

  it('passes every build root the scan-root-relative --exclude-paths and the scan root', async () => {
    mockFacts(async ({ cwd }) => ({
      factsPath: path.join(cwd, '.socket.facts.json'),
      projects: [],
    }))

    await generateRecursiveManifests({
      cwd: monorepo,
      excludePaths: ['reactor/moduleB'],
      verbose: false,
    })

    const reactorCall = vi
      .mocked(generateManifestFacts)
      .mock.calls.map(({ 0: opts }) => opts)
      .find(opts => opts.cwd === reactor)
    expect(reactorCall).toMatchObject({
      excludeBase: await fs.realpath(monorepo),
      excludePaths: ['reactor/moduleB'],
    })
  })

  it("does not list a solution's members for coverage another tool's builds recorded", async () => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'dsi-per-tool-'))
    try {
      await fs.writeFile(path.join(dir, 'pom.xml'), '<project/>')
      await fs.writeFile(path.join(dir, 'App.sln'), '')
      vi.mocked(listDotnetSolutionMembers).mockClear()
      mockFacts(async ({ cwd, entryFile }) => ({
        factsPath: path.join(cwd, `${entryFile}.socket.facts.json`),
        projects: [mavenProject(cwd, '.')],
      }))
      const outcomes = await generateRecursiveManifests({
        cwd: dir,
        verbose: false,
      })

      expect(
        outcomes.map(o => `${o.ecosystem}:${o.entryFile}:${o.status}`).sort(),
      ).toEqual(['dotnet:App.sln:generated', 'maven:pom.xml:generated'])
      expect(listDotnetSolutionMembers).not.toHaveBeenCalled()
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('resolves each build root its own nearest socket.json instead of only the root config', async () => {
    mockCascade(dir =>
      dir === dualMarkerDir
        ? { defaults: { manifest: { maven: { javaHome: '/opt/jdk-11' } } } }
        : {},
    )
    mockFacts(async ({ cwd }) => ({
      factsPath: path.join(cwd, '.socket.facts.json'),
      projects: [],
    }))

    await generateRecursiveManifests({
      cwd: monorepo,
      verbose: false,
    })

    const javaHomeByCall = new Map(
      vi
        .mocked(generateManifestFacts)
        .mock.calls.map(({ 0: opts }) => [
          `${opts.ecosystem}:${relOf(opts.cwd)}`,
          opts.javaHome,
        ]),
    )
    expect(javaHomeByCall.get('maven:dual-marker-dir')).toBe('/opt/jdk-11')
    expect(javaHomeByCall.get('gradle:dual-marker-dir')).toBeUndefined()
    expect(javaHomeByCall.get('maven:reactor')).toBeUndefined()
  })

  describe('reachability settings', () => {
    let outer = ''
    beforeEach(async () => {
      outer = await fs.realpath(
        await fs.mkdtemp(path.join(tmpdir(), 'dsi-reachability-')),
      )
      for (const file of [
        'dotnet/App.sln',
        'gradle/build.gradle',
        'maven/pom.xml',
        'sbt/build.sbt',
      ]) {
        // eslint-disable-next-line no-await-in-loop
        await fs.mkdir(path.join(outer, path.dirname(file)))
        // eslint-disable-next-line no-await-in-loop
        await fs.writeFile(path.join(outer, file), '')
      }
      mockFacts(async ({ cwd }) => ({
        factsPath: path.join(cwd, '.socket.facts.json'),
        projects: [],
      }))
    })
    afterEach(async () => {
      await fs.rm(outer, { recursive: true, force: true })
    })

    it("sends each root's cascaded settings on a reachability scan", async () => {
      mockCascade(() => ({
        defaults: {
          manifest: {
            dotnet: {
              reachability: { build: 'compile', runtimeVersion: '8.0' },
            },
            gradle: {
              reachability: { build: 'compile', javaHome: '$GRADLE_JDK' },
            },
            maven: { reachability: { build: 'none' } },
          },
        },
      }))

      await generateRecursiveManifests({
        context: { workDir: newWorkDir() },
        cwd: outer,
        verbose: false,
      })

      expect(sentReachability()).toStrictEqual({
        dotnet: { build: 'compile', runtimeVersion: '8.0' },
        gradle: { build: 'compile', javaHome: '$GRADLE_JDK' },
        maven: { build: 'none' },
        sbt: undefined,
      })
    })

    it.for([
      {
        context: () => ({ workDir: newWorkDir() }),
        expected: { dotnet: 600, gradle: 1200, maven: 600, sbt: 600 },
        name: 'longer for a root that compiles on a reachability scan',
      },
      {
        context: () => undefined,
        expected: { dotnet: 600, gradle: 600, maven: 600, sbt: 600 },
        name: 'the same for every root without a reachability scan',
      },
    ])(
      'makes the default build timeout $name',
      async ({ context, expected }) => {
        mockCascade(() => ({
          defaults: {
            manifest: {
              gradle: { reachability: { build: 'compile' } },
              maven: { reachability: { build: 'none' } },
            },
          },
        }))

        await generateRecursiveManifests({
          buildTimeout: { flag: '--build-timeout', source: 'default' },
          context: context(),
          cwd: outer,
          verbose: false,
        })

        expect(
          Object.fromEntries(
            vi
              .mocked(generateManifestFacts)
              .mock.calls.map(({ 0: opts }) => [
                opts.ecosystem,
                opts.buildTime?.timeout.seconds,
              ]),
          ),
        ).toStrictEqual(expected)
      },
    )

    it('neither sends nor checks them without a reachability scan', async () => {
      mockCascade(() => ({
        defaults: {
          manifest: { maven: { reachability: { build: 'always' } } },
        },
      }))

      const outcomes = await generateRecursiveManifests({
        cwd: outer,
        verbose: false,
      })

      expect(outcomes.every(o => o.status === 'generated')).toBe(true)
      expect(Object.values(sentReachability())).toEqual([
        undefined,
        undefined,
        undefined,
        undefined,
      ])
    })

    it('fails a reachability scan on an invalid setting of a tool it runs, before any build, not of one it does not', async () => {
      mockCascade(() => ({
        defaults: {
          manifest: { dotnet: { reachability: { runtimeVersion: 'net8.0' } } },
        },
      }))
      await expect(
        generateRecursiveManifests({
          context: { workDir: newWorkDir() },
          cwd: outer,
          purlTypes: ['maven'],
          verbose: false,
        }),
      ).resolves.toBeDefined()

      await expect(
        generateRecursiveManifests({
          context: { workDir: newWorkDir() },
          cwd: outer,
          purlTypes: ['nuget'],
          verbose: false,
        }),
      ).rejects.toThrow(/reachability\.runtimeVersion` in .* is "net8\.0"/)

      // sbt builds after Gradle and Maven.
      mockCascade(() => ({
        defaults: { manifest: { sbt: { reachability: { build: 'always' } } } },
      }))
      vi.mocked(generateManifestFacts).mockClear()
      await expect(
        generateRecursiveManifests({
          context: { workDir: newWorkDir() },
          cwd: outer,
          purlTypes: ['maven'],
          verbose: false,
        }),
      ).rejects.toThrow(/sbt\.reachability\.build` in .* is "always"/)
      expect(generateManifestFacts).not.toHaveBeenCalled()
    })

    it.for([
      {
        name: 'socket.json disables',
        manifest: {
          sbt: { disabled: true, reachability: { build: 'always' } },
        },
      },
      {
        name: 'generates pom files',
        manifest: {
          gradle: { facts: false, reachability: { build: 'always' } },
        },
      },
    ])('does not check the settings of a build $name', async ({ manifest }) => {
      mockCascade(() => ({ defaults: { manifest } }) as SocketJson)

      await expect(
        generateRecursiveManifests({
          context: { workDir: newWorkDir() },
          cwd: outer,
          purlTypes: ['maven'],
          verbose: false,
        }),
      ).resolves.toBeDefined()
    })
  })

  it('resolves an explicit null override back to the no-restriction default, not a literal null', async () => {
    mockCascade(dir =>
      dir === dualMarkerDir
        ? {
            defaults: {
              manifest: {
                maven: {
                  excludeConfigs: null,
                  javaHome: null,
                },
              },
            },
          }
        : {},
    )
    mockFacts(async ({ cwd }) => ({
      factsPath: path.join(cwd, '.socket.facts.json'),
      projects: [],
    }))

    await generateRecursiveManifests({
      cwd: monorepo,
      verbose: false,
    })

    const call = vi
      .mocked(generateManifestFacts)
      .mock.calls.find(
        ({ 0: opts }) =>
          opts.cwd === dualMarkerDir && opts.ecosystem === 'maven',
      )
    expect(call?.[0].excludeConfigs).toBe('')
    expect(call?.[0].javaHome).toBeUndefined()
  })

  it("honors a build root's own socket.json verbose and points hints at it", async () => {
    mockCascade(dir =>
      dir === dualMarkerDir
        ? { defaults: { manifest: { maven: { verbose: true } } } }
        : {},
    )
    mockFacts(async ({ cwd }) => ({
      factsPath: path.join(cwd, '.socket.facts.json'),
      projects: [],
    }))

    await generateRecursiveManifests({
      cwd: monorepo,
      hints: EXCLUDE_PATHS_HINTS,
      verbose: false,
    })

    const calls = vi
      .mocked(generateManifestFacts)
      .mock.calls.map(({ 0: opts }) => opts)
    const verboseByCall = new Map(
      calls.map(opts => [`${opts.ecosystem}:${relOf(opts.cwd)}`, opts.verbose]),
    )
    expect(verboseByCall.get('maven:dual-marker-dir')).toBe(true)
    expect(verboseByCall.get('gradle:dual-marker-dir')).toBe(false)
    const hints = calls.find(
      opts =>
        `${opts.ecosystem}:${relOf(opts.cwd)}` === 'maven:dual-marker-dir',
    )?.hints
    expect(hints?.flags.size).toBe(0)
    expect(hints?.excludePathsFlag).toBe('--exclude-paths')
    expect(path.resolve(hints?.socketJson ?? '')).toBe(
      path.join(dualMarkerDir, 'socket.json'),
    )
  })

  it.for(
    SOCKET_JSON_OVERRIDES.flatMap(option =>
      [true, false].flatMap(value => [
        {
          manifest: { maven: { [option]: !value } },
          name: 'tool defaults',
          option,
          value,
        },
        {
          manifest: { builds: { 'pom.xml': { [option]: !value } } },
          name: "a build's own entry",
          option,
          value,
        },
      ]),
    ),
  )(
    'lets an explicit $option ($value) override socket.json $name',
    async ({ manifest, option, value }) => {
      mockOwnSettings({ [dualMarkerDir]: { defaults: { manifest } } })
      mockFacts(async ({ cwd }) => ({
        factsPath: path.join(cwd, '.socket.facts.json'),
        projects: [],
      }))

      await generateRecursiveManifests({
        cwd: monorepo,
        [option]: value,
        verbose: false,
      })

      const calls = vi
        .mocked(generateManifestFacts)
        .mock.calls.map(({ 0: opts }) => opts)
      expect(calls.length).toBeGreaterThan(1)
      expect(calls.every(opts => opts[option] === value)).toBe(true)
    },
  )

  it('fails before running a build with a stored includeTooling opt-out', async () => {
    mockCascade(dir =>
      dir === dualMarkerDir
        ? { defaults: { manifest: { maven: { includeTooling: false } } } }
        : {},
    )
    mockFacts(async ({ cwd }) => ({
      factsPath: path.join(cwd, '.socket.facts.json'),
      projects: [],
    }))

    await expect(
      generateRecursiveManifests({ cwd: monorepo, verbose: false }),
    ).rejects.toThrow(
      `The socket.json settings of ${path.join(dualMarkerDir, 'pom.xml')}: \`includeTooling: false\` is no longer read`,
    )
    expect(
      vi
        .mocked(generateManifestFacts)
        .mock.calls.map(({ 0: o }) => `${o.ecosystem}:${relOf(o.cwd)}`),
    ).not.toContain('maven:dual-marker-dir')
  })

  it.for([
    {
      dir: dualMarkerDir,
      maven: { includeTooling: false, skipTooling: true },
      name: 'a skipTooling setting',
      skipTooling: undefined,
    },
    {
      dir: dualMarkerDir,
      maven: { includeTooling: false },
      name: '--skip-tooling',
      skipTooling: false,
    },
    {
      dir: dualMarkerDir,
      maven: { disabled: true, includeTooling: false },
      name: 'skipping the build',
      skipTooling: undefined,
    },
    {
      dir: path.join(reactor, 'moduleA'),
      maven: { includeTooling: false },
      name: 'the reactor building the module',
      skipTooling: undefined,
    },
  ])(
    'passes a stored includeTooling opt-out that $name decides',
    async ({ dir: optOutDir, maven, skipTooling }) => {
      mockCascade(dir =>
        dir === optOutDir ? { defaults: { manifest: { maven } } } : {},
      )
      mockFacts(async ({ cwd, ecosystem }) => ({
        factsPath: path.join(cwd, '.socket.facts.json'),
        projects:
          cwd === reactor && ecosystem === 'maven'
            ? [mavenProject(cwd, 'moduleA'), mavenProject(cwd, 'moduleB')]
            : [],
      }))

      await expect(
        generateRecursiveManifests({
          cwd: monorepo,
          skipTooling,
          verbose: false,
        }),
      ).resolves.toBeDefined()
    },
  )

  it.for(SOCKET_JSON_OVERRIDES)(
    "falls back to each build root's socket.json %s when not overridden",
    async option => {
      mockCascade(dir =>
        dir === dualMarkerDir
          ? { defaults: { manifest: { maven: { [option]: true } } } }
          : {},
      )
      mockFacts(async ({ cwd }) => ({
        factsPath: path.join(cwd, '.socket.facts.json'),
        projects: [],
      }))

      await generateRecursiveManifests({
        cwd: monorepo,
        verbose: false,
      })

      const valueByCall = new Map(
        vi
          .mocked(generateManifestFacts)
          .mock.calls.map(({ 0: opts }) => [
            `${opts.ecosystem}:${relOf(opts.cwd)}`,
            opts[option],
          ]),
      )
      expect(valueByCall.get('maven:dual-marker-dir')).toBe(true)
      expect(valueByCall.get('maven:reactor')).toBe(false)
    },
  )

  it('skips (with a warning) a resolved config that sets facts: false, never invoking the build tool', async () => {
    mockCascade(dir =>
      dir === dualMarkerDir
        ? { defaults: { manifest: { gradle: { facts: false } } } }
        : {},
    )
    mockFacts(async ({ cwd }) => ({
      factsPath: path.join(cwd, '.socket.facts.json'),
      projects: [],
    }))
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger)

    try {
      const outcomes = await generateRecursiveManifests({
        cwd: monorepo,
        verbose: false,
      })

      const warned = warnSpy.mock.calls.map(c => messageText(c[0])).join('\n')
      expect(warned).toMatch(/facts is false/)

      const byKey = new Map(
        outcomes.map(o => [`${o.ecosystem}:${relOf(o.dir)}`, o.status]),
      )
      expect(byKey.get('gradle:dual-marker-dir')).toBe('skippedDisabled')
      expect(
        vi
          .mocked(generateManifestFacts)
          .mock.calls.some(
            ({ 0: opts }) =>
              opts.cwd === dualMarkerDir && opts.ecosystem === 'gradle',
          ),
      ).toBe(false)
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('warns once per setting that disables build roots, not once per build root it skips', async () => {
    const independentSubmodule = path.join(
      reactor,
      'moduleB',
      'independent-submodule',
    )
    // Maven-only candidates nested under reactor; excludes the differently-
    // tooled reactor/moduleA/nested-gradle, which is its own gradle-ecosystem
    // candidate never marked disabled and correctly still walks from cwd.
    const nestedMavenDirs = new Set([
      path.join(reactor, 'moduleA'),
      path.join(reactor, 'moduleB'),
      independentSubmodule,
    ])
    mockCascade(dir =>
      dir === reactor || nestedMavenDirs.has(dir)
        ? { defaults: { manifest: { maven: { disabled: true } } } }
        : {},
    )
    mockFacts(async ({ cwd }) => ({
      factsPath: path.join(cwd, '.socket.facts.json'),
      projects: [],
    }))
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger)

    try {
      const outcomes = await generateRecursiveManifests({
        cwd: monorepo,
        verbose: false,
      })

      const byKey = new Map(
        outcomes.map(o => [`${o.ecosystem}:${relOf(o.dir)}`, o.status]),
      )
      expect(byKey.get('maven:reactor')).toBe('skippedDisabled')
      expect(byKey.get('maven:reactor/moduleB/independent-submodule')).toBe(
        'skippedDisabled',
      )
      expect(
        vi
          .mocked(generateManifestFacts)
          .mock.calls.some(
            ({ 0: opts }) =>
              opts.ecosystem === 'maven' &&
              opts.cwd.startsWith(reactor) &&
              opts.cwd !== independentSubmodule,
          ),
      ).toBe(false)
      // Four maven candidates end up skippedDisabled (reactor + moduleA +
      // moduleB + independent-submodule), but only the root cause should
      // warn - otherwise a big disabled reactor spams one line per pom.
      expect(warnSpy).toHaveBeenCalledTimes(1)
      expect(messageText(warnSpy.mock.calls[0]?.[0])).toMatch(
        /sets defaults\.manifest\.maven\.disabled/,
      )
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('still honors a nested override that re-enables a build root under an otherwise-disabled ancestor', async () => {
    const independentSubmodule = path.join(
      reactor,
      'moduleB',
      'independent-submodule',
    )
    mockCascade(dir => {
      if (dir === reactor) {
        return { defaults: { manifest: { maven: { disabled: true } } } }
      }
      if (dir === independentSubmodule) {
        // Its own socket.json explicitly clears the inherited disable.
        return { defaults: { manifest: { maven: { disabled: false } } } }
      }
      return {}
    })
    mockFacts(async ({ cwd }) => ({
      factsPath: path.join(cwd, '.socket.facts.json'),
      projects: [],
    }))
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger)

    try {
      const outcomes = await generateRecursiveManifests({
        cwd: monorepo,
        verbose: false,
      })

      const byKey = new Map(
        outcomes.map(o => [`${o.ecosystem}:${relOf(o.dir)}`, o.status]),
      )
      expect(byKey.get('maven:reactor')).toBe('skippedDisabled')
      expect(byKey.get('maven:reactor/moduleB/independent-submodule')).toBe(
        'generated',
      )
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('still discovers a build root when the root socket.json disables its whole ecosystem, so a nested override can re-enable it', async () => {
    vi.mocked(readOrDefaultSocketJson).mockReturnValue({
      defaults: { manifest: { maven: { disabled: true } } },
    } as SocketJson)
    mockCascade(dir => ({
      defaults: { manifest: { maven: { disabled: dir !== reactor } } },
    }))
    mockFacts(async ({ cwd }) => ({
      factsPath: path.join(cwd, '.socket.facts.json'),
      projects: [],
    }))
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger)

    try {
      const outcomes = await generateRecursiveManifests({
        cwd: monorepo,
        verbose: false,
      })

      const byKey = new Map(
        outcomes.map(o => [`${o.ecosystem}:${relOf(o.dir)}`, o.status]),
      )
      // Root-disabled maven is still scanned for at all (not dropped
      // entirely), so the nested override is actually found and generated.
      expect(byKey.get('maven:reactor')).toBe('generated')
      expect(byKey.get('maven:dual-marker-dir')).toBe('skippedDisabled')
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('skips (with a warning) a resolved config that sets a cascaded disabled: true', async () => {
    mockCascade(dir =>
      dir === reactor
        ? { defaults: { manifest: { maven: { disabled: true } } } }
        : {},
    )
    mockFacts(async ({ cwd }) => ({
      factsPath: path.join(cwd, '.socket.facts.json'),
      projects: [],
    }))
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger)

    try {
      const outcomes = await generateRecursiveManifests({
        cwd: monorepo,
        verbose: false,
      })

      const warned = warnSpy.mock.calls.map(c => messageText(c[0])).join('\n')
      expect(warned).toMatch(/sets defaults\.manifest\.maven\.disabled/)

      const byKey = new Map(
        outcomes.map(o => [`${o.ecosystem}:${relOf(o.dir)}`, o.status]),
      )
      expect(byKey.get('maven:reactor')).toBe('skippedDisabled')
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('reads the socket.json files above a symlinked scan directory, through its real path', async () => {
    const actual = await vi.importActual<
      typeof import('../../../../../src/utils/socket-json.mts')
    >('../../../../../src/utils/socket-json.mts')
    vi.mocked(readOrDefaultSocketJson).mockImplementation(
      actual.readOrDefaultSocketJson,
    )
    vi.mocked(readSocketJsonChain).mockImplementation(
      actual.readSocketJsonChain,
    )

    const outer = await fs.realpath(
      await fs.mkdtemp(path.join(tmpdir(), 'symlink-cascade-')),
    )
    const realCwd = path.join(outer, 'real-cwd')
    const cwdLink = path.join(outer, 'cwd-link')
    const project = path.join(realCwd, 'project')
    try {
      await fs.mkdir(project, { recursive: true })
      await fs.writeFile(path.join(project, 'pom.xml'), '<project/>')
      await fs.writeFile(
        path.join(outer, 'socket.json'),
        JSON.stringify({
          version: 1,
          defaults: { manifest: { maven: { bin: 'ABOVE-BIN' } } },
        }),
      )
      await fs.symlink(realCwd, cwdLink)
      mockFacts(async ({ cwd }) => ({
        factsPath: path.join(cwd, '.socket.facts.json'),
        projects: [],
      }))

      await generateRecursiveManifests({ cwd: cwdLink, verbose: false })

      expect(
        vi
          .mocked(generateManifestFacts)
          .mock.calls.map(({ 0: opts }) => opts.bin),
      ).toEqual(['ABOVE-BIN'])
    } finally {
      await fs.rm(outer, { recursive: true, force: true })
    }
  })

  it('threads the work dir through to every build root, not just the first', async () => {
    mockFacts(async ({ cwd }) => ({
      factsPath: path.join(cwd, '.socket.facts.json'),
      projects: [],
    }))

    const context = { orgSlug: 'acme', workDir: newWorkDir() }
    await generateRecursiveManifests({ context, cwd: monorepo, verbose: false })

    expect(vi.mocked(generateManifestFacts).mock.calls.length).toBeGreaterThan(
      1,
    )
    for (const [opts] of vi.mocked(generateManifestFacts).mock.calls) {
      expect(opts.context).toEqual(context)
    }
  })

  it('runs every POM in a directory as its own build', async () => {
    mockFacts(async ({ cwd, entryFile }) => ({
      factsPath: path.join(cwd, `${entryFile}.socket.facts.json`),
      projects: [],
    }))

    const outcomes = await generateRecursiveManifests({
      cwd: pomNames,
      verbose: false,
    })

    const calls = vi
      .mocked(generateManifestFacts)
      .mock.calls.map(({ 0: opts }) => [
        path.relative(pomNames, opts.cwd).replaceAll('\\', '/'),
        opts.entryFile,
      ])
    expect(calls).toEqual([
      ['', 'app-dev.pom.xml'],
      ['', 'pom.xml'],
      ['bare', 'pom'],
      ['upper', 'POM.XML'],
      ['vendored', 'lib-1.0.pom'],
    ])
    expect(outcomes.every(o => o.status === 'generated')).toBe(true)
  })

  it.for([
    { continueOnResolutionErrors: false, earlier: 'generated' },
    { continueOnResolutionErrors: true, earlier: 'aborted' },
  ] as const)(
    'holds back a build that ran before a failure in its directory only when going on past it: $continueOnResolutionErrors',
    async ({ continueOnResolutionErrors, earlier }) => {
      mockFacts(async ({ cwd, entryFile }) => {
        if (cwd === pomNames && entryFile === 'pom.xml') {
          process.exitCode = 1
          return { failure: reactorFailure('unreported') }
        }
        return {
          factsPath: path.join(cwd, `${entryFile}.socket.facts.json`),
          projects: [],
        }
      })
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger)

      try {
        const outcomes = await generateRecursiveManifests({
          context: { continueOnResolutionErrors },
          cwd: pomNames,
          verbose: false,
        })

        const outcomeOf = (rel: string) =>
          outcomes.find(o => buildRootPath(o) === path.join(pomNames, rel))
        expect(outcomeOf('app-dev.pom.xml')?.status).toBe(earlier)
        expect(outcomeOf('pom.xml')?.status).toBe('failed')
      } finally {
        warnSpy.mockRestore()
      }
    },
  )

  it('names every failed build that holds a build back', async () => {
    const bare = mavenProject(pomNames, 'bare', 'pom')
    mockFacts(async ({ cwd, entryFile }) => {
      if (
        cwd === pomNames &&
        (entryFile === 'app-dev.pom.xml' || entryFile === 'pom.xml')
      ) {
        process.exitCode = 1
        return {
          failure: reactorFailure([
            {
              ...mavenProject(pomNames, '.', entryFile),
              modules: 'known',
            },
            { ...bare, modules: 'known' },
          ]),
        }
      }
      return {
        factsPath: path.join(cwd, `${entryFile}.socket.facts.json`),
        projects: [],
      }
    })
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger)

    try {
      const outcomes = await generateRecursiveManifests({
        context: { continueOnResolutionErrors: true },
        cwd: pomNames,
        verbose: false,
      })

      const failedPoms = ['app-dev.pom.xml', 'pom.xml'].map(file =>
        path.join(pomNames, file),
      )
      expect(
        outcomes.find(
          o => buildRootPath(o) === path.join(pomNames, 'bare/pom'),
        ),
      ).toMatchObject({ abortedBy: failedPoms, status: 'aborted' })
      for (const failedPom of failedPoms) {
        expect(
          warnSpy.mock.calls.some(
            c =>
              String(c[0]).startsWith(`Leaving out ${failedPom} (maven)`) &&
              String(c[0]).includes(path.join(pomNames, 'bare/pom')),
          ),
        ).toBe(true)
      }
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('covers a POM by file, so a sibling POM in the same directory still runs', async () => {
    mockFacts(async ({ cwd, entryFile }) => ({
      factsPath: path.join(cwd, `${entryFile}.socket.facts.json`),
      projects:
        cwd === pomNames && entryFile === 'pom.xml'
          ? [mavenProject(cwd, 'bare', 'pom')]
          : [],
    }))

    const outcomes = await generateRecursiveManifests({
      cwd: pomNames,
      verbose: false,
    })

    const statusOf = (rel: string) =>
      outcomes.find(o => buildRootPath(o) === path.join(pomNames, rel))?.status
    expect(statusOf('pom.xml')).toBe('generated')
    expect(statusOf('app-dev.pom.xml')).toBe('generated')
    expect(statusOf('bare/pom')).toBe('skippedCovered')
  })

  it('drops both earlier runs when a later Maven build loads both projects', async () => {
    const root = await fs.realpath(
      await fs.mkdtemp(path.join(tmpdir(), 'maven-build-coverage-')),
    )
    const modules = ['a', 'b', 'combined']
    try {
      await Promise.all(
        modules.map(async name => {
          const dir = path.join(root, name)
          await fs.mkdir(dir)
          await fs.writeFile(path.join(dir, 'pom.xml'), '<project/>')
        }),
      )
      mockFacts(async ({ cwd }) => {
        const name = path.basename(cwd)
        return {
          factsPath: path.join(cwd, 'maven.socket.facts.json'),
          projects: (name === 'combined' ? modules : [name]).map(part =>
            mavenProject(root, part),
          ),
        }
      })

      const outcomes = await generateRecursiveManifests({
        cwd: root,
        verbose: false,
      })

      expect(
        vi
          .mocked(generateManifestFacts)
          .mock.calls.map(([options]) => path.basename(options.cwd)),
      ).toEqual(modules)
      expect(
        outcomes.map(outcome => [path.basename(outcome.dir), outcome.status]),
      ).toEqual([
        ['a', 'skippedCovered'],
        ['b', 'skippedCovered'],
        ['combined', 'generated'],
      ])
    } finally {
      await fs.rm(root, { force: true, recursive: true })
    }
  })

  it('resolves settings once per directory and passes mavenOpts as written', async () => {
    mockCascade(() => ({
      defaults: {
        manifest: {
          maven: {
            mavenOpts:
              '--file other.xml -P ci -fae -fother.xml -fail-fast -file=x.xml',
          },
        },
      },
    }))
    vi.mocked(readSocketJsonChain).mockClear()
    mockFacts(async ({ cwd, entryFile }) => ({
      factsPath: path.join(cwd, `${entryFile}.socket.facts.json`),
      projects: [],
    }))
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger)

    try {
      await generateRecursiveManifests({ cwd: pomNames, verbose: false })

      const cascadeDirs = vi
        .mocked(readSocketJsonChain)
        .mock.calls.map(({ 0: dir }) => dir)
      expect(cascadeDirs.length).toBeGreaterThan(0)
      expect(cascadeDirs).toEqual([...new Set(cascadeDirs)])
      expect(
        warnSpy.mock.calls.filter(c => messageText(c[0]).includes('--file')),
      ).toHaveLength(0)
      expect(
        vi
          .mocked(generateManifestFacts)
          .mock.calls.map(({ 0: o }) => o.buildOpts),
      ).toEqual(
        vi
          .mocked(generateManifestFacts)
          .mock.calls.map(() => [
            '--file',
            'other.xml',
            '-P',
            'ci',
            '-fae',
            '-fother.xml',
            '-fail-fast',
            '-file=x.xml',
          ]),
      )
    } finally {
      warnSpy.mockRestore()
    }
  })

  describe('with a Gradle build nested in another that includes its directory', () => {
    let outer = ''

    beforeEach(async () => {
      outer = await fs.realpath(
        await fs.mkdtemp(path.join(tmpdir(), 'nested-gradle-build-')),
      )
      for (const file of [
        'settings.gradle',
        'build.gradle',
        'sub/settings.gradle',
        'sub/build.gradle',
        'sub/a/build.gradle',
      ]) {
        // eslint-disable-next-line no-await-in-loop
        await fs.mkdir(path.dirname(path.join(outer, file)), {
          recursive: true,
        })
        // eslint-disable-next-line no-await-in-loop
        await fs.writeFile(path.join(outer, file), '')
      }
    })
    afterEach(async () => {
      await fs.rm(outer, { recursive: true, force: true })
    })

    it.for([
      // sub's own settings include `a`, which the outer build does not load.
      [['.', 'a'], 'generated'],
      // Everything sub loads, the outer build loads too.
      [['.'], 'skippedCovered'],
    ] as const)(
      'runs the nested build and keeps it only when it loads more (%j)',
      async ({ 0: subProjects, 1: subStatus }) => {
        const sub = path.join(outer, 'sub')
        mockFacts(async ({ cwd }) =>
          cwd === outer
            ? gradleFacts(cwd, [
                '.',
                'sub',
                ...(subProjects.length > 1 ? [] : ['sub/a']),
              ])
            : gradleFacts(cwd, [...subProjects]),
        )

        const outcomes = await generateRecursiveManifests({
          cwd: outer,
          purlTypes: ['maven'],
          verbose: false,
        })

        const byDir = new Map(
          outcomes
            .filter(o => o.ecosystem === 'gradle')
            .map(o => [relativePosixPath(outer, o.dir), o.status]),
        )
        expect(byDir.get('.')).toBe('generated')
        expect(byDir.get('sub')).toBe(subStatus)
        expect(byDir.get('sub/a')).toBe('skippedCovered')
        expect(
          vi
            .mocked(generateManifestFacts)
            .mock.calls.map(({ 0: o }) => relativePosixPath(outer, o.cwd)),
        ).toEqual(['.', 'sub'])
      },
    )

    it('ignores the failure of a nested build of its own when the build that includes its directory succeeds', async () => {
      mockFacts(async ({ cwd }) => {
        if (cwd === path.join(outer, 'sub')) {
          process.exitCode = 1
          return null
        }
        return gradleFacts(cwd, ['.', 'sub', 'sub/a'])
      })
      vi.spyOn(logger, 'info').mockImplementation(() => logger)

      const outcomes = await generateRecursiveManifests({
        cwd: outer,
        purlTypes: ['maven'],
        verbose: false,
      })

      expect(
        outcomes.find(o => o.dir === path.join(outer, 'sub'))?.status,
      ).toBe('skippedCovered')
      expect(outcomes.some(o => o.status === 'failed')).toBe(false)
      expect(process.exitCode).toBeUndefined()
    })

    it.for([
      // `a` is a project of sub: skipped with what sub loads.
      [['.', 'a'], 'and its 1 module'],
      // `a` isn't: Gradle can only run it through sub, which is skipped.
      [['.'], ''],
    ] as const)(
      'skips a skipped settings build and the Gradle directories beneath it that belong to it (%j)',
      async ({ 0: subProjects, 1: modules }) => {
        const sub = path.join(outer, 'sub')
        mockOwnSettings({
          [sub]: {
            defaults: {
              manifest: { builds: { 'settings.gradle': { disabled: true } } },
            },
          },
          // Settings of a build skipped with sub are never read.
          [path.join(sub, 'a')]: {
            defaults: { manifest: { gradle: { includeTooling: false } } },
          },
        })
        vi.mocked(listBuildProjects).mockResolvedValue(
          gradleFacts(sub, [...subProjects]).projects,
        )
        mockFacts(async ({ cwd }) => gradleFacts(cwd, ['.']))
        const warnSpy = vi
          .spyOn(logger, 'warn')
          .mockImplementation(() => logger)

        try {
          const outcomes = await generateRecursiveManifests({
            cwd: outer,
            purlTypes: ['maven'],
            verbose: false,
          })

          const byDir = new Map(
            outcomes.map(o => [relativePosixPath(outer, o.dir), o.status]),
          )
          expect(byDir.get('sub')).toBe('skippedDisabled')
          expect(byDir.get('sub/a')).toBe('skippedDisabled')
          expect(
            vi
              .mocked(generateManifestFacts)
              .mock.calls.map(({ 0: o }) => relativePosixPath(outer, o.cwd)),
          ).toEqual(['.'])
          expect(warnSpy.mock.calls.map(c => messageText(c[0]))).toEqual([
            expect.stringMatching(
              new RegExp(
                `^Skipping \\S*sub${modules ? ` ${modules}` : ''}: \\S*sub/socket\\.json sets defaults\\.manifest\\.builds\\["settings\\.gradle"\\]\\.disabled\\.$`,
              ),
            ),
          ])
        } finally {
          warnSpy.mockRestore()
        }
      },
    )
  })

  it('configures each POM of a directory through its own builds entry', async () => {
    mockOwnSettings({
      [pomNames]: {
        defaults: {
          manifest: {
            maven: { mavenOpts: '-B' },
            builds: { 'app-dev.pom.xml': { mavenOpts: '-Pdev' } },
          },
        },
      },
    })
    mockFacts(async ({ cwd, entryFile }) => ({
      factsPath: path.join(cwd, `${entryFile}.socket.facts.json`),
      projects: [],
    }))

    await generateRecursiveManifests({ cwd: pomNames, verbose: false })

    const optsByRoot = new Map(
      vi
        .mocked(generateManifestFacts)
        .mock.calls.map(({ 0: o }) => [
          path.relative(pomNames, path.join(o.cwd, o.entryFile ?? '')),
          o.buildOpts,
        ]),
    )
    expect(optsByRoot.get('app-dev.pom.xml')).toEqual(['-Pdev'])
    expect(optsByRoot.get('pom.xml')).toEqual(['-B'])
  })

  it('warns that a builds entry naming a member of another build does not apply', async () => {
    mockOwnSettings({
      [path.join(reactor, 'moduleA')]: {
        defaults: {
          manifest: { builds: { 'pom.xml': { mavenOpts: '-Pa' } } },
        },
      },
    })
    mockFacts(async ({ cwd, ecosystem }) => ({
      factsPath: path.join(cwd, '.socket.facts.json'),
      projects:
        cwd === reactor && ecosystem === 'maven'
          ? [mavenProject(cwd, 'moduleA')]
          : [],
    }))
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger)

    try {
      const outcomes = await generateRecursiveManifests({
        cwd: monorepo,
        verbose: false,
      })

      expect(
        outcomes.find(
          o => o.ecosystem === 'maven' && relOf(o.dir) === 'reactor/moduleA',
        )?.status,
      ).toBe('skippedCovered')
      const warned = warnSpy.mock.calls.map(c => messageText(c[0]))
      expect(
        warned.filter(w => w.includes('defaults.manifest.builds["pom.xml"]')),
      ).toEqual([
        expect.stringMatching(
          /in \S*reactor\/moduleA\/socket\.json does not apply: \S*reactor\/pom\.xml builds \S*reactor\/moduleA\/pom\.xml with its own settings\.$/,
        ),
      ])
    } finally {
      warnSpy.mockRestore()
    }
  })

  describe('with a Maven build skipped by its own entry', () => {
    let outer = ''
    const pom = (rel: string) => path.join(outer, rel, 'pom.xml')

    beforeEach(async () => {
      outer = await fs.realpath(
        await fs.mkdtemp(path.join(tmpdir(), 'skipped-reactor-')),
      )
      for (const rel of ['aaa-module', 'legacy', 'legacy/old', 'legacy/tool']) {
        // eslint-disable-next-line no-await-in-loop
        await fs.mkdir(path.join(outer, rel), { recursive: true })
        // eslint-disable-next-line no-await-in-loop
        await fs.writeFile(pom(rel), '<project/>')
      }
      await fs.writeFile(
        path.join(outer, 'legacy/legacy-keep.pom.xml'),
        '<project/>',
      )
      mockOwnSettings({
        [path.join(outer, 'legacy')]: {
          defaults: {
            manifest: { builds: { 'pom.xml': { disabled: true } } },
          },
        },
      })
      mockFacts(async ({ context, cwd, entryFile }) => ({
        ...(await writeIntoWorkDir(
          context!.workDir!,
          `${cwd}/${entryFile}`,
          path.join(cwd, `${entryFile}.socket.facts.json`),
          'generated',
        )),
        projects: [mavenProject(cwd, '.', entryFile ?? 'pom.xml')],
      }))
    })
    afterEach(async () => {
      await fs.rm(outer, { recursive: true, force: true })
    })

    it('loads it without resolving, and skips what it loads with it, wherever that is', async () => {
      vi.mocked(listBuildProjects).mockResolvedValue(
        ['.', 'old', '../aaa-module'].map(dir =>
          mavenProject(path.join(outer, 'legacy'), dir),
        ),
      )
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger)

      try {
        const outcomes = await generateRecursiveManifests({
          cwd: outer,
          verbose: false,
        })

        const byRoot = new Map(
          outcomes.map(o => [
            relativePosixPath(outer, buildRootPath(o)),
            o.status,
          ]),
        )
        expect(Object.fromEntries(byRoot)).toEqual({
          'aaa-module/pom.xml': 'skippedDisabled',
          'legacy/legacy-keep.pom.xml': 'generated',
          'legacy/pom.xml': 'skippedDisabled',
          'legacy/old/pom.xml': 'skippedDisabled',
          'legacy/tool/pom.xml': 'generated',
        })
        // aaa-module sorts first, so it ran before legacy was loaded.
        expect(
          existsSync(path.join(outer, 'aaa-module/pom.xml.socket.facts.json')),
        ).toBe(false)
        expect(listBuildProjects).toHaveBeenCalledWith(
          expect.objectContaining({
            cwd: path.join(outer, 'legacy'),
            entryFile: 'pom.xml',
          }),
        )
        expect(warnSpy.mock.calls.map(c => messageText(c[0]))).toEqual([
          expect.stringMatching(
            /^Skipping \S*legacy\/pom\.xml and its 2 modules: \S*legacy\/socket\.json sets defaults\.manifest\.builds\["pom\.xml"\]\.disabled\.$/,
          ),
        ])
      } finally {
        warnSpy.mockRestore()
      }
    })

    it('loads it with the Coana, org and hints its build would run with', async () => {
      vi.mocked(listBuildProjects).mockResolvedValue([
        mavenProject(path.join(outer, 'legacy'), '.'),
      ])
      const context = { coanaVersion: '1.2.3', orgSlug: 'acme' }
      vi.spyOn(logger, 'warn').mockImplementation(() => logger)

      await generateRecursiveManifests({
        context,
        cwd: outer,
        hints: {
          excludePathsFlag: '--exclude-paths',
          flags: new Set(['verbose']),
        },
        verbose: false,
      })

      expect(listBuildProjects).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining(context),
          cwd: path.join(outer, 'legacy'),
          entryFile: 'pom.xml',
          hints: {
            excludePathsFlag: '--exclude-paths',
            flags: new Set(['verbose']),
            setupCommand: 'socket manifest setup --dynamic-sbom-inference',
            socketJson: expect.stringMatching(/legacy[\\/]socket\.json$/),
          },
        }),
      )
    })

    it('reports a skipped build that another build includes as part of that build, warning that the skip does not apply', async () => {
      await fs.mkdir(path.join(outer, 'zzz-reactor'), { recursive: true })
      await fs.writeFile(pom('zzz-reactor'), '<project/>')
      vi.mocked(listBuildProjects).mockResolvedValue([
        mavenProject(path.join(outer, 'legacy'), '.'),
      ])
      mockFacts(async ({ cwd, entryFile }) => ({
        factsPath: path.join(cwd, `${entryFile}.socket.facts.json`),
        projects:
          cwd === path.join(outer, 'zzz-reactor')
            ? [mavenProject(cwd, '.'), mavenProject(cwd, '../legacy')]
            : [mavenProject(cwd, '.', entryFile ?? 'pom.xml')],
      }))
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger)

      try {
        const outcomes = await generateRecursiveManifests({
          cwd: outer,
          verbose: false,
        })

        expect(
          outcomes.find(
            o =>
              o.dir === path.join(outer, 'legacy') && o.entryFile === 'pom.xml',
          )?.status,
        ).toBe('skippedCovered')
        const warned = warnSpy.mock.calls.map(c => messageText(c[0]))
        expect(warned.some(w => w.startsWith('Skipping'))).toBe(false)
        expect(warned).toContainEqual(
          expect.stringMatching(
            /does not apply: \S*zzz-reactor\/pom\.xml builds \S*legacy\/pom\.xml/,
          ),
        )
      } finally {
        warnSpy.mockRestore()
      }
    })

    it.for<{
      blame: ResolutionFailure['blame']
      continueOnResolutionErrors: boolean
      skipped: boolean
    }>([
      { blame: 'other', continueOnResolutionErrors: false, skipped: false },
      { blame: 'project', continueOnResolutionErrors: true, skipped: true },
      { blame: 'other', continueOnResolutionErrors: true, skipped: false },
    ])(
      'fails, without building what lies beneath it, when it cannot be loaded (blaming $blame, continuing on resolution errors: $continueOnResolutionErrors)',
      async ({ blame, continueOnResolutionErrors, skipped }) => {
        const legacy = path.join(outer, 'legacy')
        vi.mocked(listBuildProjects).mockImplementation(async () => {
          process.exitCode = 1
          return unlistable(
            blame === 'project'
              ? reactorFailure([
                  { ...mavenProject(legacy, '.'), modules: 'unknown' },
                ])
              : undefined,
          )
        })
        const failSpy = vi
          .spyOn(logger, 'fail')
          .mockImplementation(() => logger)
        const warnSpy = vi
          .spyOn(logger, 'warn')
          .mockImplementation(() => logger)

        try {
          const outcomes = await generateRecursiveManifests({
            context: { continueOnResolutionErrors },
            cwd: outer,
            verbose: false,
          })

          const byRoot = new Map(
            outcomes.map(o => [relativePosixPath(outer, buildRootPath(o)), o]),
          )
          expect(byRoot.get('legacy/pom.xml')).toMatchObject({
            blame,
            skipped,
            status: 'failed',
          })
          expect(byRoot.get('legacy/old/pom.xml')?.status).toBe('aborted')
          expect(byRoot.get('aaa-module/pom.xml')?.status).toBe('generated')
          expect(messageText(failSpy.mock.calls.at(-1)?.[0])).toMatch(
            /^Could not load \S*legacy\/pom\.xml .* with `socket manifest setup --dynamic-sbom-inference`\.$/,
          )
          expect(process.exitCode).toBe(skipped ? undefined : 1)
        } finally {
          failSpy.mockRestore()
          warnSpy.mockRestore()
        }
      },
    )
  })

  it('reports a build a kept build covers as part of it, even when a skipped build loads it too or its own entry skips it', async () => {
    const outer = await fs.realpath(
      await fs.mkdtemp(path.join(tmpdir(), 'covered-solution-')),
    )
    const at = (rel: string) => path.join(outer, rel)
    const projectRecord = (buildRoot: string, file: string) =>
      socketFactsProject(buildRoot, path.dirname(file), [path.basename(file)])
    const members: Record<string, string[]> = {
      'App.sln': [at('p/a/A.csproj')],
      'R.sln': [at('p/a/A.csproj'), at('p/c/C.csproj')],
      'Skip.sln': [at('p/a/A.csproj'), at('gone/Gone.csproj')],
      'Y.sln': [at('p/a/A.csproj')],
    }
    try {
      for (const rel of [
        'p/a/A.csproj',
        'p/c/C.csproj',
        'r/R.sln',
        'skip/Skip.sln',
        'y/Y.sln',
        'z/App.sln',
      ]) {
        // eslint-disable-next-line no-await-in-loop
        await fs.mkdir(path.dirname(at(rel)), { recursive: true })
        // eslint-disable-next-line no-await-in-loop
        await fs.writeFile(at(rel), '')
      }
      mockOwnSettings({
        [at('skip')]: {
          defaults: {
            manifest: { builds: { 'Skip.sln': { disabled: true } } },
          },
        },
        [at('y')]: {
          defaults: { manifest: { builds: { 'Y.sln': { disabled: true } } } },
        },
      })
      vi.mocked(listDotnetSolutionMembers).mockImplementation(
        async ({ entryFile }) => members[entryFile ?? ''],
      )
      vi.mocked(listBuildProjects).mockResolvedValue([
        projectRecord(at('skip'), '../p/a/A.csproj'),
      ])
      mockFacts(async ({ cwd, entryFile }) => ({
        factsPath: path.join(cwd, `${entryFile}.socket.facts.json`),
        projects:
          entryFile === 'R.sln'
            ? [
                projectRecord(cwd, '../p/a/A.csproj'),
                projectRecord(cwd, '../p/c/C.csproj'),
              ]
            : [projectRecord(cwd, entryFile ?? '')],
      }))
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger)

      const outcomes = await generateRecursiveManifests({
        cwd: outer,
        purlTypes: ['nuget'],
        verbose: false,
      })

      expect(
        Object.fromEntries(
          outcomes.map(o => [
            relativePosixPath(outer, buildRootPath(o)),
            o.status,
          ]),
        ),
      ).toEqual({
        'p/a/A.csproj': 'skippedCovered',
        'p/c/C.csproj': 'skippedCovered',
        'r/R.sln': 'generated',
        'skip/Skip.sln': 'skippedDisabled',
        'y/Y.sln': 'skippedCovered',
        'z/App.sln': 'skippedCovered',
      })
      expect(warnSpy.mock.calls.map(c => messageText(c[0]))).toContainEqual(
        expect.stringMatching(
          /^defaults\.manifest\.builds\["Y\.sln"\] in \S*y\/socket\.json does not apply: \S*r\/R\.sln builds \S*y\/Y\.sln with its own settings\.$/,
        ),
      )
    } finally {
      vi.mocked(listDotnetSolutionMembers).mockImplementation(
        async () => undefined,
      )
      await fs.rm(outer, { recursive: true, force: true })
    }
  })
})

describe('buildUncoveredRoot', () => {
  it('records membership from a generated build result', async () => {
    const root = { dir: path.join(monorepo, 'reactor') }
    const config = {
      bin: 'mvn',
      buildOpts: [],
      excludeConfigs: '',
      ignoreUnresolved: false,
      includeConfigs: '',
      skipTooling: false,
      javaHome: undefined,
      skipReason: undefined,
      verbose: false,
    }
    const covered = { dirs: new Set<string>(), files: new Set<string>() }
    const project = mavenProject(monorepo, 'reactor/moduleA')
    const factsPath = path.join(root.dir, 'maven.socket.facts.json')
    vi.mocked(runManifestFacts).mockResolvedValueOnce({
      factsPath,
      projects: [project],
      targetPath: factsPath,
    })
    await expect(
      buildUncoveredRoot({
        config,
        covered,
        cwd: monorepo,
        ecosystem: 'maven',
        root,
      }),
    ).resolves.toMatchObject({
      factsPath: path.join(root.dir, 'maven.socket.facts.json'),
    })
    expect(covered.dirs).toEqual(new Set([project.dir]))

    expect(runManifestFacts).toHaveBeenCalledTimes(1)
  })

  it('skips a Maven build whose POM is already covered', async () => {
    const root = { dir: path.join(monorepo, 'reactor'), entryFile: 'pom.xml' }
    const covered = {
      dirs: new Set<string>(),
      files: new Set([path.join(root.dir, root.entryFile)]),
    }
    const config = resolveEcosystemConfig('maven', monorepo, {})
    const priorCalls = vi.mocked(runManifestFacts).mock.calls.length

    await expect(
      buildUncoveredRoot({ config, covered, ecosystem: 'maven', root }),
    ).resolves.toBe('covered')
    expect(runManifestFacts).toHaveBeenCalledTimes(priorCalls)
  })

  it('returns an empty build result without changing existing coverage', async () => {
    const root = { dir: path.join(monorepo, 'standalone-gradle') }
    const config = {
      bin: 'gradle',
      buildOpts: [],
      excludeConfigs: '',
      ignoreUnresolved: false,
      includeConfigs: '',
      skipTooling: false,
      javaHome: undefined,
      skipReason: undefined,
      verbose: false,
    }
    const covered = { dirs: new Set<string>(), files: new Set<string>() }
    vi.mocked(runManifestFacts).mockResolvedValueOnce(undefined)

    await expect(
      buildUncoveredRoot({
        config,
        covered,
        ecosystem: 'gradle',
        root,
      }),
    ).resolves.toBeUndefined()
    expect(covered.dirs).toEqual(new Set())
  })
})

describe('resolveEcosystemConfig', () => {
  it.for(
    (['dotnet', 'gradle', 'maven', 'sbt'] as const).flatMap(ecosystem =>
      (['ignoreUnresolved', 'skipTooling', 'verbose'] as const).flatMap(
        option =>
          [
            { expected: true, value: 'true' },
            { expected: false, value: 'false' },
            { expected: true, value: true },
            { expected: false, value: false },
          ].map(row => ({ ...row, ecosystem, option })),
      ),
    ),
  )(
    'reads $ecosystem $option $value as $expected',
    ({ ecosystem, expected, option, value }) => {
      const sockJson = {
        defaults: { manifest: { [ecosystem]: { [option]: value } } },
      } as unknown as SocketJson

      expect(
        resolveEcosystemConfig(ecosystem, monorepo, sockJson)[option],
      ).toBe(expected)
    },
  )
})
