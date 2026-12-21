import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { cmdCI } from '../../../../../src/commands/ci/cmd-ci.mts'
import { setCiExitCodePolicy } from '../../../../../src/utils/ci-exit-code.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import { normalizePath } from '../../../../../src/utils/path.mts'

const { analyze, compare, listFullScans, manifestChanges, upload } = vi.hoisted(
  () => ({
    analyze: vi.fn(),
    compare: vi.fn(),
    listFullScans: vi.fn(),
    manifestChanges: vi.fn(),
    upload: vi.fn(),
  }),
)
vi.mock(import('../../../../../src/utils/git.mts'), async original => ({
  ...(await original()),
  getRepoName: async () => 'project',
  gitBranch: async () => 'topic',
  detectDefaultBranch: async () => 'main',
}))
vi.mock('../../../../../src/utils/spawn.mts', () => ({
  // git rev-parse and rev-list both return just the root commit.
  spawn: async () => ({ stdout: 'a'.repeat(40) }),
}))
vi.mock('../../../../../src/commands/ci/fetch-default-org-slug.mts', () => ({
  getDefaultOrgSlug: async () => ({ ok: true, data: 'team' }),
}))
vi.mock('../../../../../src/utils/sdk.mts', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../../src/utils/sdk.mts')
  >()),
  setupSdk: async () => ({ ok: true, data: { listFullScans } }),
}))
vi.mock('../../../../../src/commands/ci/skip-unchanged-manifests.mts', () => ({
  checkCiManifestChanges: manifestChanges,
  hasTrackedManifestInputs: async () => true,
}))
vi.mock(
  '../../../../../src/commands/scan/fetch-supported-scan-file-names.mts',
  () => ({
    fetchSupportedScanFileNames: async () => ({
      ok: true,
      data: {
        npm: {
          manifest: { pattern: 'package.json' },
          lock: { pattern: 'package-lock.json' },
        },
      },
    }),
  }),
)
vi.mock(
  '../../../../../src/commands/scan/perform-reachability-analysis.mts',
  () => ({
    performReachabilityAnalysis: analyze,
  }),
)
vi.mock(
  '../../../../../src/commands/scan/fetch-create-org-full-scan.mts',
  () => ({
    fetchCreateOrgFullScan: upload,
  }),
)
vi.mock('../../../../../src/commands/scan/fetch-diff-scan.mts', () => ({
  fetchDiffScan: compare,
}))
vi.mock('../../../../../src/commands/ci/publish-pr-comments.mts', () => ({
  publishPullRequestComments: vi.fn(),
}))

const regularBase = {
  id: 'regular',
  commit_hash: 'a'.repeat(40),
  scan_type: 'socket',
}
const reachBase = { ...regularBase, id: 'base', scan_type: 'socket_tier1' }

let cwd: string
let manifests: string[]
beforeEach(async () => {
  cwd = await mkdtemp(path.join(tmpdir(), 'socket-ci-reach-'))
  // File discovery returns glob paths with forward slashes on Windows too.
  manifests = ['package.json', 'package-lock.json'].map(name =>
    normalizePath(path.join(cwd, name)),
  )
  await Promise.all(manifests.map(file => writeFile(file, '{}')))
  vi.spyOn(process, 'cwd').mockReturnValue(cwd)
  vi.stubEnv('GITHUB_REF', 'refs/pull/42/merge')
  vi.stubEnv('GITHUB_BASE_REF', 'main')
  vi.stubEnv('GITHUB_BASE_SHA', 'a'.repeat(40))
  vi.stubEnv('GITHUB_EVENT_PATH', '')
  vi.stubEnv('GITHUB_SHA', 'b'.repeat(40))
  vi.stubEnv('GITHUB_REPOSITORY', 'example/project')
  listFullScans.mockResolvedValue({
    success: true,
    data: { results: [regularBase, reachBase] },
  })
  process.exitCode = 0
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllEnvs()
  setCiExitCodePolicy()
  process.exitCode = undefined
  await rm(cwd, { force: true, recursive: true })
})

