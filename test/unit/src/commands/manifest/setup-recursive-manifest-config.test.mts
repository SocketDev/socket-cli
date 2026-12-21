import { existsSync, promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock(
  '../../../../../src/commands/manifest/discover-manifest-roots.mts',
  async importOriginal => {
    const actual =
      await importOriginal<
        typeof import('../../../../../src/commands/manifest/discover-manifest-roots.mts')
      >()
    return {
      ...actual,
      findBuildToolCandidates: vi.fn(actual.findBuildToolCandidates),
    }
  },
)
vi.mock(
  '../../../../../src/commands/manifest/run-manifest-facts.mts',
  async importOriginal => ({
    ...(await importOriginal<
      typeof import('../../../../../src/commands/manifest/run-manifest-facts.mts')
    >()),
    listBuildProjects: vi.fn(),
  }),
)
vi.mock('../../../../../src/utils/prompts.mts', () => ({
  input: vi.fn(),
  select: vi.fn(),
}))
vi.mock(
  '../../../../../src/commands/manifest/setup-manifest-config.mts',
  () => ({
    setupDotnet: vi.fn(),
    setupGradle: vi.fn(),
    setupMaven: vi.fn(),
    setupReachability: vi.fn(),
    setupSbt: vi.fn(),
  }),
)

import {
  createBuildRootSettingsResolver,
  rejectIncludeToolingOptOut,
} from '../../../../../src/commands/manifest/build-root-config.mts'
import { findBuildToolCandidates } from '../../../../../src/commands/manifest/discover-manifest-roots.mts'
import { listBuildProjects } from '../../../../../src/commands/manifest/run-manifest-facts.mts'
import {
  setupDotnet,
  setupGradle,
  setupMaven,
  setupReachability,
  setupSbt,
} from '../../../../../src/commands/manifest/setup-manifest-config.mts'
import {
  discoverBuildRoots,
  scanBuildRoots,
  setupRecursiveManifestConfig,
} from '../../../../../src/commands/manifest/setup-recursive-manifest-config.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import { input, select } from '../../../../../src/utils/prompts.mts'
import * as socketJson from '../../../../../src/utils/socket-json.mts'
import {
  BUILD_QUESTION,
  JDK_QUESTION,
  answerPrompts,
} from '../../../../setup-prompts.mts'
import { mavenProject, unlistable } from '../../../../socket-facts-projects.mts'

import type { BuildRoot } from '../../../../../src/commands/manifest/discover-manifest-roots.mts'
import type { SocketJson } from '../../../../../src/utils/socket-json.mts'

function dirRoots(...dirs: string[]): BuildRoot[] {
  return dirs.map(dir => ({ dir }))
}

function mavenRoots(...dirs: string[]): BuildRoot[] {
  return dirs.map(dir => ({ dir, entryFile: 'pom.xml' }))
}

describe('scanBuildRoots', () => {
  it('runs the unfiltered and excludePaths-filtered walks once each and returns both', async () => {
    const cwd = path.resolve('/repo')
    const unfiltered = new Map([
      ['gradle', dirRoots(path.join(cwd, 'a'), path.join(cwd, 'legacy'))],
    ])
    const filtered = new Map([['gradle', dirRoots(path.join(cwd, 'a'))]])
    const walk = async ({
      excludePaths,
    }: {
      excludePaths?: string[] | undefined
    }) => (excludePaths?.length ? filtered : unfiltered)
    vi.mocked(findBuildToolCandidates)
      .mockImplementationOnce(walk)
      .mockImplementationOnce(walk)

    const result = await scanBuildRoots({
      cwd,
      excludePaths: ['legacy'],
      sockJson: { version: 1 } as SocketJson,
    })

    expect(result).toEqual({ fullByTool: unfiltered, includedByTool: filtered })
  })
})

describe('discoverBuildRoots', () => {
  const cwd = path.resolve('/repo')

  it('leaves out cwd itself', async () => {
    const result = await discoverBuildRoots({
      cwd,
      fullByTool: new Map([['gradle', dirRoots(cwd)]]),
      includedByTool: new Map([['gradle', dirRoots(cwd)]]),
    })

    expect(result).toEqual({ excluded: [], excludedBuilds: [], included: [] })
  })

  it('groups the builds --exclude-paths excludes under the shallowest excluded directory', async () => {
    const result = await discoverBuildRoots({
      cwd,
      excludePaths: ['legacy'],
      fullByTool: new Map([
        [
          'maven',
          mavenRoots(path.join(cwd, 'legacy/a'), path.join(cwd, 'active')),
        ],
        ['gradle', dirRoots(path.join(cwd, 'legacy/b'))],
      ]),
      includedByTool: new Map([
        ['maven', mavenRoots(path.join(cwd, 'active'))],
        ['gradle', dirRoots()],
      ]),
    })

    expect(result).toEqual({
      excluded: [
        { dir: path.join(cwd, 'legacy'), ecosystems: ['gradle', 'maven'] },
      ],
      excludedBuilds: [],
      included: [
        {
          dir: path.join(cwd, 'active'),
          ecosystem: 'maven',
          roots: mavenRoots(path.join(cwd, 'active')),
        },
      ],
    })
  })

  it('records the project directory when only its build file was excluded', async () => {
    const dir = path.join(cwd, 'legacy', 'app')
    const result = await discoverBuildRoots({
      cwd,
      excludePaths: ['legacy/app/pom.xml'],
      fullByTool: new Map([['maven', mavenRoots(dir)]]),
      includedByTool: new Map(),
    })
    expect(result.excluded).toEqual([{ dir, ecosystems: ['maven'] }])
  })

  it('excludes one POM by itself while a sibling POM there stays included', async () => {
    const service = '/repo/service'
    const result = await discoverBuildRoots({
      cwd,
      excludePaths: ['service/app-dev.pom.xml'],
      fullByTool: new Map([
        [
          'maven',
          [
            { dir: service, entryFile: 'app-dev.pom.xml' },
            { dir: service, entryFile: 'pom.xml' },
          ],
        ],
      ]),
      includedByTool: new Map([['maven', mavenRoots(service)]]),
    })

    expect(result).toEqual({
      excluded: [],
      excludedBuilds: [
        {
          ecosystem: 'maven',
          root: { dir: service, entryFile: 'app-dev.pom.xml' },
        },
      ],
      included: [
        { dir: service, ecosystem: 'maven', roots: mavenRoots(service) },
      ],
    })
  })

  it('keeps roots included when no exclude path matches them', async () => {
    const cwd = path.resolve('/repo')
    const roots = mavenRoots(path.join(cwd, 'service'))

    expect(
      await discoverBuildRoots({
        cwd,
        excludePaths: ['generated/**'],
        fullByTool: new Map([['maven', roots]]),
        includedByTool: new Map([['maven', roots]]),
      }),
    ).toEqual({
      excluded: [],
      excludedBuilds: [],
      included: [{ dir: path.join(cwd, 'service'), ecosystem: 'maven', roots }],
    })
  })
})

// Each prompt is answered by the first rule its message starts with; any
// other prompt fails the test.
type Answers = Array<[string, unknown]>

type Choice = { description?: string; name: string; value: string }

// Runs the real Maven wizard, answering the prompts `answers` matches and
// every other one with its default. Returns what answerPrompts records.
async function useRealMavenWizard(
  answers: Answers,
): Promise<ReturnType<typeof answerPrompts>> {
  const actual = await vi.importActual<
    typeof import('../../../../../src/commands/manifest/setup-manifest-config.mts')
  >('../../../../../src/commands/manifest/setup-manifest-config.mts')
  vi.mocked(setupMaven).mockImplementation(actual.setupMaven)
  vi.mocked(setupReachability).mockImplementation(actual.setupReachability)
  return answerPrompts(Object.fromEntries(answers))
}

describe('setupRecursiveManifestConfig', () => {
  let repo = ''
  let asked: string[] = []
  let choicesOf = new Map<string, Choice[]>()

  const file = (rel: string) => path.join(repo, rel)
  const readSettings = async (rel: string) =>
    JSON.parse(
      await fs.readFile(file(path.join(rel, 'socket.json')), 'utf8'),
    ) as SocketJson
  const writeSettings = async (rel: string, manifest: unknown) =>
    await fs.writeFile(
      file(path.join(rel, 'socket.json')),
      JSON.stringify({ version: 1, defaults: { manifest } }),
    )
  // Each build loads its own POM and the modules listed for it; a build
  // listed as undefined can't be loaded.
  const loads = (modules: Record<string, string[] | undefined>) =>
    vi
      .mocked(listBuildProjects)
      .mockImplementation(async ({ cwd, entryFile }) => {
        const rel = path
          .relative(repo, path.join(cwd, entryFile ?? ''))
          .split(path.sep)
          .join('/')
        if (rel in modules && !modules[rel]) {
          return unlistable()
        }
        return [
          mavenProject(cwd, '.', entryFile),
          ...(modules[rel] ?? []).map(dir => mavenProject(cwd, dir)),
        ]
      })
  const answer = (answers: Answers) =>
    vi.mocked(select).mockImplementation(async ({ choices, message }) => {
      const normalizedMessage = message.replaceAll('\\', '/')
      asked.push(normalizedMessage)
      choicesOf.set(normalizedMessage, choices as Choice[])
      const rule = answers.find(({ 0: start }) =>
        normalizedMessage.startsWith(start),
      )
      if (!rule) {
        throw new Error(`Unexpected prompt: ${message}`)
      }
      return rule[1] as never
    })
  beforeEach(async () => {
    repo = await fs.realpath(
      await fs.mkdtemp(path.join(tmpdir(), 'setup-recursive-')),
    )
    asked = []
    choicesOf = new Map()
    for (const rel of [
      'pom.xml',
      'api/pom.xml',
      'legacy/pom.xml',
      'legacy/old/pom.xml',
      'legacy/tool/pom.xml',
    ]) {
      // eslint-disable-next-line no-await-in-loop
      await fs.mkdir(path.dirname(file(rel)), { recursive: true })
      // eslint-disable-next-line no-await-in-loop
      await fs.writeFile(file(rel), '<project/>')
    }
    vi.mocked(listBuildProjects).mockReset()
    vi.mocked(setupMaven).mockReset()
    vi.mocked(setupReachability).mockReset()
    vi.mocked(setupReachability).mockResolvedValue({
      ok: true,
      data: { canceled: false },
    })
    vi.spyOn(logger, 'log').mockImplementation(() => logger)
    vi.spyOn(logger, 'info').mockImplementation(() => logger)
    vi.spyOn(logger, 'success').mockImplementation(() => logger)
    vi.spyOn(logger, 'fail').mockImplementation(() => logger)
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await fs.rm(repo, { recursive: true, force: true })
  })

  it('discards a staged skip when the final write prompt is canceled', async () => {
    loads({ 'pom.xml': ['api'] })
    answer([
      ['This project (maven)', 'skip'],
      ['Review the', false],
      ['Write it?', null],
    ])
    expect(await setupRecursiveManifestConfig(repo, false)).toEqual({
      ok: true,
      data: { canceled: true },
    })
    expect(existsSync(file('socket.json'))).toBe(false)
  })
  it('discards the staged root skip when review of nested builds is canceled', async () => {
    answer([
      ['This project (maven)', 'skip'],
      ['Review the', null],
    ])
    await expect(setupRecursiveManifestConfig(repo, false)).resolves.toEqual({
      ok: true,
      data: { canceled: true },
    })
    expect(existsSync(file('socket.json'))).toBe(false)
  })

  it('cancels review if the root build fails to load and the user dismisses the recovery prompt', async () => {
    loads({ 'pom.xml': undefined })
    answer([
      ['This project (maven)', 'inherit'],
      ['Review the', true],
      ['Socket could not load', null],
    ])
    await expect(setupRecursiveManifestConfig(repo, false)).resolves.toEqual({
      ok: true,
      data: { canceled: true },
    })
    expect(existsSync(file('socket.json'))).toBe(false)
  })

  it('keeps a skipped directory and its nested builds out of the scan', async () => {
    await writeSettings('legacy', { maven: { disabled: true } })
    loads({ 'pom.xml': ['api'] })
    answer([
      ['This project (maven)', 'inherit'],
      ['Review the', true],
      ['legacy (maven) is skipped.', false],
    ])
    await expect(setupRecursiveManifestConfig(repo, false)).resolves.toEqual({
      ok: true,
      data: { canceled: false },
    })
    expect(asked.filter(message => message.startsWith('legacy'))).toHaveLength(
      1,
    )
    expect(
      (await readSettings('legacy')).defaults?.manifest?.maven?.disabled,
    ).toBe(true)
  })

  it('honors a choice to leave root build defaults disabled', async () => {
    await writeSettings('.', { maven: { disabled: true } })
    answer([
      ['Maven builds here are skipped.', false],
      ['', false],
    ])
    await expect(
      setupRecursiveManifestConfig(repo, false),
    ).resolves.toMatchObject({
      ok: true,
      data: { canceled: false },
    })
    expect(asked[0]).toContain('Maven builds here are skipped.')
    expect((await readSettings('.')).defaults?.manifest?.maven?.disabled).toBe(
      true,
    )
  })

  it('reenables a directory when the user restores its build', async () => {
    await writeSettings('legacy', { maven: { disabled: true } })
    loads({ 'pom.xml': ['api'], 'legacy/pom.xml': ['old', 'tool'] })
    answer([
      ['This project (maven)', 'inherit'],
      ['Review the', true],
      ['legacy (maven) is skipped.', true],
      ['legacy (maven)', 'inherit'],
      ['Write it?', true],
    ])
    await expect(
      setupRecursiveManifestConfig(repo, false),
    ).resolves.toMatchObject({
      ok: true,
      data: { canceled: false },
    })
    expect(
      (await readSettings('legacy')).defaults?.manifest?.maven?.disabled,
    ).toBeUndefined()
  })

  it('writes a local opt-in when restoring a build beneath a disabled ancestor', async () => {
    await writeSettings('legacy', { maven: { disabled: true } })
    await writeSettings('legacy/tool', { maven: { disabled: true } })
    loads({ 'pom.xml': ['api'], 'legacy/tool/pom.xml': [] })
    answer([
      ['This project (maven)', 'inherit'],
      ['Review the', true],
      ['legacy (maven) is skipped.', false],
      ['legacy/tool (maven) is skipped.', true],
      ['legacy/tool (maven)', 'inherit'],
      ['Write it?', true],
    ])

    await expect(
      setupRecursiveManifestConfig(repo, false),
    ).resolves.toMatchObject({
      ok: true,
      data: { canceled: false },
    })
    expect(
      (await readSettings('legacy')).defaults?.manifest?.maven?.disabled,
    ).toBe(true)
    expect(
      (await readSettings('legacy/tool')).defaults?.manifest?.maven?.disabled,
    ).toBe(false)
  })

  it('cancels before changing disabled directory defaults', async () => {
    await writeSettings('.', { maven: { disabled: true } })
    answer([['Maven builds here are skipped.', null]])
    await expect(setupRecursiveManifestConfig(repo, false)).resolves.toEqual({
      ok: true,
      data: { canceled: true },
    })
    expect((await readSettings('.')).defaults?.manifest?.maven?.disabled).toBe(
      true,
    )
  })

  it('cancels the build wizard before asking about reachability', async () => {
    vi.mocked(setupMaven).mockResolvedValue({
      ok: true,
      data: { canceled: true },
    })
    answer([['This project (maven)', 'configure']])
    await expect(setupRecursiveManifestConfig(repo, false)).resolves.toEqual({
      ok: true,
      data: { canceled: true },
    })
    expect(setupReachability).not.toHaveBeenCalled()
    expect(existsSync(file('socket.json'))).toBe(false)
  })

  it('returns a root settings parse error before offering build choices', async () => {
    await fs.writeFile(file('socket.json'), '{')
    const result = await setupRecursiveManifestConfig(repo, false)
    expect(result.ok).toBe(false)
    expect(asked).toEqual([])
  })
  it('allows cancellation before changing inherited Maven defaults', async () => {
    await fs.rm(file('pom.xml'))
    answer([['Configure Maven defaults', null]])
    expect(await setupRecursiveManifestConfig(repo, false)).toEqual({
      ok: true,
      data: { canceled: true },
    })
    expect(existsSync(file('socket.json'))).toBe(false)
  })
  it.for([
    ['.NET', 'App.csproj', setupDotnet],
    ['Gradle', 'build.gradle', setupGradle],
    ['sbt', 'build.sbt', setupSbt],
  ] as const)(
    'discards canceled defaults for nested %s projects',
    async ({ 0: label, 1: filename, 2: setup }) => {
      await fs.rm(file('pom.xml'))
      await fs.writeFile(file('api/' + filename), '')
      vi.mocked(setup).mockResolvedValueOnce({
        ok: true,
        data: { canceled: true },
      })
      answer([
        ['Configure ' + label + ' defaults', true],
        ['Configure Maven defaults', false],
      ])
      await expect(setupRecursiveManifestConfig(repo, false)).resolves.toEqual({
        ok: true,
        data: { canceled: true },
      })
      expect(setup).toHaveBeenCalled()
      expect(existsSync(file('socket.json'))).toBe(false)
    },
  )

  it('persists configured defaults for nested Maven builds', async () => {
    await fs.rm(file('pom.xml'))
    vi.mocked(setupMaven).mockImplementation(async config => {
      config.javaHome = '/opt/test-jdk'
      return { ok: true, data: { canceled: false } }
    })
    answer([
      ['Configure Maven defaults', true],
      ['Review the', false],
      ['Write it?', true],
    ])
    expect(await setupRecursiveManifestConfig(repo, false)).toEqual({
      ok: true,
      data: { canceled: false },
    })
    expect(await readSettings('.')).toMatchObject({
      defaults: { manifest: { maven: { javaHome: '/opt/test-jdk' } } },
    })
  })

  it('asks only about builds no other build includes, and writes nothing when nothing changes', async () => {
    loads({ 'pom.xml': ['api'], 'legacy/pom.xml': ['old'] })
    answer([
      ['This project (maven)', 'inherit'],
      ['Review the', true],
      ['legacy (maven)', 'inherit'],
      ['legacy/tool (maven)', 'inherit'],
    ])

    const result = await setupRecursiveManifestConfig(repo, false)

    expect(result).toEqual({ ok: true, data: { canceled: false } })
    expect(asked).toEqual([
      'This project (maven)',
      'Review the 4 other builds found beneath this one?',
      'legacy (maven)',
      'legacy/tool (maven)',
    ])
    expect(existsSync(file('socket.json'))).toBe(false)
  })

  it('skips a build it can load with exactly what it loads, and keeps asking about the separate builds beneath it', async () => {
    loads({ 'pom.xml': ['api'], 'legacy/pom.xml': ['old'] })
    answer([
      ['This project (maven)', 'inherit'],
      ['Review the', true],
      ['legacy (maven)', 'skip'],
      ['legacy/tool (maven)', 'inherit'],
      ['Write it?', true],
    ])

    await setupRecursiveManifestConfig(repo, false)

    expect(asked).toContain('legacy/tool (maven)')
    expect(asked.some(message => message.startsWith('legacy/old'))).toBe(false)
    expect(await readSettings('legacy')).toMatchObject({
      defaults: { manifest: { builds: { 'pom.xml': { disabled: true } } } },
    })
    expect(vi.mocked(logger.success).mock.calls.map(c => c[0])).toContain(
      'Skipped legacy/pom.xml and its 1 module.',
    )
  })

  it('offers to fix a build it cannot load first, and otherwise skips its directory and everything beneath it', async () => {
    loads({ 'pom.xml': ['api'], 'legacy/pom.xml': undefined })
    answer([
      ['This project (maven)', 'inherit'],
      ['Review the', true],
      ['legacy (maven)', 'skip'],
      ['Socket could not load legacy (maven)', 'directory'],
      ['Write it?', true],
    ])

    await setupRecursiveManifestConfig(repo, false)

    const message = asked.find(m =>
      m.startsWith('Socket could not load legacy (maven)'),
    )!
    expect(message).toContain(
      'Builds Socket can load are built once with all their modules',
    )
    const choices = choicesOf.get(message)!
    expect(choices.map(choice => choice.value)).toEqual([
      'configure',
      'directory',
      'stop',
    ])
    expect(choices[1]!.name).toBe(
      'Skip legacy/ and everything beneath it, without loading it',
    )
    expect(choices[1]!.description).toBe(
      "Also skips the 2 other builds in and beneath legacy/. To build one of them, run `socket manifest setup --dynamic-sbom-inference` in its directory. Modules of legacy/pom.xml outside legacy/ can't be found without loading it, so they are asked about separately.",
    )
    expect(asked.some(m => m.startsWith('legacy/tool'))).toBe(false)
    expect(await readSettings('legacy')).toMatchObject({
      defaults: { manifest: { maven: { disabled: true } } },
    })
  })

  it('stops without writing settings when the user cannot load a build and chooses stop', async () => {
    loads({ 'pom.xml': ['api'], 'legacy/pom.xml': undefined })
    answer([
      ['This project (maven)', 'inherit'],
      ['Review the', true],
      ['legacy (maven)', 'skip'],
      ['Socket could not load legacy (maven)', 'stop'],
    ])

    await expect(
      setupRecursiveManifestConfig(repo, false),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Stopped: Socket could not load legacy (maven).',
    })
    expect(existsSync(file('legacy/socket.json'))).toBe(false)
  })

  it('keeps the draft unwritten when configuring an unloadable build is canceled', async () => {
    loads({ 'pom.xml': ['api'], 'legacy/pom.xml': undefined })
    vi.mocked(setupMaven).mockResolvedValueOnce({
      ok: true,
      data: { canceled: true },
    })
    answer([
      ['This project (maven)', 'inherit'],
      ['Review the', true],
      ['legacy (maven)', 'skip'],
      ['Socket could not load legacy (maven)', 'configure'],
    ])

    await expect(setupRecursiveManifestConfig(repo, false)).resolves.toEqual({
      ok: true,
      data: { canceled: true },
    })
    expect(existsSync(file('legacy/socket.json'))).toBe(false)
  })

  it('loads a build again after configuring it, and skips it once it loads', async () => {
    let attempts = 0
    vi.mocked(listBuildProjects).mockImplementation(async ({ cwd }) => {
      if (cwd === file('legacy') && (attempts += 1) === 1) {
        return unlistable()
      }
      return [mavenProject(cwd, '.')]
    })
    vi.mocked(setupMaven).mockImplementation(async config => {
      config.javaHome = '/opt/jdk-8'
      return { ok: true, data: { canceled: false } }
    })
    answer([
      ['This project (maven)', 'inherit'],
      ['Review the', true],
      ['legacy (maven)', 'skip'],
      ['Socket could not load legacy (maven)', 'configure'],
      ['legacy/old (maven)', 'inherit'],
      ['legacy/tool (maven)', 'inherit'],
      ['api (maven)', 'inherit'],
      ['Write it?', true],
    ])

    await setupRecursiveManifestConfig(repo, false)

    expect(attempts).toBe(2)
    // A listing's remedies point at this wizard.
    expect(
      vi
        .mocked(listBuildProjects)
        .mock.calls.map(([{ hints }]) => [hints?.setupCommand, hints?.flags]),
    ).toEqual(
      vi
        .mocked(listBuildProjects)
        .mock.calls.map(() => [
          'socket manifest setup --dynamic-sbom-inference',
          new Set(),
        ]),
    )
    expect(await readSettings('legacy')).toMatchObject({
      defaults: {
        manifest: {
          builds: { 'pom.xml': { disabled: true } },
          maven: { javaHome: '/opt/jdk-8' },
        },
      },
    })
  })

  it('asks about each build file of a directory, and keeps settings for one under its name', async () => {
    await fs.writeFile(file('legacy/legacy-cli.pom.xml'), '<project/>')
    loads({ 'pom.xml': ['api'], 'legacy/pom.xml': ['old'] })
    vi.mocked(setupMaven).mockImplementation(async config => {
      config.mavenOpts = '-Pcli'
      return { ok: true, data: { canceled: false } }
    })
    answer([
      ['This project (maven)', 'inherit'],
      ['Review the', true],
      ['legacy/legacy-cli.pom.xml (maven)', 'configure'],
      ['legacy/pom.xml (maven)', 'skip'],
      ['legacy/tool (maven)', 'inherit'],
      ['Write it?', true],
    ])

    await setupRecursiveManifestConfig(repo, false)

    expect(await readSettings('legacy')).toMatchObject({
      defaults: {
        manifest: {
          builds: {
            'legacy-cli.pom.xml': { mavenOpts: '-Pcli' },
            'pom.xml': { disabled: true },
          },
        },
      },
    })
  })

  it('offers a build skipped under its own name back, and drops the skip when taken', async () => {
    await writeSettings('legacy', {
      builds: { 'pom.xml': { disabled: true } },
    })
    loads({ 'pom.xml': ['api'], 'legacy/pom.xml': ['old'] })
    answer([
      ['This project (maven)', 'inherit'],
      ['Review the', true],
      ['legacy (maven) is skipped. Build it again?', true],
      ['legacy (maven)', 'inherit'],
      ['legacy/tool (maven)', 'inherit'],
      ['Write it?', true],
    ])

    await setupRecursiveManifestConfig(repo, false)

    expect(
      (await readSettings('legacy')).defaults?.manifest?.builds?.['pom.xml'],
    ).toEqual({})
  })

  it('run beneath a skipped directory, offers to build the projects there again', async () => {
    await writeSettings('legacy', { maven: { disabled: true } })
    loads({ 'legacy/tool/pom.xml': [] })
    answer([
      ['This project (maven)', 'inherit'],
      ['', true],
    ])

    await setupRecursiveManifestConfig(file('legacy/tool'), false)

    expect(asked[0]).toMatch(
      /^\S*legacy[\\/]socket\.json skips Maven builds in and beneath \S*legacy, including this directory\. Build the Maven projects here\?$/,
    )
    expect(await readSettings('legacy/tool')).toMatchObject({
      defaults: { manifest: { maven: { disabled: false } } },
    })
  })

  it('asks about the build here like any other, offering its own skip back after the defaults', async () => {
    await writeSettings('.', { builds: { 'pom.xml': { disabled: true } } })
    loads({ 'pom.xml': ['api'], 'legacy/pom.xml': ['old'] })
    answer([
      ['Configure Maven defaults', false],
      ['This project (maven) is skipped. Build it again?', true],
      ['This project (maven)', 'inherit'],
      ['Review the', false],
      ['Write it?', true],
    ])

    await setupRecursiveManifestConfig(repo, false)

    // Its own entry would override defaults set through its prompt.
    expect(asked).toEqual([
      'Configure Maven defaults for the projects here and beneath?',
      'This project (maven) is skipped. Build it again?',
      'This project (maven)',
      'Review the 4 other builds found beneath this one?',
      'Write it?',
    ])
    expect(
      (await readSettings('.')).defaults?.manifest?.builds?.['pom.xml'],
    ).toEqual({})
  })

  it('keeps a skipped build disabled when its re-enable prompt is canceled', async () => {
    await writeSettings('.', { builds: { 'pom.xml': { disabled: true } } })
    answer([
      ['Configure Maven defaults', false],
      ['This project (maven) is skipped. Build it again?', null],
    ])

    await expect(setupRecursiveManifestConfig(repo, false)).resolves.toEqual({
      ok: true,
      data: { canceled: true },
    })
    expect(
      (await readSettings('.')).defaults?.manifest?.builds?.['pom.xml'],
    ).toEqual({ disabled: true })
  })

  it('asks about each build file here, after the defaults they share', async () => {
    await fs.writeFile(file('app-alt.pom.xml'), '<project/>')
    loads({ 'pom.xml': ['api'], 'legacy/pom.xml': ['old'] })
    answer([
      ['Configure Maven defaults for the projects here and beneath?', false],
      ['app-alt.pom.xml (maven)', 'skip'],
      ['pom.xml (maven)', 'inherit'],
      ['Review the', false],
      ['Write it?', true],
    ])

    await setupRecursiveManifestConfig(repo, false)

    expect(asked.slice(0, 3)).toEqual([
      'Configure Maven defaults for the projects here and beneath?',
      'app-alt.pom.xml (maven)',
      'pom.xml (maven)',
    ])
    expect((await readSettings('.')).defaults?.manifest?.builds).toEqual({
      'app-alt.pom.xml': { disabled: true },
    })
  })

  it.each([
    { configured: true, expected: 'settings.gradle' },
    { configured: false, expected: 'build.gradle' },
  ])(
    'writes the Gradle choice under $expected',
    async ({ configured, expected }) => {
      await fs.mkdir(file('app'))
      await fs.writeFile(file('app/build.gradle'), '')
      await fs.writeFile(file('app/settings.gradle'), '')
      if (configured) {
        await writeSettings('app', {
          builds: { 'settings.gradle': { disabled: false } },
        })
      }
      loads({ 'pom.xml': ['api'], 'legacy/pom.xml': ['old'] })
      answer([
        ['Configure Gradle defaults', false],
        ['This project (maven)', 'inherit'],
        ['Review the', true],
        ['app (gradle)', 'skip'],
        ['legacy (maven)', 'inherit'],
        ['legacy/tool (maven)', 'inherit'],
        ['Write it?', true],
      ])

      await setupRecursiveManifestConfig(repo, false)

      expect((await readSettings('app')).defaults?.manifest?.builds).toEqual({
        [expected]: { disabled: true },
      })
    },
  )

  it('drops an override for an answer the user leaves to its default', async () => {
    await writeSettings('legacy', {
      maven: { ignoreUnresolved: true, javaHome: '/opt/jdk-17', verbose: true },
    })
    loads({ 'pom.xml': ['api'], 'legacy/pom.xml': ['old'] })
    vi.mocked(setupMaven).mockImplementation(async config => {
      delete config.ignoreUnresolved
      delete config.verbose
      return { ok: true, data: { canceled: false } }
    })
    answer([
      ['This project (maven)', 'inherit'],
      ['Review the', true],
      ['legacy (maven)', 'configure'],
      ['legacy/tool (maven)', 'inherit'],
      ['Write it?', true],
    ])

    await setupRecursiveManifestConfig(repo, false)

    expect((await readSettings('legacy')).defaults?.manifest?.maven).toEqual({
      javaHome: '/opt/jdk-17',
    })
  })

  it('drops an override the user sets back to the inherited value', async () => {
    await writeSettings('.', { maven: { javaHome: '/opt/jdk-17' } })
    await writeSettings('legacy', { maven: { javaHome: '/opt/jdk-8' } })
    loads({ 'pom.xml': ['api'], 'legacy/pom.xml': ['old'] })
    vi.mocked(setupMaven).mockImplementation(async config => {
      config.javaHome = '/opt/jdk-17'
      return { ok: true, data: { canceled: false } }
    })
    answer([
      ['This project (maven)', 'inherit'],
      ['Review the', true],
      ['legacy (maven)', 'configure'],
      ['legacy/tool (maven)', 'inherit'],
      ['Write it?', true],
    ])

    await setupRecursiveManifestConfig(repo, false)

    expect((await readSettings('legacy')).defaults?.manifest?.maven).toEqual({})
  })

  it("keeps a build's includeTooling opt-in over an inherited opt-out", async () => {
    await writeSettings('.', { maven: { includeTooling: false } })
    await writeSettings('legacy', { maven: { includeTooling: true } })
    loads({ 'legacy/pom.xml': ['old'] })
    await useRealMavenWizard([
      ['This project (maven)', 'configure'],
      ['Review the', true],
      ['tool (maven)', 'inherit'],
      ['Write it?', true],
    ])

    expect(await setupRecursiveManifestConfig(file('legacy'), false)).toEqual({
      ok: true,
      data: { canceled: false },
    })

    const resolved = createBuildRootSettingsResolver()(
      'maven',
      mavenRoots(file('legacy'))[0]!,
    )
    expect(() =>
      rejectIncludeToolingOptOut(
        resolved.sockJson.defaults?.manifest?.maven,
        'legacy',
        'socket manifest setup',
      ),
    ).not.toThrow()
    expect((await readSettings('legacy')).defaults?.manifest?.maven).toEqual({
      skipTooling: false,
    })
  })

  it('writes an inherited reachability setting only where it differs, field by field', async () => {
    await writeSettings('.', {
      maven: { reachability: { javaHome: '/opt/jdk-17' } },
    })
    loads({ 'pom.xml': ['api'], 'legacy/pom.xml': ['old'] })
    vi.mocked(setupMaven).mockResolvedValue({
      ok: true,
      data: { canceled: false },
    })
    const answers: Answers = [
      ['This project (maven)', 'inherit'],
      ['Review the', true],
      ['legacy (maven)', 'configure'],
      ['legacy/tool (maven)', 'inherit'],
      ['Write it?', true],
    ]
    answer(answers)

    await setupRecursiveManifestConfig(repo, false)
    expect(existsSync(file('legacy/socket.json'))).toBe(false)

    vi.mocked(setupMaven).mockImplementation(async config => {
      config.reachability = { javaHome: null }
      return { ok: true, data: { canceled: false } }
    })
    answer(answers)

    await setupRecursiveManifestConfig(repo, false)
    expect((await readSettings('legacy')).defaults?.manifest?.maven).toEqual({
      reachability: { javaHome: null },
    })
  })

  it('seeds reachability with both the inherited and the own fields', async () => {
    await writeSettings('.', {
      maven: { reachability: { javaHome: '/opt/jdk-17' } },
    })
    await writeSettings('legacy', { maven: { reachability: { other: 'x' } } })
    loads({ 'pom.xml': ['api'], 'legacy/pom.xml': ['old'] })
    let seeded: unknown
    vi.mocked(setupMaven).mockImplementation(async config => {
      seeded = structuredClone(config)
      return { ok: true, data: { canceled: false } }
    })
    answer([
      ['This project (maven)', 'inherit'],
      ['Review the', true],
      ['legacy (maven)', 'configure'],
      ['legacy/tool (maven)', 'inherit'],
    ])

    await setupRecursiveManifestConfig(repo, false)

    expect(seeded).toEqual({
      reachability: { javaHome: '/opt/jdk-17', other: 'x' },
    })
    expect((await readSettings('legacy')).defaults?.manifest?.maven).toEqual({
      reachability: { other: 'x' },
    })
  })

  it('labels a JDK the build inherits as inherited', async () => {
    await writeSettings('.', {
      maven: { reachability: { javaHome: '/opt/jdk-17' } },
    })
    loads({ 'pom.xml': ['api'], 'legacy/pom.xml': ['old'] })
    const { noChoice } = await useRealMavenWizard([
      [JDK_QUESTION, false],
      ['This project (maven)', 'inherit'],
      ['Review the', true],
      ['legacy (maven)', 'configure'],
      ['legacy/tool (maven)', 'inherit'],
      ['Write it?', true],
    ])

    await setupRecursiveManifestConfig(repo, false)

    expect(noChoice(JDK_QUESTION)).toEqual([
      'Keep /opt/jdk-17 as the JDK for reachability analysis, which it inherits',
    ])
    expect(existsSync(file('legacy/socket.json'))).toBe(false)
  })

  it('loads and configures a build whose socket.json sets an invalid reachability value, replacing it', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => logger)
    await writeSettings('legacy', {
      maven: {
        mavenOpts: '-B',
        reachability: { build: 'always', javaHome: 17 },
      },
    })
    loads({ 'pom.xml': ['api'], 'legacy/pom.xml': ['old'] })
    await useRealMavenWizard([
      ['This project (maven)', 'inherit'],
      ['Review the', true],
      ['legacy (maven)', 'configure'],
      ['legacy/tool (maven)', 'inherit'],
      ['Write it?', true],
    ])

    expect(await setupRecursiveManifestConfig(repo, false)).toEqual({
      ok: true,
      data: { canceled: false },
    })

    expect((await readSettings('legacy')).defaults?.manifest?.maven).toEqual({
      mavenOpts: '-B',
    })
  })

  // Runs the real Maven wizard for the defaults of legacy, which holds only
  // nested projects, accepting every default under a parent's reachability.
  async function acceptDefaultsUnder(): Promise<void> {
    await fs.rm(file('legacy/pom.xml'))
    await writeSettings('.', {
      maven: { reachability: { build: 'compile', javaHome: '/opt/jdk-17' } },
    })
    loads({})
    const { messages } = await useRealMavenWizard([
      ['Configure Maven defaults for any nested projects?', true],
      ['old (maven)', 'inherit'],
      ['tool (maven)', 'inherit'],
      ['Write it?', true],
    ])

    const result = await setupRecursiveManifestConfig(file('legacy'), false)
    expect(result).toEqual({ ok: true, data: { canceled: false } })
    expect(messages).toContain(
      'Configure Maven defaults for any nested projects?',
    )
  }

  it('leaves accepted inherited values in directory defaults to the parent', async () => {
    await acceptDefaultsUnder()

    expect(existsSync(file('legacy/socket.json'))).toBe(false)
  })

  it('removes a directory default that duplicates the inherited settings', async () => {
    await writeSettings('legacy', {
      maven: { reachability: { build: 'compile', javaHome: '/opt/jdk-17' } },
    })

    await acceptDefaultsUnder()

    expect(
      (await readSettings('legacy')).defaults?.manifest?.maven,
    ).toBeUndefined()
  })

  it('keeps a directory default that differs from the inherited value', async () => {
    await writeSettings('legacy', {
      maven: { reachability: { build: 'none' } },
    })

    await acceptDefaultsUnder()

    expect((await readSettings('legacy')).defaults?.manifest?.maven).toEqual({
      reachability: { build: 'none' },
    })
  })

  // Runs the real Maven wizard for legacy under a parent with `parentBuild`,
  // answering no to the build question and the defaults elsewhere.
  async function configureUnder(
    parentBuild: 'compile' | 'none' | undefined,
  ): Promise<void> {
    await writeSettings(
      '.',
      parentBuild ? { maven: { reachability: { build: parentBuild } } } : {},
    )
    loads({ 'pom.xml': ['api'], 'legacy/pom.xml': ['old'] })
    const { messages } = await useRealMavenWizard([
      [BUILD_QUESTION, false],
      ['This project (maven)', 'inherit'],
      ['Review the', true],
      ['legacy (maven)', 'configure'],
      ['legacy/tool (maven)', 'inherit'],
      ['Write it?', true],
    ])

    const result = await setupRecursiveManifestConfig(repo, false)
    expect(result).toEqual({ ok: true, data: { canceled: false } })
    expect(messages).toContain(BUILD_QUESTION)
  }

  describe('after a no to building before reachability analysis', () => {
    it('writes none under a parent that sets compile', async () => {
      await configureUnder('compile')

      expect((await readSettings('legacy')).defaults?.manifest?.maven).toEqual({
        reachability: { build: 'none' },
      })
    })

    it.for(['none', undefined] as const)(
      'leaves the build unset under a parent whose build is %s',
      async parentBuild => {
        await configureUnder(parentBuild)

        expect(existsSync(file('legacy/socket.json'))).toBe(false)
      },
    )
  })

  it('loads a build left skipped under its own name, so its modules are not asked about', async () => {
    await writeSettings('legacy', {
      builds: { 'pom.xml': { disabled: true } },
    })
    loads({ 'pom.xml': ['api'], 'legacy/pom.xml': ['old'] })
    answer([
      ['This project (maven)', 'inherit'],
      ['Review the', true],
      ['legacy (maven) is skipped. Build it again?', false],
      ['legacy/tool (maven)', 'inherit'],
    ])

    await setupRecursiveManifestConfig(repo, false)

    expect(asked.some(m => m.startsWith('legacy/old'))).toBe(false)
  })

  it('writes nothing when the user declines the changes', async () => {
    loads({ 'pom.xml': ['api'], 'legacy/pom.xml': ['old'] })
    answer([
      ['This project (maven)', 'inherit'],
      ['Review the', true],
      ['legacy (maven)', 'skip'],
      ['legacy/tool (maven)', 'inherit'],
      ['Write it?', false],
    ])

    await setupRecursiveManifestConfig(repo, false)

    expect(existsSync(file('legacy/socket.json'))).toBe(false)
  })

  it('stops before scanning nested builds when configuring the root build is canceled', async () => {
    loads({ 'pom.xml': ['api'], 'legacy/pom.xml': ['old'] })
    vi.mocked(setupMaven).mockResolvedValue({
      ok: true,
      data: { canceled: true },
    })
    answer([['This project (maven)', null]])

    await expect(setupRecursiveManifestConfig(repo, false)).resolves.toEqual({
      ok: true,
      data: { canceled: true },
    })
    expect(asked).toEqual(['This project (maven)'])
  })

  it('returns a socket.json write error after the user confirms the draft', async () => {
    loads({ 'pom.xml': ['api'], 'legacy/pom.xml': ['old'] })
    answer([
      ['This project (maven)', 'skip'],
      ['Review the', false],
      ['Write it?', true],
    ])
    vi.spyOn(socketJson, 'writeSocketJson').mockResolvedValue({
      ok: false,
      code: 1,
      message: 'disk is read-only',
    })

    await expect(
      setupRecursiveManifestConfig(repo, false),
    ).resolves.toMatchObject({
      ok: false,
      code: 1,
      message: 'disk is read-only',
    })
  })

  it('skips what --exclude-paths excludes without asking about it', async () => {
    loads({ 'pom.xml': ['api'] })
    answer([
      ['This project (maven)', 'inherit'],
      ['Review the', true],
      ['Write it?', true],
    ])

    await setupRecursiveManifestConfig(repo, false, ['legacy'])

    expect(asked).toEqual([
      'This project (maven)',
      'Review the other build found beneath this one?',
      'Write it?',
    ])
    expect(await readSettings('legacy')).toMatchObject({
      defaults: { manifest: { maven: { disabled: true } } },
    })
  })

  it('records a file-specific exclusion without disabling its Maven directory', async () => {
    await fs.writeFile(file('legacy/alt.pom.xml'), '<project/>')
    loads({ 'pom.xml': ['api'], 'legacy/pom.xml': ['old', 'tool'] })
    const regular = mavenRoots(repo, file('api'), file('legacy'))
    const alternate = { dir: file('legacy'), entryFile: 'alt.pom.xml' }
    vi.mocked(findBuildToolCandidates)
      .mockResolvedValueOnce(new Map([['maven', [...regular, alternate]]]))
      .mockResolvedValueOnce(new Map([['maven', regular]]))
    answer([
      ['This project (maven)', 'inherit'],
      ['Review the', false],
      ['Write it?', true],
    ])
    await expect(
      setupRecursiveManifestConfig(repo, false, ['legacy/alt.pom.xml']),
    ).resolves.toMatchObject({
      ok: true,
      data: { canceled: false },
    })
    const manifest = (await readSettings('legacy')).defaults?.manifest
    expect(manifest?.builds?.['alt.pom.xml']).toEqual({ disabled: true })
    expect(manifest?.maven?.disabled).toBeUndefined()
  })

  it('reports when --exclude-paths matches no build roots', async () => {
    loads({ 'pom.xml': ['api'], 'legacy/pom.xml': ['old'] })
    answer([
      ['This project (maven)', 'inherit'],
      ['Review the', false],
    ])

    const result = await setupRecursiveManifestConfig(repo, false, [
      'missing/**',
    ])

    expect(result).toEqual({ ok: true, data: { canceled: false } })
    expect(logger.log).toHaveBeenCalledWith(
      'None matched --exclude-paths; nothing skipped.',
    )
  })

  it('stops, writing nothing, when the user cancels a prompt', async () => {
    loads({ 'pom.xml': ['api'], 'legacy/pom.xml': ['old'] })
    answer([
      ['This project (maven)', 'inherit'],
      ['Review the', true],
      ['legacy (maven)', null],
    ])

    const result = await setupRecursiveManifestConfig(repo, false)

    expect(result).toEqual({ ok: true, data: { canceled: true } })
    expect(existsSync(file('legacy/socket.json'))).toBe(false)
  })

  it('fails when no build is found at all', async () => {
    const empty = await fs.realpath(
      await fs.mkdtemp(path.join(tmpdir(), 'setup-recursive-empty-')),
    )
    try {
      const result = await setupRecursiveManifestConfig(empty, false)
      expect(result).toMatchObject({ ok: false, code: 1 })
    } finally {
      await fs.rm(empty, { recursive: true, force: true })
    }
  })
})
