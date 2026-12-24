import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { cmdScanDiff } from '../../../../../src/commands/scan/cmd-scan-diff.mts'
import { cmdScanList } from '../../../../../src/commands/scan/cmd-scan-list.mts'
import { cmdScanReach } from '../../../../../src/commands/scan/cmd-scan-reach.mts'
import { cmdScanReport } from '../../../../../src/commands/scan/cmd-scan-report.mts'
import { cmdScanView } from '../../../../../src/commands/scan/cmd-scan-view.mts'
import { handleDiffScan } from '../../../../../src/commands/scan/handle-diff-scan.mts'
import { handleListScans } from '../../../../../src/commands/scan/handle-list-scans.mts'
import { handleScanReach } from '../../../../../src/commands/scan/handle-scan-reach.mts'
import { handleScanReport } from '../../../../../src/commands/scan/handle-scan-report.mts'
import { handleScanView } from '../../../../../src/commands/scan/handle-scan-view.mts'
import { streamScan } from '../../../../../src/commands/scan/stream-scan.mts'
import { SOCKET_WEBSITE_URL } from '../../../../../src/constants.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import { hasDefaultApiToken } from '../../../../../src/utils/sdk.mts'

import type { CliSubcommand } from '../../../../../src/utils/meow-with-subcommands.mts'

vi.mock('../../../../../src/commands/scan/handle-diff-scan.mts', () => ({
  handleDiffScan: vi.fn(),
}))
vi.mock('../../../../../src/commands/scan/handle-list-scans.mts', () => ({
  handleListScans: vi.fn(),
}))
vi.mock('../../../../../src/commands/scan/handle-scan-reach.mts', () => ({
  handleScanReach: vi.fn(),
}))
vi.mock('../../../../../src/commands/scan/handle-scan-report.mts', () => ({
  handleScanReport: vi.fn(),
}))
vi.mock('../../../../../src/commands/scan/handle-scan-view.mts', () => ({
  handleScanView: vi.fn(),
}))
vi.mock('../../../../../src/commands/scan/stream-scan.mts', () => ({
  streamScan: vi.fn(),
}))
vi.mock(import('../../../../../src/utils/sdk.mts'), async original => ({
  ...(await original()),
  hasDefaultApiToken: vi.fn(),
}))

let cwd: string
let previousExitCode: typeof process.exitCode

beforeEach(async () => {
  cwd = await mkdtemp(path.join(tmpdir(), 'socket-scan-report-options-'))
  previousExitCode = process.exitCode
  process.exitCode = 0
  vi.clearAllMocks()
  vi.mocked(hasDefaultApiToken).mockReturnValue(true)
  for (const method of ['fail', 'log'] as const) {
    vi.spyOn(logger, method).mockReturnValue(logger)
  }
})

afterEach(async () => {
  process.exitCode = previousExitCode
  vi.restoreAllMocks()
  await rm(cwd, { force: true, recursive: true })
})

function run(command: CliSubcommand, ...args: string[]) {
  return command.run(
    ['--org=fixture', '--no-interactive', ...args],
    import.meta,
    { parentName: 'socket scan' },
  )
}

it('passes repository, branch and pagination filters to scan list', async () => {
  await run(cmdScanList, 'example', 'dev', '--page=2', '--per-page=5', '--json')
  expect(handleListScans).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      branch: 'dev',
      orgSlug: 'fixture',
      outputKind: 'json',
      page: 2,
      perPage: 5,
      repo: 'example',
    }),
  )
})

it('rejects a duplicate branch selection and legacy repository flags', async () => {
  await run(cmdScanList, 'example', 'dev', '--branch=release')
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('second arg for branch name'),
  )
  await run(cmdScanList, '--repo=example')
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('Legacy flags'),
  )
  expect(handleListScans).not.toHaveBeenCalled()
})

it('uses streaming only for JSON scan views', async () => {
  await run(cmdScanView, 'scan', '--stream')
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('only use --stream when using --json'),
  )
  expect(streamScan).not.toHaveBeenCalled()

  vi.mocked(streamScan).mockResolvedValueOnce({ ok: true, data: undefined })
  await run(cmdScanView, 'scan', 'out.json', '--stream', '--json')
  expect(streamScan).toHaveBeenCalledExactlyOnceWith('fixture', 'scan', {
    file: 'out.json',
  })
  expect(handleScanView).not.toHaveBeenCalled()

  await run(cmdScanView, 'scan', 'out.md', '--markdown')
  expect(handleScanView).toHaveBeenCalledExactlyOnceWith(
    'fixture',
    'scan',
    'out.md',
    'markdown',
  )
})

it('passes the report level, license policy and GitLab destination', async () => {
  await run(
    cmdScanReport,
    'scan',
    'report.md',
    '--markdown',
    '--fold=version',
    '--report-level=error',
    '--license',
    '--short',
    '--enable-gitlab-security',
    '--gitlab-security-file=gitlab.json',
  )
  expect(handleScanReport).toHaveBeenCalledExactlyOnceWith({
    orgSlug: 'fixture',
    scanId: 'scan',
    includeLicensePolicy: true,
    outputKind: 'markdown',
    filepath: 'report.md',
    fold: 'version',
    short: true,
    reportLevel: 'error',
    enableGitlabSecurity: true,
    gitlabSecurityFile: 'gitlab.json',
  })
})