function mockReport(action: string) {
  upload.mockResolvedValue({ ok: true, data: { id: 'head' } })
  const alert = {
    key: 'finding',
    props: { cveId: 'CVE-2030-0001' },
    action,
    type: 'criticalCVE',
    severity: 'low',
  }
  compare.mockResolvedValue({
    ok: true,
    data: {
      diff_scan: {
        id: 'diff',
        before_full_scan: { id: 'base' },
        after_full_scan: { id: 'head' },
        artifacts: {
          added: [
            {
              id: 'pkg',
              name: 'example',
              type: 'npm',
              version: '1.0.0',
              alerts: [alert],
            },
          ],
          updated: [],
          replaced: [],
          removed: [],
          unchanged: [],
        },
      },
    },
  })
  return alert
}

async function checkPullRequest(...extra: string[]) {
  const log = vi.spyOn(logger, 'log').mockImplementation(() => {})
  await cmdCI.run(
    [
      '--disable-ignore',
      '--json-format',
      'python-v1',
      '--reach',
      '--reach-min-severity',
      'high',
      '--reach-incomplete-analysis-as-error',
      ...extra,
    ],
    import.meta,
    { parentName: 'socket' },
  )
  return JSON.parse(String(log.mock.calls.at(-1)?.[0]))
}

it.each([
  { change: 'index.js', action: 'warn', code: 0, flags: [] },
  {
    change: 'package-lock.json',
    action: 'error',
    code: 1,
    flags: ['--reach-fallback-to-regular-scan'],
  },
])(
  'checks reach after a change to $change and follows policy',
  async ({ action, change, code, flags }) => {
    await writeFile(
      path.join(cwd, change),
      change === 'index.js' ? 'export default 1' : '{"lockfileVersion":3}',
    )
    const facts = path.join(cwd, '.socket.facts.json')
    analyze.mockImplementation(async () => {
      await writeFile(facts, '{}')
      return { ok: true, data: { reachabilityReport: facts } }
    })
    const alert = mockReport(action)
    const report = await checkPullRequest(...flags)
    expect(manifestChanges).not.toHaveBeenCalled()
    expect(listFullScans).toHaveBeenCalledExactlyOnceWith(
      'team',
      expect.objectContaining({
        commit_hash: 'a'.repeat(40),
        scan_type: 'socket_tier1',
      }),
    )
    expect(compare).toHaveBeenCalledWith(
      expect.objectContaining({ id1: 'base', id2: 'head' }),
    )
    expect(analyze).toHaveBeenCalledWith(
      expect.objectContaining({
        packagePaths: expect.arrayContaining(manifests),
        reachabilityOptions: expect.objectContaining({
          reachMinSeverity: 'high',
          reachIncompleteAnalysisAsError: true,
        }),
      }),
    )
    expect(upload).toHaveBeenCalledWith(
      expect.arrayContaining([...manifests, facts + '.br']),
      'team',
      expect.objectContaining({ scanType: 'socket_tier1' }),
      expect.anything(),
    )
    expect(report.new_alerts).toMatchObject([alert])
    expect(process.exitCode).toBe(code)
  },
)

it('stops before upload on a partial check', async () => {
  analyze.mockResolvedValue({ ok: false, message: 'Analysis incomplete' })
  const report = await checkPullRequest()
  expect(upload).not.toHaveBeenCalled()
  expect(report.error.message).toBe('Analysis incomplete')
  expect(process.exitCode).toBe(3)
})

it('still reports alerts if reach fails with blocking off', async () => {
  analyze.mockResolvedValue({ ok: false, message: 'Analysis incomplete' })
  const alert = mockReport('error')
  const report = await checkPullRequest('--disable-blocking')
  expect(upload).toHaveBeenCalledWith(
    expect.arrayContaining(manifests),
    'team',
    expect.objectContaining({ scanType: 'socket' }),
    expect.anything(),
  )
  expect(compare).toHaveBeenCalledWith(
    expect.objectContaining({ id1: 'regular', id2: 'head' }),
  )
  expect(report.new_alerts).toMatchObject([alert])
  expect(process.exitCode).toBe(0)
})

it('checks the reach base before analysis when fallback is off', async () => {
  listFullScans.mockResolvedValue({
    success: true,
    data: { results: [regularBase] },
  })
  const report = await checkPullRequest()
  expect(analyze).not.toHaveBeenCalled()
  expect(upload).not.toHaveBeenCalled()
  expect(report.error.message).toBe('No matching PR scan baseline found')
  expect(process.exitCode).toBe(3)
})

