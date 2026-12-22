/**
 * Regression tests for performReachabilityAnalysis facts-file resolution.
 *
 * Test Coverage:
 * - When the scan `cwd` differs from `process.cwd()` (e.g. the
 *   `--cwd <dir>` flag), the full application reachability scan id must be read from the
 *   facts file Coana actually wrote at `<cwd>/.socket.facts.json`, not from a
 *   relative path resolved against `process.cwd()`.
 * - Coana is never spawned without `--manifests-tar-hash`; a missing hash is a
 *   hard failure rather than a silent fall back to Docker mode.
 *
 * Related Files:
 * - perform-reachability-analysis.mts (implementation)
 * - utils/coana.mts (extractTier1ReachabilityScanId — exercised for real)
 */

import {
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { performReachabilityAnalysis } from '../../../../../src/commands/scan/perform-reachability-analysis.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import { Spinner } from '../../../../../src/utils/spinner.mts'
import {
  makeDynamicSbomInference,
  makeReachabilityOptions,
} from '../../../../reachability-options.mts'

import type {
  ReachabilityAnalysisOptions,
  ReachabilityOptions,
} from '../../../../../src/commands/scan/perform-reachability-analysis.mts'

// The manifest upload is mandatory, so every call below runs through it and
// gets this tar hash back.
const TEST_ORG_SLUG = 'test-org'
const TEST_PACKAGE_PATHS = ['package.json']
const TEST_TAR_HASH = 'test-tar-hash'

const {
  mockFetchOrganization,
  mockHandleApiCall,
  mockHasEnterpriseOrgPlan,
  mockSetupSdk,
  mockSpawnCoana,
} = vi.hoisted(() => ({
  mockFetchOrganization: vi.fn(),
  mockHandleApiCall: vi.fn(async () => ({
    ok: true,
    data: { tarHash: 'test-tar-hash' },
  })),
  mockHasEnterpriseOrgPlan: vi.fn(),
  mockSetupSdk: vi.fn(async () => ({
    ok: true,
    data: { uploadManifestFiles: vi.fn() },
  })),
  mockSpawnCoana: vi.fn(),
}))

vi.mock(
  '../../../../../src/commands/organization/fetch-organization-list.mts',
  () => ({
    fetchOrganization: mockFetchOrganization,
  }),
)

vi.mock('../../../../../src/utils/organization.mts', () => ({
  hasEnterpriseOrgPlan: mockHasEnterpriseOrgPlan,
}))

vi.mock('../../../../../src/utils/coana/release.mts', () => ({
  spawnCoana: mockSpawnCoana,
}))

// Stubbed to keep the heavy SDK / API import chains out of the test.
vi.mock('../../../../../src/utils/sdk.mts', () => ({
  setupSdk: mockSetupSdk,
}))

vi.mock('../../../../../src/utils/api.mts', () => ({
  handleApiCall: mockHandleApiCall,
}))

vi.mock('../../../../../src/utils/terminal-link.mts', () => ({
  socketDevLink: vi.fn((text: string) => text),
}))

vi.mock('../../../../../src/constants.mts', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../../src/constants.mts')
  >()),
  COANA_CLI_VERSION: 'test',
}))

