import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { outputManifestDynamicSbomInference } from '../../../../../src/commands/manifest/output-manifest-dynamic-sbom-inference.mts'
import { logger } from '../../../../../src/utils/logger.mts'

import type { RecursiveManifestOutcome } from '../../../../../src/commands/manifest/generate-recursive-manifests.mts'

const outcomes: RecursiveManifestOutcome[] = [
  {
    dir: 'reactor',
    ecosystem: 'maven',
    status: 'generated',
    factsPath: 'reactor/pom.xml.socket.facts.json',
  },
  {
    dir: 'reactor/member',
    ecosystem: 'maven',
    status: 'skippedCovered',
    skipped: true,
  },
  {
    dir: 'another',
    ecosystem: 'gradle',
    status: 'aborted',
    abortedBy: ['one', 'two'],
  },
  {
    dir: 'disabled',
    ecosystem: 'dotnet',
    status: 'skippedDisabled',
    skipped: true,
  },
]
let originalExitCode: typeof process.exitCode

beforeEach(() => {
  originalExitCode = process.exitCode
  process.exitCode = 0
  vi.spyOn(logger, 'log').mockReturnValue(logger)
  vi.spyOn(logger, 'fail').mockReturnValue(logger)
})

afterEach(() => {
  process.exitCode = originalExitCode
  vi.restoreAllMocks()
})

it('reports the roots and facts paths without repeating covered reactor members', async () => {
  await outputManifestDynamicSbomInference(
    { ok: true, data: outcomes },
    'markdown',
  )
  const text = vi.mocked(logger.log).mock.lastCall![0]
  expect(text).toContain('# Dynamic SBOM inference')
  expect(text).toContain('Generated 1 Socket facts file(s).')
  expect(text).toContain('reactor/pom.xml.socket.facts.json')
  expect(text).toContain('held back by one and two')
  expect(text).toContain('(left out)')
  expect(text).not.toContain('reactor/member')
})

it('retains partial outcomes on failure and sets the supplied exit code', async () => {
  await outputManifestDynamicSbomInference(
    {
      ok: false,
      data: outcomes,
      message: 'Build failed',
      code: 4,
    },
    'text',
  )
  expect(process.exitCode).toBe(4)
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('Build failed'),
  )
  expect(logger.log).toHaveBeenCalledWith(
    expect.stringContaining('Generated 1 Socket facts file(s).'),
  )
})

it('exposes covered members and skipped roots in machine-readable output', async () => {
  await outputManifestDynamicSbomInference({ ok: true, data: outcomes }, 'json')
  expect(JSON.parse(vi.mocked(logger.log).mock.lastCall![0])).toEqual({
    ok: true,
    data: outcomes,
  })
})

it('renders the empty project count without a blank table', async () => {
  await outputManifestDynamicSbomInference(
    { ok: true, data: [], message: 'No supported projects' },
    'text',
  )
  expect(logger.log).toHaveBeenCalledExactlyOnceWith(
    'No supported projects\nGenerated 0 Socket facts file(s).',
  )
})