it('rejects missing scans and guards against missing credentials before fetching a report', async () => {
  vi.mocked(hasDefaultApiToken).mockReturnValue(false)
  await run(cmdScanReport)
  expect(process.exitCode).toBe(2)
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('Scan ID to report on'),
  )
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('Socket API token'),
  )

  await run(cmdScanReport, 'scan', '--dry-run')
  expect(logger.log).toHaveBeenCalledWith(expect.stringContaining('DryRun'))
  expect(handleScanReport).not.toHaveBeenCalled()
})

it.each([
  'https://example.org/wrong?token=private',
  'https://user@example.org/dashboard/org/team/sbom/old',
])('rejects a URL that is not a usable scan link', async url => {
  await run(cmdScanDiff, url, 'new')
  expect(handleDiffScan).not.toHaveBeenCalled()
  expect(JSON.stringify(vi.mocked(logger.fail).mock.calls)).not.toContain(url)
})

it('orders the before and after scans from dashboard URLs and enables legal JSON output', async () => {
  const prefix = `${SOCKET_WEBSITE_URL}/dashboard/org/another-team/sbom/`
  await run(
    cmdScanDiff,
    prefix + 'old?keep=yes#view',
    prefix + 'new',
    '--json-format=python-v1',
    '--strict-blocking',
    '--file=diff.json',
    '--legal-format=fossa',
  )
  expect(handleDiffScan).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      file: 'diff.json',
      id1: 'old',
      id2: 'new',
      strictBlocking: true,
      fossa: true,
      licensesFile: 'fossa-sbom.json',
      outputKind: 'json',
      pythonJsonFormat: true,
      pythonJsonContext: { legalMode: true },
      companionPaths: expect.objectContaining({
        jsonFile: 'fossa-analyze.json',
        summaryFile: 'fossa-test.txt',
      }),
    }),
  )
})

it.each([
  { args: ['--json-format=old'], message: 'Supported versioned JSON format' },
  {
    args: ['--sarif', '--markdown'],
    message: '--sarif cannot be combined with --markdown',
  },
  { args: ['--sarif-reachability=reachable'], message: 'requires --sarif' },
  { args: ['--reach-facts=facts.json'], message: '--reach-facts requires' },
  {
    args: ['--json-file=output.json', '--summary-file=./output.json'],
    message: 'different path for each report',
  },
])('rejects incompatible comparison flags $args', async ({ args, message }) => {
  await run(cmdScanDiff, 'old', 'new', ...args)
  expect(process.exitCode).toBe(2)
  expect(logger.fail).toHaveBeenCalledWith(expect.stringContaining(message))
  expect(handleDiffScan).not.toHaveBeenCalled()
})

it('checks explicit reachability facts before requesting the comparison', async () => {
  const filename = path.join(cwd, 'facts.json')
  await writeFile(filename, '{')
  await expect(
    run(
      cmdScanDiff,
      'old',
      'new',
      '--sarif',
      '--sarif-reachability=reachable',
      `--reach-facts=${filename}`,
    ),
  ).rejects.toThrow('The file is not valid JSON')
  expect(handleDiffScan).not.toHaveBeenCalled()
})

it('passes reachability flags for a single directory to the analysis handler', async () => {
  await run(
    cmdScanReach,
    `--cwd=${cwd}`,
    '--reach-ecosystems=npm,pypi',
    '--exclude-paths=fixtures,examples',
    '--reach-concurrency=2',
    '--output=analysis.json',
    '--json',
  )
  expect(handleScanReach).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      cwd,
      orgSlug: 'fixture',
      outputKind: 'json',
      outputPath: 'analysis.json',
      targets: [cwd],
      reachabilityOptions: expect.objectContaining({
        excludePaths: ['fixtures', 'examples'],
        reachConcurrency: 2,
        reachEcosystems: ['npm', 'pypi'],
      }),
    }),
  )
})

it('rejects a non-JSON output and a file instead of a directory', async () => {
  await writeFile(path.join(cwd, 'package.json'), '{}')
  await run(
    cmdScanReach,
    `--cwd=${cwd}`,
    'package.json',
    '--output=analysis.txt',
  )
  expect(process.exitCode).toBe(2)
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('must end with .json'),
  )
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('target must be a directory'),
  )
  expect(handleScanReach).not.toHaveBeenCalled()
})

it('returns the authentication error before starting to stream a scan', async () => {
  const { streamScan: stream } = await vi.importActual<
    typeof import('../../../../../src/commands/scan/stream-scan.mts')
  >('../../../../../src/commands/scan/stream-scan.mts')
  await expect(
    stream('fixture', 'scan', { sdkOpts: { apiToken: '' } }),
  ).resolves.toMatchObject({
    ok: false,
    message: 'Auth Error',
  })
})
