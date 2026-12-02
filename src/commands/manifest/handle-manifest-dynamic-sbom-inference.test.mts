import { describe, expect, it, vi } from 'vitest'

const {
  mockGenerateRecursiveManifests,
  mockOutputManifestDynamicSbomInference,
} = vi.hoisted(() => ({
  mockGenerateRecursiveManifests: vi.fn(),
  mockOutputManifestDynamicSbomInference: vi.fn(),
}))

vi.mock('./generate-recursive-manifests.mts', () => ({
  generateRecursiveManifests: mockGenerateRecursiveManifests,
}))

vi.mock('./output-manifest-dynamic-sbom-inference.mts', () => ({
  outputManifestDynamicSbomInference: mockOutputManifestDynamicSbomInference,
}))

import { handleManifestDynamicSbomInference } from './handle-manifest-dynamic-sbom-inference.mts'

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
      outcomes: [],
      skipFailedBuilds: false,
      result: {
        ok: true,
        message:
          'No Gradle, sbt, Maven or .NET build root was found beneath the given directory.',
      },
    },
    {
      name: 'fails when a discovered build root failed to generate facts',
      outcomes: [
        generated,
        {
          dir: '/repo/service-b',
          ecosystem: 'maven',
          skipped: false,
          status: 'failed',
        },
      ],
      skipFailedBuilds: true,
      result: {
        ok: false,
        code: 1,
        message: 'One or more build roots failed to generate Socket facts.',
      },
    },
    {
      name: 'succeeds, saying so, when the run went on past every failed build root',
      outcomes: [
        generated,
        {
          dir: '/repo/service-b',
          ecosystem: 'maven',
          skipped: true,
          status: 'failed',
        },
        {
          abortedBy: '/repo/service-b/pom.xml',
          dir: '/repo/service-b/module',
          ecosystem: 'maven',
          status: 'aborted',
        },
      ],
      skipFailedBuilds: true,
      result: {
        ok: true,
        message:
          'Left out the build roots that failed, with those they held back.',
      },
    },
    {
      name: 'succeeds when every discovered build root generated facts',
      outcomes: [generated],
      skipFailedBuilds: false,
      result: { ok: true },
    },
  ])('$name', async ({ outcomes, result, skipFailedBuilds }) => {
    mockGenerateRecursiveManifests.mockResolvedValue(outcomes)

    await handleManifestDynamicSbomInference({
      buildTimeout: undefined,
      cwd: '/repo',
      excludePaths: [],
      outputKind: 'json',
      skipFailedBuilds,
      verbose: false,
    })

    expect(mockGenerateRecursiveManifests).toHaveBeenCalledWith(
      expect.objectContaining({ context: { skipFailedBuilds } }),
    )
    expect(mockOutputManifestDynamicSbomInference).toHaveBeenCalledWith(
      { ...result, data: outcomes },
      'json',
    )
  })
})
