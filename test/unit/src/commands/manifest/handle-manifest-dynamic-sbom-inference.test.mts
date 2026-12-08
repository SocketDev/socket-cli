import { describe, expect, it, vi } from 'vitest'

const {
  mockGenerateRecursiveManifests,
  mockOutputManifestDynamicSbomInference,
} = vi.hoisted(() => ({
  mockGenerateRecursiveManifests: vi.fn(),
  mockOutputManifestDynamicSbomInference: vi.fn(),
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

vi.mock(
  '../../../../../src/commands/manifest/output-manifest-dynamic-sbom-inference.mts',
  () => ({
    outputManifestDynamicSbomInference: mockOutputManifestDynamicSbomInference,
  }),
)

import { handleManifestDynamicSbomInference } from '../../../../../src/commands/manifest/handle-manifest-dynamic-sbom-inference.mts'

const generated = {
  dir: '/repo/service-a',
  ecosystem: 'maven',
  factsPath: '/repo/service-a/.socket.facts.json',
  status: 'generated',
}

describe('handleManifestDynamicSbomInference', () => {
  it.for([
    {
      name: 'succeeds without facts when no build root is found anywhere',
      continueOnResolutionErrors: false,
      outcomes: [],
      result: {
        ok: true,
        message:
          'No .NET, Gradle, Maven, or sbt build root was found beneath the given directory.',
      },
    },
    {
      name: 'fails when Coana or the CLI failed a build root, not naming the option',
      continueOnResolutionErrors: true,
      outcomes: [
        generated,
        {
          blame: 'other',
          dir: '/repo/service-b',
          ecosystem: 'maven',
          skipped: false,
          status: 'failed',
        },
      ],
      result: {
        ok: false,
        code: 1,
        message: 'One or more build roots failed to generate Socket facts.',
      },
    },
    {
      name: "fails when a build root's own build failed, naming the option",
      continueOnResolutionErrors: false,
      outcomes: [
        generated,
        {
          blame: 'project',
          dir: '/repo/service-b',
          ecosystem: 'maven',
          skipped: false,
          status: 'failed',
        },
      ],
      result: {
        ok: false,
        code: 1,
        message: 'One or more build roots failed to generate Socket facts.',
        cause:
          'To leave out a build root whose own build fails and go on with the others, add --continue-on-resolution-errors.',
      },
    },
    {
      name: 'succeeds, saying so, when the run went on past every failed build root',
      continueOnResolutionErrors: true,
      outcomes: [
        generated,
        {
          dir: '/repo/service-b',
          ecosystem: 'maven',
          skipped: true,
          status: 'failed',
        },
        {
          abortedBy: ['/repo/service-b/pom.xml'],
          dir: '/repo/service-b/module',
          ecosystem: 'maven',
          status: 'aborted',
        },
      ],
      result: {
        ok: true,
        message:
          'Left out the build roots that failed, with those they held back.',
      },
    },
    {
      name: 'succeeds when every discovered build root generated facts',
      continueOnResolutionErrors: false,
      outcomes: [generated],
      result: { ok: true },
    },
  ])('$name', async ({ continueOnResolutionErrors, outcomes, result }) => {
    mockGenerateRecursiveManifests.mockResolvedValue(outcomes)

    await handleManifestDynamicSbomInference({
      buildTimeout: undefined,
      continueOnResolutionErrors,
      cwd: '/repo',
      excludePaths: [],
      outputKind: 'json',
      verbose: false,
    })

    expect(mockGenerateRecursiveManifests).toHaveBeenCalledWith(
      expect.objectContaining({ context: { continueOnResolutionErrors } }),
    )
    expect(mockOutputManifestDynamicSbomInference).toHaveBeenCalledWith(
      { ...result, data: outcomes },
      'json',
    )
  })

  it.for(['ignoreUnresolved', 'includeTooling'] as const)(
    'passes %s on to every build',
    async option => {
      mockGenerateRecursiveManifests.mockResolvedValue([generated])

      await handleManifestDynamicSbomInference({
        buildTimeout: undefined,
        continueOnResolutionErrors: false,
        cwd: '/repo',
        excludePaths: [],
        [option]: true,
        outputKind: 'json',
        verbose: false,
      })

      expect(mockGenerateRecursiveManifests).toHaveBeenCalledWith(
        expect.objectContaining({ [option]: true }),
      )
    },
  )
})
