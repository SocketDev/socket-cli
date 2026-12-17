import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  runDynamicSbomInference,
  warnOfLeftOutManifests,
  withoutDiscardedFacts,
} from '../../../../../src/commands/scan/run-dynamic-sbom-inference.mts'
import { InputError } from '../../../../../src/utils/errors.mts'
import { makeDynamicSbomInference } from '../../../../reachability-options.mts'

import type { ResolutionFailure } from '../../../../../src/commands/manifest/run-manifest-facts.mts'
import type { DynamicSbomInference } from '../../../../../src/commands/scan/reachability-flags.mts'
import type { FactsOnlyTypes } from '../../../../../src/utils/coana.mts'

const { mockGenerateRecursiveManifests, mockInfo, mockWarn } = vi.hoisted(
  () => ({
    mockGenerateRecursiveManifests: vi.fn(),
    mockInfo: vi.fn(),
    mockWarn: vi.fn(),
  }),
)

vi.mock('../../../../../src/utils/logger.mts', () => ({
  logger: { info: mockInfo, warn: mockWarn },
}))

vi.mock(
  '../../../../../src/commands/manifest/generate-recursive-manifests.mts',
  async importOriginal => ({
    ...(await importOriginal<
      typeof import('../../../../../src/commands/manifest/generate-recursive-manifests.mts')
    >()),
    generateRecursiveManifests: mockGenerateRecursiveManifests,
  }),
)

const generated = {
  dir: '/repo/a',
  ecosystem: 'maven',
  factsPath: '/repo/a/.socket.facts.json',
  status: 'generated',
}

const context = { coanaVersion: '1.2.3' }

function workDirFor(purpose: Purpose) {
  return purpose === 'upload'
    ? undefined
    : { dir: '/work', entries: new Map(), purpose }
}

type Purpose = 'fix' | 'reachability' | 'upload'

function run(
  purpose: Purpose,
  overrides?: Partial<DynamicSbomInference>,
  fallsBackToRegularScan = false,
) {
  return runDynamicSbomInference({
    context: { ...context, workDir: workDirFor(purpose) },
    cwd: '/repo',
    excludePaths: ['vendor/**'],
    fallsBackToRegularScan,
    ...makeDynamicSbomInference(overrides),
  })
}