vi.mock('../../../../../src/utils/logger.mts', () => ({
  logger: {
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
}))

describe('performReachabilityAnalysis facts-file resolution', () => {
  let scanCwd: string

  beforeEach(() => {
    vi.clearAllMocks()
    mockFetchOrganization.mockResolvedValue({
      ok: true,
      data: { organizations: {} },
    })
    mockHasEnterpriseOrgPlan.mockReturnValue(true)
    mockSpawnCoana.mockResolvedValue({ ok: true, data: '' })
    // A scan cwd that is intentionally NOT process.cwd().
    scanCwd = mkdtempSync(path.join(tmpdir(), 'socket-rea495-'))
  })

  afterEach(() => {
    rmSync(scanCwd, { force: true, recursive: true })
  })

  it('extracts the full application reachability scan id from the facts file under the scan cwd, not process.cwd()', async () => {
    // Coana (mocked) is spawned with `cwd`, so it writes the facts file under
    // the scan cwd. Pre-write it here to stand in for that output.
    writeFileSync(
      path.join(scanCwd, '.socket.facts.json'),
      JSON.stringify({ tier1ReachabilityScanId: 'reach-scan-rea495' }),
    )

    expect(scanCwd).not.toBe(process.cwd())

    const result = await performReachabilityAnalysis({
      cwd: scanCwd,
      orgSlug: TEST_ORG_SLUG,
      packagePaths: TEST_PACKAGE_PATHS,
      reachabilityOptions: makeReachabilityOptions(),
      target: scanCwd,
    })

    expect(mockSpawnCoana).toHaveBeenCalledTimes(1)
    // The Coana spawn must use the scan cwd so its write and our read agree.
    expect(mockSpawnCoana.mock.calls[0]![2]).toMatchObject({ cwd: scanCwd })

    expect(result.ok).toBe(true)
    expect(result.ok && result.data.tier1ReachabilityScanId).toBe(
      'reach-scan-rea495',
    )
    // The returned report path stays cwd-relative for upload / unlink.
    expect(result.ok && result.data.reachabilityReport).toBe(
      '.socket.facts.json',
    )
  })

  it('returns undefined full application reachability scan id when the facts file under cwd has none', async () => {
    writeFileSync(
      path.join(scanCwd, '.socket.facts.json'),
      JSON.stringify({ components: [] }),
    )

    const result = await performReachabilityAnalysis({
      cwd: scanCwd,
      orgSlug: TEST_ORG_SLUG,
      packagePaths: TEST_PACKAGE_PATHS,
      reachabilityOptions: makeReachabilityOptions(),
      target: scanCwd,
    })

    expect(result.ok).toBe(true)
    expect(result.ok && result.data.tier1ReachabilityScanId).toBeUndefined()
  })
})

describe('performReachabilityAnalysis manifests tar hash', () => {
  let scanCwd: string

  beforeEach(() => {
    vi.clearAllMocks()
    mockFetchOrganization.mockResolvedValue({
      ok: true,
      data: { organizations: {} },
    })
    mockHasEnterpriseOrgPlan.mockReturnValue(true)
    mockSpawnCoana.mockResolvedValue({ ok: true, data: '' })
    scanCwd = mkdtempSync(path.join(tmpdir(), 'socket-reatar-'))
  })

  afterEach(() => {
    rmSync(scanCwd, { force: true, recursive: true })
  })

  it('always passes the uploaded tar hash, --run-without-docker and --disable-analysis-splitting to Coana', async () => {
    await performReachabilityAnalysis({
      cwd: scanCwd,
      orgSlug: TEST_ORG_SLUG,
      packagePaths: TEST_PACKAGE_PATHS,
      reachabilityOptions: makeReachabilityOptions(),
      target: scanCwd,
    })

    const args = mockSpawnCoana.mock.calls[0]![0] as string[]
    expect(args).toContain('--run-without-docker')
    expect(args).toContain('--disable-analysis-splitting')
    expect(args[args.indexOf('--manifests-tar-hash') + 1]).toBe(TEST_TAR_HASH)
  })

  it('uploads build facts but not earlier reachability reports', async () => {
    const uploadManifestFiles = vi.fn()
    mockSetupSdk.mockResolvedValueOnce({
      ok: true,
      data: { uploadManifestFiles },
    })

    await performReachabilityAnalysis({
      cwd: scanCwd,
      orgSlug: TEST_ORG_SLUG,
      outputPath: 'out/report.json',
      packagePaths: [
        'package.json',
        'pom.xml.socket.facts.json',
        'gradle.socket.facts.json',
        '.socket.facts.json',
        'nested/.socket.facts.json',
        path.join(scanCwd, 'out/report.json'),
      ],
      reachabilityOptions: makeReachabilityOptions(),
      target: scanCwd,
    })

    expect(uploadManifestFiles.mock.calls[0]![1]).toEqual([
      'package.json',
      'pom.xml.socket.facts.json',
      'gradle.socket.facts.json',
    ])
  })

  it('refuses to upload a manifest link that resolves outside the scan root', async () => {
    const uploadManifestFiles = vi.fn()
    mockSetupSdk.mockResolvedValueOnce({
      ok: true,
      data: { uploadManifestFiles },
    })
    const outsideDir = mkdtempSync(path.join(tmpdir(), 'socket-outside-'))
    try {
      writeFileSync(path.join(outsideDir, 'secret.txt'), 'outside')
      symlinkSync(
        path.join(outsideDir, 'secret.txt'),
        path.join(scanCwd, 'package.json'),
      )
      const result = await performReachabilityAnalysis({
        cwd: scanCwd,
        orgSlug: TEST_ORG_SLUG,
        packagePaths: ['package.json'],
        reachabilityOptions: makeReachabilityOptions(),
        target: scanCwd,
      })
      expect(result).toMatchObject({
        ok: false,
        message: 'Refusing to upload manifests',
        usageError: true,
        code: 2,
      })
      expect(uploadManifestFiles).not.toHaveBeenCalled()
      expect(mockSpawnCoana).not.toHaveBeenCalled()
    } finally {
      rmSync(outsideDir, { force: true, recursive: true })
    }
  })

  it('fails without spawning Coana when the upload returns no tar hash', async () => {
    mockHandleApiCall.mockResolvedValueOnce({ ok: true, data: {} } as never)

    const result = await performReachabilityAnalysis({
      cwd: scanCwd,
      orgSlug: TEST_ORG_SLUG,
      packagePaths: TEST_PACKAGE_PATHS,
      reachabilityOptions: makeReachabilityOptions(),
      target: scanCwd,
    })

    expect(result.ok).toBe(false)
    expect(mockSpawnCoana).not.toHaveBeenCalled()
  })

  it.each([
    { ok: false, message: 'upload failed' },
    { ok: true, data: {} },
  ])(
    'restores an active spinner after an unusable upload response (%#)',
    async upload => {
      const spinner = new Spinner()
      vi.spyOn(spinner, 'isSpinning', 'get').mockReturnValue(true)
      const start = vi.spyOn(spinner, 'start').mockReturnValue(spinner)
      const stop = vi.spyOn(spinner, 'stop').mockReturnValue(spinner)
      mockHandleApiCall.mockResolvedValueOnce(upload)

      await expect(
        performReachabilityAnalysis({
          cwd: scanCwd,
          orgSlug: TEST_ORG_SLUG,
          packagePaths: TEST_PACKAGE_PATHS,
          reachabilityOptions: makeReachabilityOptions(),
          spinner,
          target: scanCwd,
        }),
      ).resolves.toMatchObject({ ok: false })

      expect(stop).toHaveBeenCalled()
      expect(start).toHaveBeenLastCalledWith()
      expect(mockSpawnCoana).not.toHaveBeenCalled()
    },
  )

  it('returns an authentication error when organization lookup is unauthorized', async () => {
    mockFetchOrganization.mockResolvedValueOnce({
      ok: false,
      message: 'unauthorized',
      data: { code: 401 },
    })

    await expect(
      performReachabilityAnalysis({
        cwd: scanCwd,
        orgSlug: TEST_ORG_SLUG,
        packagePaths: TEST_PACKAGE_PATHS,
        reachabilityOptions: makeReachabilityOptions(),
        target: scanCwd,
      }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Authentication failed',
    })
    expect(mockSetupSdk).not.toHaveBeenCalled()
  })

  it('rejects organizations without an enterprise plan and SDK setup failures', async () => {
    mockHasEnterpriseOrgPlan.mockReturnValueOnce(false)
    await expect(
      performReachabilityAnalysis({
        cwd: scanCwd,
        orgSlug: TEST_ORG_SLUG,
        packagePaths: TEST_PACKAGE_PATHS,
        reachabilityOptions: makeReachabilityOptions(),
        target: scanCwd,
      }),
    ).resolves.toMatchObject({
      ok: false,
      message:
        'Full application reachability analysis requires an enterprise plan',
    })

    const setupFailure = { ok: false, message: 'SDK setup failed' }
    mockSetupSdk.mockResolvedValueOnce(setupFailure as never)
    await expect(
      performReachabilityAnalysis({
        cwd: scanCwd,
        orgSlug: TEST_ORG_SLUG,
        packagePaths: TEST_PACKAGE_PATHS,
        reachabilityOptions: makeReachabilityOptions(),
        target: scanCwd,
      }),
    ).resolves.toBe(setupFailure)
  })

  it('returns organization lookup and manifest upload failures', async () => {
    const orgFailure = { ok: false, message: 'organization unavailable' }
    mockFetchOrganization.mockResolvedValueOnce(orgFailure)
    await expect(
      performReachabilityAnalysis({
        cwd: scanCwd,
        orgSlug: TEST_ORG_SLUG,
        packagePaths: TEST_PACKAGE_PATHS,
        reachabilityOptions: makeReachabilityOptions(),
        target: scanCwd,
      }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Unable to verify plan permissions',
    })

    const uploadFailure = { ok: false, message: 'upload failed' }
    mockHandleApiCall.mockResolvedValueOnce(uploadFailure as never)
    await expect(
      performReachabilityAnalysis({
        cwd: scanCwd,
        orgSlug: TEST_ORG_SLUG,
        packagePaths: TEST_PACKAGE_PATHS,
        reachabilityOptions: makeReachabilityOptions(),
        target: scanCwd,
      }),
    ).resolves.toBe(uploadFailure)
    expect(mockSpawnCoana).not.toHaveBeenCalled()
  })
})

async function coanaArgsFor(
  cwd: string,
  reachabilityOptions: Partial<ReachabilityOptions>,
  options: Partial<ReachabilityAnalysisOptions> = {},
): Promise<string[]> {
  await performReachabilityAnalysis({
    cwd,
    orgSlug: TEST_ORG_SLUG,
    packagePaths: TEST_PACKAGE_PATHS,
    reachabilityOptions: {
      ...makeReachabilityOptions(),
      ...reachabilityOptions,
    },
    target: cwd,
    ...options,
  })
  return mockSpawnCoana.mock.calls[0]![0] as string[]
}

function factsOnlyArgs(args: string[]): string[] {
  return args.flatMap((arg, i) =>
    arg === '--use-only-socket-facts-artifacts' ? [arg, args[i + 1]!] : [],
  )
}

describe('performReachabilityAnalysis flag forwarding', () => {
  let scanCwd: string

  beforeEach(() => {
    vi.clearAllMocks()
    mockFetchOrganization.mockResolvedValue({
      ok: true,
      data: { organizations: {} },
    })
    mockHasEnterpriseOrgPlan.mockReturnValue(true)
    mockSpawnCoana.mockResolvedValue({ ok: true, data: '' })
    scanCwd = mkdtempSync(path.join(tmpdir(), 'socket-reaf-'))
  })

  afterEach(() => {
    rmSync(scanCwd, { force: true, recursive: true })
  })

  it('forwards unit-bearing values to Coana verbatim', async () => {
    const args = await coanaArgsFor(scanCwd, {
      reachAnalysisTimeout: '90s',
      reachAnalysisMemoryLimit: '8GB',
    })
    expect(args).toContain('--analysis-timeout')
    expect(args[args.indexOf('--analysis-timeout') + 1]).toBe('90s')
    expect(args).toContain('--memory-limit')
    expect(args[args.indexOf('--memory-limit') + 1]).toBe('8GB')
  })

  it('omits both flags for empty values so Coana applies its defaults', async () => {
    const args = await coanaArgsFor(scanCwd, {
      reachAnalysisTimeout: '',
      reachAnalysisMemoryLimit: '',
    })
    expect(args).not.toContain('--analysis-timeout')
    expect(args).not.toContain('--memory-limit')
  })

  it('omits flags for zero-magnitude values (back-compat sentinel)', async () => {
    const args = await coanaArgsFor(scanCwd, {
      reachAnalysisTimeout: '0',
      reachAnalysisMemoryLimit: '0',
    })
    expect(args).not.toContain('--analysis-timeout')
    expect(args).not.toContain('--memory-limit')
  })

  it.each(['info', 'low', 'moderate', 'high', 'critical'] as const)(
    'passes %s as the minimum severity to Coana',
    async reachMinSeverity => {
      const args = await coanaArgsFor(scanCwd, { reachMinSeverity })
      const index = args.indexOf('--min-severity')
      expect(args.slice(index, index + 2)).toEqual([
        '--min-severity',
        reachMinSeverity,
      ])
    },
  )

  it('leaves severity unrestricted by default', async () => {
    expect(await coanaArgsFor(scanCwd, {})).not.toContain('--min-severity')
  })

  it('passes --reach-advisories to Coana as --ghsas', async () => {
    const args = await coanaArgsFor(scanCwd, {
      reachAdvisories: ['GHSA-35jh-r3h4-6jhm', 'GHSA-r5fr-rjxr-66jc'],
    })
    const ghsasIndex = args.indexOf('--ghsas')
    expect(args.slice(ghsasIndex + 1, ghsasIndex + 3)).toEqual([
      'GHSA-35jh-r3h4-6jhm',
      'GHSA-r5fr-rjxr-66jc',
    ])
  })

  it('omits --ghsas when no advisories are given', async () => {
    const args = await coanaArgsFor(scanCwd, { reachAdvisories: [] })
    expect(args).not.toContain('--ghsas')
  })
})

describe('performReachabilityAnalysis --use-only-socket-facts-artifacts gating', () => {
  let scanCwd: string

  beforeEach(() => {
    vi.clearAllMocks()
    mockFetchOrganization.mockResolvedValue({
      ok: true,
      data: { organizations: {} },
    })
    mockHasEnterpriseOrgPlan.mockReturnValue(true)
    mockSpawnCoana.mockResolvedValue({ ok: true, data: '' })
    scanCwd = mkdtempSync(path.join(tmpdir(), 'socket-reamvomsf-'))
  })

  afterEach(() => {
    rmSync(scanCwd, { force: true, recursive: true })
  })

  const sidecar = [
    { factsFile: '/repo/reactor/.socket.facts.json', stateDir: '/work/r' },
  ]

  it.for([
    {
      name: 'names every facts-only type next to the sidecar',
      factsOnlyTypes: ['maven', 'nuget'],
      socketFactsSidecar: sidecar,
      expected: ['--use-only-socket-facts-artifacts', 'maven,nuget'],
      expectedSidecar: sidecar,
    },
    {
      name: 'writes an empty sidecar when facts-only types come without entries',
      factsOnlyTypes: ['maven'],
      socketFactsSidecar: undefined,
      expected: ['--use-only-socket-facts-artifacts', 'maven'],
      expectedSidecar: [],
    },
    {
      name: 'passes no facts-only flag without facts-only types, even with a sidecar',
      factsOnlyTypes: undefined,
      socketFactsSidecar: sidecar,
      expected: [],
      expectedSidecar: sidecar,
    },
  ] as const)(
    '$name',
    async ({
      expected,
      expectedSidecar,
      factsOnlyTypes,
      socketFactsSidecar,
    }) => {
      let sidecarAtSpawn: unknown
      mockSpawnCoana.mockImplementationOnce(async (args: string[]) => {
        const sidecarPath = args[args.indexOf('--socket-facts-sidecar') + 1]!
        sidecarAtSpawn = JSON.parse(readFileSync(sidecarPath, 'utf8'))
        return { ok: true, data: '' }
      })

      const args = await coanaArgsFor(
        scanCwd,
        {},
        { factsOnlyTypes, socketFactsSidecar },
      )

      expect(factsOnlyArgs(args)).toEqual(expected)
      expect(sidecarAtSpawn).toEqual(expectedSidecar)
    },
  )

  it('writes no sidecar without facts-only types or sidecar entries', async () => {
    const args = await coanaArgsFor(scanCwd, {
      dynamicSbomInference: makeDynamicSbomInference(),
    })
    expect(args).not.toContain('--socket-facts-sidecar')
  })
})

describe('performReachabilityAnalysis spawn options', () => {
  let scanCwd: string

  beforeEach(() => {
    vi.clearAllMocks()
    mockFetchOrganization.mockResolvedValue({
      ok: true,
      data: { organizations: {} },
    })
    mockHasEnterpriseOrgPlan.mockReturnValue(true)
    mockSpawnCoana.mockResolvedValue({ ok: true, data: '' })
    scanCwd = mkdtempSync(path.join(tmpdir(), 'socket-rea-spawn-'))
    writeFileSync(
      path.join(scanCwd, '.socket.facts.json'),
      JSON.stringify({ components: [] }),
    )
  })

  afterEach(() => {
    rmSync(scanCwd, { force: true, recursive: true })
  })

  it('passes the repository name', async () => {
    await performReachabilityAnalysis({
      cwd: scanCwd,
      orgSlug: TEST_ORG_SLUG,
      packagePaths: TEST_PACKAGE_PATHS,
      reachabilityOptions: makeReachabilityOptions(),
      repoName: 'repo',
      target: scanCwd,
    })

    expect(mockSpawnCoana.mock.calls[0]![2].repoName).toBe('repo')
  })

  it('inherits stdio in text output mode', async () => {
    await performReachabilityAnalysis({
      cwd: scanCwd,
      orgSlug: TEST_ORG_SLUG,
      outputKind: 'text',
      packagePaths: TEST_PACKAGE_PATHS,
      reachabilityOptions: makeReachabilityOptions(),
      target: scanCwd,
    })

    expect(mockSpawnCoana.mock.calls[0]![2]).toMatchObject({
      stdio: 'inherit',
    })
  })

  it('defaults to inheriting stdio when no output kind is given', async () => {
    await performReachabilityAnalysis({
      cwd: scanCwd,
      orgSlug: TEST_ORG_SLUG,
      packagePaths: TEST_PACKAGE_PATHS,
      reachabilityOptions: makeReachabilityOptions(),
      target: scanCwd,
    })

    expect(mockSpawnCoana.mock.calls[0]![2]).toMatchObject({
      stdio: 'inherit',
    })
  })

  it('redirects Coana stdout to stderr (fd 2) in json output mode', async () => {
    await performReachabilityAnalysis({
      cwd: scanCwd,
      orgSlug: TEST_ORG_SLUG,
      outputKind: 'json',
      packagePaths: TEST_PACKAGE_PATHS,
      reachabilityOptions: makeReachabilityOptions(),
      target: scanCwd,
    })

    expect(mockSpawnCoana.mock.calls[0]![2]).toMatchObject({
      stdio: ['inherit', 2, 'inherit'],
    })
  })

  it('redirects Coana stdout to stderr (fd 2) in markdown output mode', async () => {
    await performReachabilityAnalysis({
      cwd: scanCwd,
      orgSlug: TEST_ORG_SLUG,
      outputKind: 'markdown',
      packagePaths: TEST_PACKAGE_PATHS,
      reachabilityOptions: makeReachabilityOptions(),
      target: scanCwd,
    })

    expect(mockSpawnCoana.mock.calls[0]![2]).toMatchObject({
      stdio: ['inherit', 2, 'inherit'],
    })
  })

  it('logs and returns Coana failures after restoring an active spinner', async () => {
    const spinner = {
      isSpinning: true,
      start: vi.fn(),
      stop: vi.fn(),
      success: vi.fn(),
      infoAndStop: vi.fn(),
    }
    const failure = { ok: false, message: 'analysis failed' }
    mockSpawnCoana.mockResolvedValueOnce(failure)

    await expect(
      performReachabilityAnalysis({
        cwd: scanCwd,
        orgSlug: TEST_ORG_SLUG,
        packagePaths: TEST_PACKAGE_PATHS,
        reachabilityOptions: makeReachabilityOptions(),
        spinner: spinner as any,
        target: scanCwd,
      }),
    ).resolves.toBe(failure)
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Coana reachability analysis failed'),
    )
    expect(logger.error).toHaveBeenCalledWith('Details: analysis failed')
    expect(spinner.start).toHaveBeenCalled()
  })
})
