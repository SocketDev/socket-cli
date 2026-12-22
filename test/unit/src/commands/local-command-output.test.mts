import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { cmdJson } from '../../../../src/commands/json/cmd-json.mts'
import { cmdLogin } from '../../../../src/commands/login/cmd-login.mts'
import { cmdManifestDynamicSbomInference } from '../../../../src/commands/manifest/cmd-manifest-dynamic-sbom-inference.mts'
import { cmdManifestSetup } from '../../../../src/commands/manifest/cmd-manifest-setup.mts'
import { cmdOops } from '../../../../src/commands/oops/cmd-oops.mts'
import { outputListScans } from '../../../../src/commands/scan/output-list-scans.mts'
import { outputScanConfigResult } from '../../../../src/commands/scan/output-scan-config-result.mts'
import { outputScanGithub } from '../../../../src/commands/scan/output-scan-github.mts'
import { outputUninstallCompletion } from '../../../../src/commands/uninstall/output-uninstall-completion.mts'
import { DRY_RUN_BAILING_NOW } from '../../../../src/constants.mts'
import { logger } from '../../../../src/utils/logger.mts'

let root: string
let exitCode: typeof process.exitCode

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'socket-cli-local-output-'))
  exitCode = process.exitCode
  process.exitCode = 0
  for (const method of ['error', 'fail', 'info', 'log', 'success'] as const) {
    vi.spyOn(logger, method).mockReturnValue(logger)
  }
})

afterEach(async () => {
  process.exitCode = exitCode
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

it('reports missing and non-file project configuration', async () => {
  await cmdJson.run([root], import.meta, { parentName: 'socket' })
  expect(logger.fail).toHaveBeenCalledWith(expect.stringContaining('Not found'))
  expect(process.exitCode).toBe(1)
  await mkdir(path.join(root, 'socket.json'))
  await cmdJson.run([root], import.meta, { parentName: 'socket' })
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('not a regular file'),
  )
  expect(logger.log).not.toHaveBeenCalled()
})

it('prints the contents of the requested project config', async () => {
  const content = '{"version":1}\n'
  await writeFile(path.join(root, 'socket.json'), content)
  await cmdJson.run([root], import.meta, { parentName: 'socket' })
  expect(logger.log).toHaveBeenCalledExactlyOnceWith(content)
})

function runInference(...args: string[]) {
  return cmdManifestDynamicSbomInference.run(args, import.meta, {
    parentName: 'socket manifest',
  })
}

it('reports an empty project as an empty dynamic SBOM result', async () => {
  await runInference(
    root,
    '--json',
    '--verbose',
    '--continue-on-resolution-errors',
  )
  expect(logger.log).toHaveBeenCalledOnce()
  expect(
    JSON.parse(String(vi.mocked(logger.log).mock.lastCall?.[0])),
  ).toMatchObject({
    ok: true,
    data: [],
    message: expect.stringContaining('build root was found'),
  })
})

it('prints a Markdown summary for an empty project', async () => {
  await runInference(root, '--markdown')
  expect(logger.log).toHaveBeenCalledWith(
    expect.stringContaining('# Dynamic SBOM inference'),
  )
  expect(logger.log).toHaveBeenCalledWith(
    expect.stringContaining('Generated 0 Socket facts file(s).'),
  )
})

it('validates the working directory count in JSON output', async () => {
  await runInference(root, 'another-directory', '--json')
  expect(
    JSON.parse(String(vi.mocked(logger.log).mock.lastCall?.[0])),
  ).toMatchObject({
    ok: false,
    data: expect.stringContaining('accept one DIR'),
  })
  expect(process.exitCode).toBe(2)
})

it('accepts exclusions and a build timeout in verbose dry-run mode', async () => {
  vi.spyOn(logger, 'group').mockReturnValue(logger)
  vi.spyOn(logger, 'groupEnd').mockReturnValue(logger)
  await runInference(
    root,
    '--exclude-paths=vendor',
    '--build-timeout=30s',
    '--dry-run',
    '--verbose',
  )
  expect(logger.log).toHaveBeenCalledWith('- target:', root)
  expect(logger.log).toHaveBeenCalledWith(DRY_RUN_BAILING_NOW)
})

it('prints scan metadata and leaves unknown creation dates blank', async () => {
  const scan = {
    api_url: null,
    branch: 'main',
    created_at: '2026-01-02T12:00:00Z',
    html_report_url: 'https://example.test/scan/example',
    id: 'scan-example',
    integration_repo_url: null,
    integration_type: null,
    organization_id: 'fixture-org',
    organization_slug: 'fixture-org',
    repo: 'fixture-repo',
    repository_id: 'fixture',
    repository_slug: 'fixture-repo',
    updated_at: '2026-01-02T12:00:00Z',
  }
  await outputListScans(
    {
      ok: true,
      data: {
        results: [scan, { ...scan, id: 'unknown-date', created_at: '' }],
      },
    },
    'text',
  )
  const table = String(vi.mocked(logger.log).mock.lastCall?.[0])
  expect(table).toContain(scan.id)
  expect(table).toContain(scan.html_report_url)
  expect(table).toContain('1/2/2026')
  expect(table).toContain('unknown-date')
  expect(table).not.toContain('Invalid Date')
})

it('prints structured scan failures and retains their exit code', async () => {
  await outputListScans(
    { ok: false, message: 'Scan list unavailable', code: 4 },
    'json',
  )
  expect(process.exitCode).toBe(4)
  expect(
    JSON.parse(String(vi.mocked(logger.log).mock.lastCall?.[0])),
  ).toMatchObject({
    ok: false,
    message: 'Scan list unavailable',
    code: 4,
  })
  await outputListScans({ ok: false, message: 'Scan list unavailable' }, 'text')
  expect(process.exitCode).toBe(1)
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('Scan list unavailable'),
  )
})