it('falls back when the base has only a regular scan', async () => {
  listFullScans.mockResolvedValue({
    success: true,
    data: { results: [regularBase] },
  })
  analyze.mockResolvedValue({ ok: false, message: 'Analysis incomplete' })
  mockReport('error')
  await checkPullRequest('--reach-fallback-to-regular-scan')
  expect(listFullScans).toHaveBeenCalledExactlyOnceWith(
    'team',
    expect.objectContaining({ scan_type: 'socket' }),
  )
  expect(compare).toHaveBeenCalledWith(
    expect.objectContaining({ id1: 'regular', id2: 'head' }),
  )
  expect(process.exitCode).toBe(1)
})

it('keeps an explicit scan ID when reach falls back to a regular scan', async () => {
  analyze.mockResolvedValue({ ok: false, message: 'Analysis incomplete' })
  mockReport('warn')

  await checkPullRequest(
    '--reach-fallback-to-regular-scan',
    '--base-scan-id',
    'pinned-scan',
  )

  expect(listFullScans).not.toHaveBeenCalled()
  expect(compare).toHaveBeenCalledWith(
    expect.objectContaining({ id1: 'pinned-scan', id2: 'head' }),
  )
})

it('stops before uploading a fallback scan without a regular base', async () => {
  listFullScans.mockResolvedValue({
    success: true,
    data: { results: [reachBase] },
  })
  analyze.mockResolvedValue({ ok: false, message: 'Analysis incomplete' })
  mockReport('error')
  const report = await checkPullRequest('--disable-blocking')
  expect(upload).not.toHaveBeenCalled()
  expect(compare).not.toHaveBeenCalled()
  expect(report.error.message).toBe('No matching PR scan baseline found')
  expect(process.exitCode).toBe(0)
})

it('rejects a reach folder that looks like an option', async () => {
  await mkdir(path.join(cwd, '-app'))
  await expect(
    checkPullRequest('--workspace-name', 'app', '--sub-path=-app'),
  ).rejects.toThrow('Reach folder names cannot start with a dash.')
  expect(analyze).not.toHaveBeenCalled()
})

it('checks an app and shared code once under one base', async () => {
  await Promise.all(
    ['app', 'lib', 'other'].map(async dir => {
      await mkdir(path.join(cwd, dir))
      await writeFile(path.join(cwd, dir, 'package.json'), '{}')
    }),
  )
  const facts = path.join(cwd, '.socket.facts.json')
  analyze.mockImplementation(async () => {
    await writeFile(facts, '{}')
    return { ok: true, data: { reachabilityReport: facts } }
  })
  mockReport('warn')
  await checkPullRequest(
    '--workspace-name',
    'api',
    '--sub-path',
    'app',
    '--sub-path',
    'lib',
    '--sub-path',
    'lib',
    '--exclude-paths',
    'vendor/**',
  )
  expect(analyze).toHaveBeenCalledTimes(1)
  expect(analyze).toHaveBeenCalledWith(
    expect.objectContaining({
      target: '.',
      includeDirs: ['app/**', 'lib/**'],
      reachabilityOptions: expect.objectContaining({
        reachExcludePaths: ['app/vendor/**', 'lib/vendor/**'],
      }),
    }),
  )
  const files: string[] = analyze.mock.calls[0]![0].packagePaths
  expect(
    files.map(file => normalizePath(path.relative(cwd, file))).sort(),
  ).toEqual(['app/package.json', 'lib/package.json'])
  expect(compare).toHaveBeenCalledTimes(1)
})