describe('runDynamicSbomInference', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it.each([
    { target: '.', scoped: false },
    { target: 'absolute cwd', scoped: false },
    { target: 'pom.xml', scoped: false },
    { target: '**/pom.xml', scoped: false },
    { target: 'service', scoped: true },
  ])(
    'uses the right discovery scope for $target',
    async ({ scoped, target }) => {
      const cwd = await fs.mkdtemp(path.join(tmpdir(), 'socket-facts-targets-'))
      try {
        await fs.writeFile(path.join(cwd, 'pom.xml'), '')
        await fs.mkdir(path.join(cwd, 'service'))
        mockGenerateRecursiveManifests.mockResolvedValueOnce([generated])
        const directories = [target === 'absolute cwd' ? cwd : target]
        await runDynamicSbomInference({
          context,
          cwd,
          directories,
          excludePaths: [],
          fallsBackToRegularScan: false,
          ...makeDynamicSbomInference(),
        })
        expect(mockGenerateRecursiveManifests).toHaveBeenCalledWith(
          expect.objectContaining({
            directories: scoped ? directories : undefined,
          }),
        )
      } finally {
        await fs.rm(cwd, { force: true, recursive: true })
      }
    },
  )

  it('rejects a discovery directory that points outside the scan root', async () => {
    const parent = await fs.mkdtemp(
      path.join(tmpdir(), 'socket-facts-targets-'),
    )
    try {
      const cwd = path.join(parent, 'project')
      const outside = path.join(parent, 'outside')
      await fs.mkdir(cwd)
      await fs.mkdir(outside)
      await fs.symlink(outside, path.join(cwd, 'linked'), 'junction')
      await expect(
        runDynamicSbomInference({
          context,
          cwd,
          directories: ['linked'],
          excludePaths: [],
          fallsBackToRegularScan: false,
          ...makeDynamicSbomInference(),
        }),
      ).rejects.toThrow('Build discovery target must stay inside the scan root')
      expect(mockGenerateRecursiveManifests).not.toHaveBeenCalled()
    } finally {
      await fs.rm(parent, { force: true, recursive: true })
    }
  })

  it('retains the explicit directory scope when a workspace selects its root', async () => {
    mockGenerateRecursiveManifests.mockResolvedValueOnce([generated])
    await runDynamicSbomInference({
      context,
      cwd: '/repo',
      directories: ['.'],
      excludePaths: [],
      fallsBackToRegularScan: false,
      workspaceScan: true,
      ...makeDynamicSbomInference(),
    })
    expect(mockGenerateRecursiveManifests).toHaveBeenCalledWith(
      expect.objectContaining({ directories: ['.'] }),
    )
  })

  it.for(['reachability', 'fix', 'upload'] as const)(
    'generates every build root for %s, with the work dir its facts are for',
    async purpose => {
      mockGenerateRecursiveManifests.mockResolvedValueOnce([generated])

      await run(purpose)

      const { continueOnResolutionErrors, ...inference } =
        makeDynamicSbomInference()
      expect(mockGenerateRecursiveManifests).toHaveBeenCalledWith({
        context: {
          ...context,
          continueOnResolutionErrors,
          workDir: workDirFor(purpose),
        },
        cwd: '/repo',
        excludePaths: ['vendor/**'],
        ...inference,
        verbose: false,
      })
    },
  )

  it.for(
    (['ignoreUnresolved', 'skipTooling'] as const).flatMap(option =>
      [true, false].map(value => ({ option, value })),
    ),
  )('passes $option ($value) on to every build', async ({ option, value }) => {
    mockGenerateRecursiveManifests.mockResolvedValueOnce([generated])

    await run('upload', { [option]: value })

    expect(mockGenerateRecursiveManifests).toHaveBeenCalledWith(
      expect.objectContaining({ [option]: value }),
    )
  })

  it('returns only the generated facts paths, ignoring empty and skipped roots', async () => {
    mockGenerateRecursiveManifests.mockResolvedValueOnce([
      generated,
      { dir: '/repo/b', ecosystem: 'gradle', status: 'empty' },
      { dir: '/repo/c', ecosystem: 'sbt', status: 'skippedDisabled' },
      { dir: '/repo/d', ecosystem: 'maven', status: 'skippedCovered' },
    ])

    expect(await run('upload')).toEqual({
      discardedFactsPaths: [],
      factsOnlyTypes: ['maven'],
      factsPaths: ['/repo/a/.socket.facts.json'],
      leftOutFailed: false,
    })
  })

  it('makes every discovered ecosystem facts-only, generated or not', async () => {
    mockGenerateRecursiveManifests.mockResolvedValueOnce([
      generated,
      { dir: '/repo/b', ecosystem: 'dotnet', status: 'skippedDisabled' },
      { dir: '/repo/c', ecosystem: 'sbt', status: 'empty' },
    ])

    expect((await run('reachability')).factsOnlyTypes.sort()).toEqual([
      'maven',
      'nuget',
    ])
  })

  it.for<{ message: string; purlTypes?: FactsOnlyTypes }>([
    { message: 'No .NET, Gradle, Maven, or sbt build root was found' },
    { message: 'No .NET build root was found', purlTypes: ['nuget'] },
  ])(
    'proceeds without facts when no build root is discovered: $message',
    async ({ message, purlTypes }) => {
      mockGenerateRecursiveManifests.mockResolvedValueOnce([])

      expect(
        await run('reachability', purlTypes && { purlTypes }),
      ).toBeUndefined()
      expect(mockInfo).toHaveBeenCalledWith(expect.stringContaining(message))
    },
  )

  it.for<{
    continueOnResolutionErrors?: boolean
    error: RegExp
    name: string
    outcomes: object[]
    purlTypes?: FactsOnlyTypes
  }>([
    {
      name: 'no build root produced facts for reachability',
      outcomes: [
        { dir: '/repo/a', ecosystem: 'maven', status: 'empty' },
        { dir: '/repo/b', ecosystem: 'gradle', status: 'skippedDisabled' },
      ],
      error: /Re-enable the builds that socket.json skips/,
    },
    {
      name: 'every build root failed and was left out, for reachability',
      continueOnResolutionErrors: true,
      outcomes: [
        { dir: '/repo/a', ecosystem: 'maven', skipped: true, status: 'failed' },
      ],
      error:
        /Fix the build roots whose builds failed, which --dynamic-sbom-inference-continue-on-resolution-errors left out \(see the warnings above\)\./,
    },
    {
      name: 'the selected ecosystems produced no facts for reachability',
      outcomes: [{ dir: '/repo/a', ecosystem: 'dotnet', status: 'empty' }],
      purlTypes: ['nuget'],
      error: /select other ecosystems with --dynamic-sbom-inference-ecosystems/,
    },
  ])(
    'throws when $name',
    async ({ continueOnResolutionErrors, error, outcomes, purlTypes }) => {
      mockGenerateRecursiveManifests.mockResolvedValueOnce(outcomes)

      await expect(
        run('reachability', {
          ...(purlTypes && { purlTypes }),
          ...(continueOnResolutionErrors && { continueOnResolutionErrors }),
        }),
      ).rejects.toThrow(error)
    },
  )

  it.for<{
    blame: ResolutionFailure['blame']
    continueOnResolutionErrors: boolean
    hint: boolean
  }>([
    { blame: 'project', continueOnResolutionErrors: false, hint: true },
    { blame: 'other', continueOnResolutionErrors: false, hint: false },
    { blame: 'other', continueOnResolutionErrors: true, hint: false },
  ])(
    'throws when a build root failed, blaming $blame, naming the option to go on past it: $hint',
    async ({ blame, continueOnResolutionErrors, hint }) => {
      mockGenerateRecursiveManifests.mockResolvedValueOnce([
        generated,
        {
          blame,
          dir: '/repo/b',
          ecosystem: 'maven',
          skipped: false,
          status: 'failed',
        },
      ])

      const error = await run('reachability', {
        continueOnResolutionErrors,
      }).catch((e: unknown) => e)

      expect(error).toBeInstanceOf(InputError)
      expect((error as InputError).message).toMatch(
        /one or more independent build roots failed/i,
      )
      expect(
        (error as InputError).message.includes(
          '--dynamic-sbom-inference-continue-on-resolution-errors',
        ),
      ).toBe(hint)
    },
  )

  it.for([
    {
      purpose: 'fix',
      outcomes: [{ dir: '/repo/a', ecosystem: 'maven', status: 'empty' }],
    },
    // Without Coana, the roots socket.json skips are not left out of anything.
    {
      purpose: 'upload',
      outcomes: [
        { dir: '/repo/a', ecosystem: 'maven', status: 'skippedDisabled' },
      ],
    },
  ] as const)(
    'lets $purpose proceed quietly without facts',
    async ({ outcomes, purpose }) => {
      mockGenerateRecursiveManifests.mockResolvedValueOnce(outcomes)

      expect((await run(purpose)).factsPaths).toEqual([])
      expect(mockWarn).not.toHaveBeenCalled()
    },
  )

  it.for([
    { purpose: 'upload', warnings: [] },
    { purpose: 'reachability', warnings: [/^The analysis leaves out/] },
  ] as const)(
    'reports for $purpose that it went on past a build root that failed',
    async ({ purpose, warnings }) => {
      mockGenerateRecursiveManifests.mockResolvedValueOnce([
        generated,
        {
          blame: 'project',
          dir: '/repo/b',
          ecosystem: 'maven',
          skipped: true,
          status: 'failed',
        },
      ])

      const result = await run(purpose, { continueOnResolutionErrors: true })

      expect(result).toMatchObject({
        factsPaths: [generated.factsPath],
        leftOutFailed: true,
      })
      expect(mockWarn.mock.calls.map(({ 0: message }) => message)).toEqual(
        warnings.map(warning => expect.stringMatching(warning)),
      )
    },
  )

  it('returns why reachability analysis cannot run to a caller that falls back to a regular scan', async () => {
    mockGenerateRecursiveManifests.mockResolvedValueOnce([
      { dir: '/repo/a', ecosystem: 'maven', skipped: true, status: 'failed' },
    ])

    const result = await run(
      'reachability',
      { continueOnResolutionErrors: true },
      true,
    )

    expect(result).toMatchObject({
      factsPaths: [],
      leftOutFailed: true,
      withoutFacts: {
        cause: expect.stringMatching(
          /^- Fix the build roots whose builds failed, [^]*\n- Or remove --dynamic-sbom-inference /,
        ),
        message:
          'No build root produced Socket facts, which reachability analysis with --dynamic-sbom-inference needs',
      },
    })
    expect(mockWarn).not.toHaveBeenCalled()
  })

  it.for([
    {
      name: 'build roots socket.json skips',
      outcome: { status: 'skippedDisabled' },
      warning: /leaves out the build roots socket.json skips:/,
    },
    {
      name: 'build roots that failed',
      outcome: { skipped: true, status: 'failed' },
      warning:
        /leaves out the build roots that failed, with those they held back:/,
    },
  ])('warns that $name are left out', async ({ outcome, warning }) => {
    mockGenerateRecursiveManifests.mockResolvedValueOnce([
      generated,
      { dir: '/repo/b', ecosystem: 'maven', ...outcome },
    ])

    const result = await run('reachability', {
      continueOnResolutionErrors: true,
      purlTypes: ['maven'],
    })

    expect(result.factsPaths).toEqual([generated.factsPath])
    expect(mockWarn).toHaveBeenCalledWith(expect.stringMatching(warning))
  })
})

