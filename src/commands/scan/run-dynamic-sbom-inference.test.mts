import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  runDynamicSbomInference,
  withoutDiscardedFacts,
} from './run-dynamic-sbom-inference.mts'
import { makeDynamicSbomInference } from '../../../test/reachability-options.mts'

import type { DynamicSbomInference } from './reachability-flags.mts'
import type { FactsOnlyTypes } from '../../utils/coana.mts'

const { mockGenerateRecursiveManifests, mockInfo, mockWarn } = vi.hoisted(
  () => ({
    mockGenerateRecursiveManifests: vi.fn(),
    mockInfo: vi.fn(),
    mockWarn: vi.fn(),
  }),
)

vi.mock('../../utils/logger.mts', () => ({
  logger: { info: mockInfo, warn: mockWarn },
}))

vi.mock('../manifest/generate-recursive-manifests.mts', () => ({
  generateRecursiveManifests: mockGenerateRecursiveManifests,
}))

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

function run(purpose: Purpose, overrides?: Partial<DynamicSbomInference>) {
  return runDynamicSbomInference({
    context: { ...context, workDir: workDirFor(purpose) },
    cwd: '/repo',
    excludePaths: ['vendor/**'],
    ...makeDynamicSbomInference(overrides),
  })
}

describe('runDynamicSbomInference', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it.for(['reachability', 'fix', 'upload'] as const)(
    'generates every build root for %s, with the work dir its facts are for',
    async purpose => {
      mockGenerateRecursiveManifests.mockResolvedValueOnce([generated])

      await run(purpose)

      const { skipFailedBuilds, ...inference } = makeDynamicSbomInference()
      expect(mockGenerateRecursiveManifests).toHaveBeenCalledWith({
        context: { ...context, skipFailedBuilds, workDir: workDirFor(purpose) },
        cwd: '/repo',
        excludePaths: ['vendor/**'],
        ...inference,
        verbose: false,
      })
    },
  )

  it.for([true, false])(
    'passes --dynamic-sbom-inference-ignore-unresolved (%s) on to every build',
    async ignoreUnresolved => {
      mockGenerateRecursiveManifests.mockResolvedValueOnce([generated])

      await run('upload', { ignoreUnresolved })

      expect(mockGenerateRecursiveManifests).toHaveBeenCalledWith(
        expect.objectContaining({ ignoreUnresolved }),
      )
    },
  )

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

      expect(await run('reachability', purlTypes && { purlTypes })).toEqual({
        discardedFactsPaths: [],
        factsOnlyTypes: undefined,
        factsPaths: [],
      })
      expect(mockInfo).toHaveBeenCalledWith(expect.stringContaining(message))
    },
  )

  it.for<{
    error: RegExp
    name: string
    outcomes: object[]
    purlTypes?: FactsOnlyTypes
    skipFailedBuilds?: boolean
  }>([
    {
      name: 'a build root failed, naming the option to go on past it',
      outcomes: [
        generated,
        {
          dir: '/repo/b',
          ecosystem: 'maven',
          skipped: false,
          status: 'failed',
        },
      ],
      error: /--dynamic-sbom-inference-skip-failed-builds/,
    },
    {
      name: 'a build root failed that the run did not go on past',
      outcomes: [
        generated,
        {
          dir: '/repo/b',
          ecosystem: 'maven',
          skipped: false,
          status: 'failed',
        },
      ],
      skipFailedBuilds: true,
      error: /one or more independent build roots failed/i,
    },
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
      outcomes: [
        { dir: '/repo/a', ecosystem: 'maven', skipped: true, status: 'failed' },
      ],
      skipFailedBuilds: true,
      error: /Fix the build roots that failed/,
    },
    {
      name: 'the selected ecosystems produced no facts for reachability',
      outcomes: [{ dir: '/repo/a', ecosystem: 'dotnet', status: 'empty' }],
      purlTypes: ['nuget'],
      error: /select other ecosystems with --dynamic-sbom-inference-ecosystems/,
    },
  ])(
    'throws when $name',
    async ({ error, outcomes, purlTypes, skipFailedBuilds }) => {
      mockGenerateRecursiveManifests.mockResolvedValueOnce(outcomes)

      await expect(
        run('reachability', {
          ...(purlTypes && { purlTypes }),
          ...(skipFailedBuilds && { skipFailedBuilds }),
        }),
      ).rejects.toThrow(error)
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
      purlTypes: ['maven'],
      skipFailedBuilds: true,
    })

    expect(result.factsPaths).toEqual([generated.factsPath])
    expect(mockWarn).toHaveBeenCalledWith(expect.stringMatching(warning))
  })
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