it('shows how to clear completion and lists entries kept in Bash', async () => {
  await outputUninstallCompletion(
    {
      ok: true,
      data: { action: 'removed', left: ['socket-dev'] },
      message: 'Removed completion from ~/.bashrc',
    },
    'sd',
  )
  expect(logger.log).toHaveBeenCalledWith('Removed completion from ~/.bashrc')
  expect(logger.log).toHaveBeenCalledWith('  complete -r sd')
  expect(logger.log).toHaveBeenCalledWith('  socket-dev')
  await outputUninstallCompletion(
    { ok: false, message: 'Invalid command name' },
    'sd',
  )
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('Invalid command name'),
  )
  expect(process.exitCode).toBe(1)
})

it('prints one structured oops error without throwing', async () => {
  await cmdOops.run(['--json'], import.meta, { parentName: 'socket' })
  expect(process.exitCode).toBe(1)
  expect(logger.log).toHaveBeenCalledOnce()
  expect(
    JSON.parse(String(vi.mocked(logger.log).mock.lastCall?.[0])),
  ).toMatchObject({
    ok: false,
    message: 'Oops',
  })
  expect(logger.fail).not.toHaveBeenCalled()
})

function runOops(...args: string[]) {
  return cmdOops.run(args, import.meta, { parentName: 'socket' })
}

it('respects Markdown, dry-run and explicit throw for intentional errors', async () => {
  await runOops('--dry-run')
  expect(logger.log).toHaveBeenCalledWith(DRY_RUN_BAILING_NOW)
  expect(process.exitCode).toBe(0)
  await runOops('--markdown')
  expect(logger.fail).toHaveBeenCalledWith(expect.stringContaining('Oops'))
  expect(process.exitCode).toBe(1)
  await expect(runOops('--json', '--throw')).rejects.toThrow(
    'This error was intentionally left blank.',
  )
  expect(logger.log).toHaveBeenCalledOnce()
})

it('reports setup failures using the status returned by the command', async () => {
  await outputScanConfigResult({
    ok: false,
    code: 6,
    message: 'Invalid scan settings',
  })
  expect(process.exitCode).toBe(6)
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('Invalid scan settings'),
  )
  expect(logger.log).not.toHaveBeenCalled()
  process.exitCode = 0
  await outputScanConfigResult({ ok: true, data: {} })
  expect(process.exitCode).toBe(0)
  expect(logger.log).toHaveBeenCalledWith('Finished')
})

it('prints GitHub scan results in the selected format', async () => {
  const failure = {
    ok: false,
    message: 'Cannot scan',
    cause: 'Repository unavailable',
  } as const
  await outputScanGithub(failure, 'json')
  expect(
    JSON.parse(String(vi.mocked(logger.log).mock.lastCall?.[0])),
  ).toMatchObject(failure)
  await outputScanGithub(failure, 'text')
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('Repository unavailable'),
  )
  await outputScanGithub({ ok: true, data: {} }, 'text')
  expect(logger.success).toHaveBeenCalledWith('Finished!')
})

it('rejects the API-token prompt without a terminal and still supports previews', async () => {
  await cmdLogin.run(['--dry-run'], import.meta, { parentName: 'socket' })
  expect(logger.log).toHaveBeenCalledWith(DRY_RUN_BAILING_NOW)
  await expect(
    cmdLogin.run(['--api-token'], import.meta, { parentName: 'socket' }),
  ).rejects.toThrow('To enter an API token, use a terminal with prompts on.')
})

it('validates manifest setup exclusions before writing configuration', async () => {
  const context = { parentName: 'socket manifest' }
  await cmdManifestSetup.run([root, '--dry-run'], import.meta, context)
  expect(logger.log).toHaveBeenCalledWith(DRY_RUN_BAILING_NOW)
  await expect(
    cmdManifestSetup.run(
      [root, '--dynamic-sbom-inference', '--exclude-paths=!legacy'],
      import.meta,
      context,
    ),
  ).rejects.toThrow(/pattern|exclu/iu)
  await cmdManifestSetup.run(
    [root, '--dynamic-sbom-inference', '--exclude-paths=legacy'],
    import.meta,
    context,
  )
  expect(logger.log).toHaveBeenCalled()
})