describe('warnOfLeftOutManifests', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it.for([
    {
      uploadsOnlySboms: false,
      warning:
        /^The scan reads the manifest files [^]*, except a file whose dependencies another build's Socket facts hold\.$/,
    },
    {
      uploadsOnlySboms: true,
      warning:
        /^The scan leaves out the build roots that failed, [^]*--reach-use-only-pregenerated-sboms, it uploads none of their manifest files\.$/,
    },
  ])(
    'says what the upload does with them, uploading only SBOMs: $uploadsOnlySboms',
    ({ uploadsOnlySboms, warning }) => {
      warnOfLeftOutManifests(uploadsOnlySboms)

      expect(mockWarn).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(warning),
      )
    },
  )
})

describe('withoutDiscardedFacts', () => {
  it('leaves out a discarded facts file, also through a symlinked path', async () => {
    const real = await fs.realpath(
      await fs.mkdtemp(path.join(tmpdir(), 'discarded-facts-')),
    )
    const link = `${real}-link`
    try {
      await fs.symlink(real, link)
      const discarded = path.join(real, 'pom.xml.socket.facts.json')
      const kept = path.join(real, 'app-cli.pom.xml.socket.facts.json')
      await fs.writeFile(discarded, '{}')
      await fs.writeFile(kept, '{}')

      expect(
        await withoutDiscardedFacts(
          [
            path.join(link, 'pom.xml.socket.facts.json'),
            kept,
            path.join(real, 'pom.xml'),
          ],
          [discarded],
        ),
      ).toEqual([kept, path.join(real, 'pom.xml')])
    } finally {
      await fs.rm(link, { force: true })
      await fs.rm(real, { recursive: true, force: true })
    }
  })
})