it.each(['.', 'apps/web', 'apps/[web]'])(
  'skips vendor files for discovery and reach in %s',
  async root => {
    const dir = path.join(cwd, root)
    await rm(path.join(cwd, 'package-lock.json'))
    await mkdir(path.join(dir, 'vendor'), { recursive: true })
    await Promise.all(
      ['package.json', 'vendor/package.json'].map(file =>
        writeFile(path.join(dir, file), '{}'),
      ),
    )
    const facts = path.join(cwd, '.socket.facts.json')
    analyze.mockImplementation(async () => {
      await writeFile(facts, '{}')
      return { ok: true, data: { reachabilityReport: facts } }
    })
    mockReport('warn')
    const flags =
      root === '.' ? [] : ['--workspace-name', 'web', '--sub-path', root]
    await checkPullRequest('--exclude-paths', 'vendor/**', ...flags)
    expect(analyze).toHaveBeenCalledWith(
      expect.objectContaining({
        target: root,
        reachabilityOptions: expect.objectContaining({
          reachExcludePaths: ['vendor/**'],
        }),
      }),
    )
    const files = upload.mock.calls[0]![0] as string[]
    expect(
      files.map(file => path.relative(cwd, path.resolve(cwd, file))),
    ).toEqual([path.join(root, 'package.json'), '.socket.facts.json.br'])
  },
)

it.each(['diff', 'full'] as const)('writes %s SARIF', async scope => {
  const facts = path.join(cwd, '.socket.facts.json')
  const file = path.join(cwd, 'full.sarif')
  analyze.mockImplementation(async () => {
    await writeFile(facts, JSON.stringify({ components: [] }))
    return { ok: true, data: { reachabilityReport: facts } }
  })
  mockReport('error')
  await checkPullRequest(
    '--sarif-file',
    file,
    '--sarif-scope',
    scope,
    ...(scope === 'full' ? ['--sarif-grouping', 'alert'] : []),
  )
  expect(process.exitCode).toBe(1)
  expect(JSON.parse(await readFile(file, 'utf8')).runs[0].results).toHaveLength(
    scope === 'full' ? 0 : 1,
  )
})

it.each(['reachable', 'unreachable'])(
  'keeps the verdict for a %s SARIF finding',
  async type => {
    const facts = path.join(cwd, '.socket.facts.json')
    const file = path.join(cwd, 'alerts.sarif')
    analyze.mockImplementation(async () => {
      await writeFile(
        facts,
        JSON.stringify({
          components: [
            {
              name: 'example',
              type: 'npm',
              version: '1.0.0',
              vulnerabilities: [{ cveId: 'CVE-2030-0001' }],
              reachability: [
                { cve_id: 'CVE-2030-0001', reachability: [{ type }] },
              ],
            },
          ],
        }),
      )
      return { ok: true, data: { reachabilityReport: facts } }
    })
    mockReport('error')
    await checkPullRequest(
      '--sarif-file',
      file,
      '--sarif-reachability',
      'reachable',
    )
    expect(process.exitCode).toBe(1)
    expect(
      JSON.parse(await readFile(file, 'utf8')).runs[0].results,
    ).toHaveLength(type === 'reachable' ? 1 : 0)
  },
)

it('keeps separate facts for each job and protects an existing file', async () => {
  const outputs = new Set<string>()
  analyze.mockImplementation(async ({ outputPath }: { outputPath: string }) => {
    outputs.add(outputPath)
    await writeFile(outputPath, JSON.stringify({ job: outputs.size }))
    return { ok: true, data: { reachabilityReport: outputPath } }
  })
  mockReport('warn')
  const one = path.join(cwd, 'one.json')
  await checkPullRequest('--reach-output-file', one)
  await checkPullRequest('--reach-output-file', path.join(cwd, 'two.json'))
  await checkPullRequest('--reach-output-file', one)
  const [files, , , { cwd: uploadRoot }] = upload.mock.calls[0]!
  expect(
    files.map((file: string) => path.relative(uploadRoot, file)),
  ).toContain('.socket.facts.json.br')
  expect(outputs.size).toBe(3)
  expect(await readFile(path.join(cwd, 'one.json'), 'utf8')).toBe('{"job":1}')
  expect(await readFile(path.join(cwd, 'two.json'), 'utf8')).toBe('{"job":2}')
  expect(process.exitCode).toBe(3)
})

const runReachPreview = (...args: string[]) =>
  cmdCI.run(
    ['--dry-run', '--reach-min-severity', 'high', ...args],
    import.meta,
    { parentName: 'socket' },
  )

it('only reads trusted reach settings on request and honors --no-reach', async () => {
  await writeFile(
    path.join(cwd, 'socket.json'),
    JSON.stringify({ defaults: { ci: { reach: true } } }),
  )
  await expect(runReachPreview()).rejects.toThrow('requires --reach')
  await expect(runReachPreview('--use-ci-defaults')).resolves.toBeUndefined()
  await expect(
    runReachPreview('--use-ci-defaults', '--reach=false'),
  ).rejects.toThrow('requires --reach')
  await expect(
    runReachPreview('--use-ci-defaults', '--branch=--no-reach'),
  ).resolves.toBeUndefined()
  await expect(
    runReachPreview('--use-ci-defaults', '--no-reach'),
  ).rejects.toThrow('requires --reach')
})

it.each([
  [{}, 'Set defaults.ci in socket.json'],
  [
    { defaults: { ci: { reach: 'yes' } } },
    'Expected true or false for defaults.ci.reach',
  ],
])(
  'rejects missing or invalid saved CI settings',
  async (settings, message) => {
    await writeFile(path.join(cwd, 'socket.json'), JSON.stringify(settings))
    await expect(runReachPreview('--use-ci-defaults')).rejects.toThrow(message)
    expect(upload).not.toHaveBeenCalled()
  },
)

it('resolves saved folders from the config directory', async () => {
  await mkdir(path.join(cwd, 'nested'))
  await mkdir(path.join(cwd, 'web'))
  await writeFile(
    path.join(cwd, 'socket.json'),
    JSON.stringify({
      defaults: { ci: { reach: true, subPath: ['web'], workspaceName: 'app' } },
    }),
  )
  vi.spyOn(process, 'cwd').mockReturnValue(path.join(cwd, 'nested'))
  await expect(runReachPreview('--use-ci-defaults')).resolves.toBeUndefined()
})

it.each([
  {
    flags: ['--base-scan-id=existing', '--base-commit-sha=abc'],
    message: 'Use either --base-scan-id or --base-commit-sha.',
  },
  { flags: ['--base-scan-id= '], message: 'Pass a full scan ID' },
  { flags: ['--base-commit-sha=abc'], message: 'Pass a full Git commit SHA' },
  {
    flags: ['--baseline-strategy=unknown'],
    message: 'must be pr-base or repo-head',
  },
  { flags: ['--exit-code-on-api-error=256'], message: 'integer from 0 to 255' },
  { flags: ['--repo=owner/name'], message: 'repository slug without an owner' },
  { flags: ['--workspace= '], message: 'Pass a Socket workspace' },
  { flags: ['--branch= '], message: 'Pass a branch name' },
  { flags: ['--commit-sha= '], message: 'Pass a commit SHA' },
  {
    flags: ['--default-branch', '--no-default-branch'],
    message: 'Use either --default-branch or --no-default-branch.',
  },
  { flags: ['--json-format=unknown'], message: 'must be python-v1' },
  {
    flags: ['--workspace-name=web', '--sub-path=.', '.'],
    message: 'Use --sub-path for each scan directory.',
  },
  {
    flags: ['--ignore-authorization=unknown'],
    message: 'must be enforce, strict, or off',
  },
])('fails before scanning when $message', async ({ flags, message }) => {
  const fail = vi.spyOn(logger, 'fail').mockReturnValue(logger)
  await cmdCI.run(flags, import.meta, { parentName: 'socket' })
  expect(fail).toHaveBeenCalledWith(expect.stringContaining(message))
  expect(process.exitCode).toBe(2)
  expect(listFullScans).not.toHaveBeenCalled()
  expect(upload).not.toHaveBeenCalled()
})

it.each([
  {
    flags: ['--legal-format=unknown'],
    message: '--legal-format must be socket or fossa',
  },
  {
    flags: ['--reach-analysis-timeout=120'],
    message: 'Add --reach to use --reach-* options',
  },
])(
  'rejects invalid CI options without making requests ($message)',
  async ({ flags, message }) => {
    await expect(
      cmdCI.run(flags, import.meta, { parentName: 'socket' }),
    ).rejects.toThrow(message)
    expect(listFullScans).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()
  },
)

it('returns before opening a scan in CI dry-run mode', async () => {
  const log = vi.spyOn(logger, 'log').mockReturnValue(logger)
  await cmdCI.run(['--dry-run'], import.meta, { parentName: 'socket' })
  expect(log).toHaveBeenCalledWith(expect.stringContaining('DryRun'))
  expect(listFullScans).not.toHaveBeenCalled()
  expect(upload).not.toHaveBeenCalled()
})
