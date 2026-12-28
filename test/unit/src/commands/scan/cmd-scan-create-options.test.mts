import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import selectPrompt from '@inquirer/select'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { cmdScanCreate } from '../../../../../src/commands/scan/cmd-scan-create.mts'
import { generateUvMemberSboms } from '../../../../../src/commands/scan/generate-uv-member-sboms.mts'
import { handleCreateNewScan } from '../../../../../src/commands/scan/handle-create-new-scan.mts'
import { suggestOrgSlug } from '../../../../../src/commands/scan/suggest-org-slug.mts'
import {
  overrideCachedConfig,
  resetConfigForTesting,
} from '../../../../../src/utils/config.mts'
import { logger } from '../../../../../src/utils/logger.mts'

vi.mock(
  '../../../../../src/commands/scan/generate-uv-member-sboms.mts',
  async original => ({
    ...(await original<
      typeof import('../../../../../src/commands/scan/generate-uv-member-sboms.mts')
    >()),
    generateUvMemberSboms: vi.fn(),
  }),
)
vi.mock('../../../../../src/commands/scan/handle-create-new-scan.mts', () => ({
  handleCreateNewScan: vi.fn(),
}))
vi.mock('../../../../../src/commands/scan/suggest-org-slug.mts', () => ({
  suggestOrgSlug: vi.fn(),
}))

vi.mock('@inquirer/select', async original => ({
  ...(await original<typeof import('@inquirer/select')>()),
  default: vi.fn(),
}))

let cwd: string
let exitCode: typeof process.exitCode

beforeEach(async () => {
  exitCode = process.exitCode
  process.exitCode = 0
  cwd = await mkdtemp(path.join(tmpdir(), 'socket-scan-create-options-'))
  vi.clearAllMocks()
  overrideCachedConfig('{"apiToken":"synthetic"}')
  for (const method of ['error', 'fail', 'info', 'log'] as const) {
    vi.spyOn(logger, method).mockReturnValue(logger)
  }
})

afterEach(async () => {
  process.exitCode = exitCode
  resetConfigForTesting()
  vi.restoreAllMocks()
  await rm(cwd, { force: true, recursive: true })
})

function run(...args: string[]) {
  return cmdScanCreate.run(['--cwd', cwd, ...args], import.meta, {
    parentName: 'socket scan',
  })
}

async function writeDefaults() {
  await writeFile(
    path.join(cwd, 'socket.json'),
    JSON.stringify({
      defaults: {
        scan: {
          create: {
            autoManifest: true,
            branch: 'release',
            repo: 'example',
            report: true,
            workspace: 'team',
          },
        },
      },
    }),
  )
}

it('combines configured scan routing with explicit workspace targets and flags', async () => {
  await writeDefaults()
  await mkdir(path.join(cwd, 'web'))

  await run(
    '--org=fixture',
    '--no-interactive',
    '--workspace-name=frontend',
    '--sub-path=web',
    '--branch=feature',
    '--tmp',
    '--set-as-alerts-page',
    '--json',
    '--commit-hash=abc123',
  )

  expect(handleCreateNewScan).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      autoManifest: true,
      branchName: 'feature',
      commitHash: 'abc123',
      cwd,
      orgSlug: 'fixture',
      outputKind: 'json',
      pendingHead: false,
      repoName: 'example-frontend',
      report: true,
      targets: ['web'],
      tmp: true,
      workspace: 'team',
      workspaceScan: true,
    }),
  )
})

it('uses Bazel targets alone and passes a negative pattern after the separator', async () => {
  await writeDefaults()
  await writeFile(path.join(cwd, 'MODULE.bazel'), 'module(name = "fixture")\n')

  await run(
    '--org=fixture',
    '--no-interactive',
    '.',
    '--bazel',
    '--',
    '//app/...',
    '-//app/legacy/...',
  )

  expect(handleCreateNewScan).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      autoManifest: false,
      bazel: {
        flags: [],
        root: cwd,
        targets: ['//app/...', '-//app/legacy/...'],
      },
      branchName: 'release',
      targets: ['.'],
    }),
  )
})

it('passes the Bazel options as separate arguments, a quoted one whole', async () => {
  await writeFile(path.join(cwd, 'MODULE.bazel'), '')

  await run(
    '--org=fixture',
    '--no-interactive',
    '.',
    '--bazel',
    `--bazel-flags=-c opt --config=release --define='app=my app'`,
    '--',
    '//app/...',
  )

  expect(handleCreateNewScan).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      bazel: {
        flags: ['-c', 'opt', '--config=release', '--define=app=my app'],
        root: cwd,
        targets: ['//app/...'],
      },
    }),
  )
})

it.each([
  { flags: ['--bazel', '.'], message: 'needs the target patterns' },
  {
    flags: ['.', '--bazel-flags=--config=release'],
    message: 'sets the options of a --bazel scan',
  },
  {
    flags: ['--bazel', '.', '--bazel-flags', '-c opt', '--', '//app/...'],
    message: 'attached with `=`',
  },
  {
    flags: ['--bazel', '.', '--bazel-flags=', '--', '//app/...'],
    message: 'attached with `=`',
  },
  {
    flags: ['--bazel', '.', '-//app/old/...', '--', '//app/...'],
    message: 'before `--` is read as flags',
  },
  {
    flags: ['--bazel', '.', '--exclude-paths=vendor', '--', '//app/...'],
    message: 'leave targets out with a negative pattern',
  },
  {
    flags: ['--bazel', '.', '--auto-manifest', '--', '//app/...'],
    message: 'cannot be combined',
  },
  { flags: ['--reach', 'missing'], message: 'Target directory must exist' },
])('rejects incompatible input: $message', async ({ flags, message }) => {
  await writeFile(path.join(cwd, 'MODULE.bazel'), '')
  await run('--org=fixture', '--no-interactive', ...flags)
  expect(process.exitCode).toBe(2)
  expect(logger.fail).toHaveBeenCalledWith(expect.stringContaining(message))
  expect(handleCreateNewScan).not.toHaveBeenCalled()
})

it('prints a repeatable command after choosing a target', async () => {
  vi.mocked(selectPrompt).mockResolvedValueOnce(true)
  await run('--org=fixture', '--repo=example', '--branch=main')

  expect(logger.error).toHaveBeenCalledWith(
    expect.stringContaining('--org=fixture .'),
  )
  expect(handleCreateNewScan).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      interactive: true,
      orgSlug: 'fixture',
      targets: ['.'],
    }),
  )
})

it('does not submit a scan when the user declines the suggested target', async () => {
  vi.mocked(selectPrompt).mockResolvedValueOnce(false)
  await run('--org=fixture', '--repo=example', '--branch=main')

  expect(selectPrompt).toHaveBeenCalledOnce()
  expect(handleCreateNewScan).not.toHaveBeenCalled()
})

it('uses the working directory when the prompt cannot ask', async () => {
  vi.mocked(selectPrompt).mockRejectedValueOnce(new Error('Prompt closed'))
  await run('--org=fixture', '--repo=example', '--branch=main')

  expect(handleCreateNewScan).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      targets: ['.'],
    }),
  )
})

it('continues scan setup when a selected directory disappears during org selection', async () => {
  const web = path.join(cwd, 'web')
  await mkdir(web)
  vi.mocked(suggestOrgSlug).mockImplementationOnce(async () => {
    await rm(web, { recursive: true })
    return 'fixture'
  })

  await run(
    '--workspace-name=frontend',
    '--sub-path=web',
    '--repo=example',
    '--branch=main',
  )

  expect(suggestOrgSlug).toHaveBeenCalledOnce()
  expect(handleCreateNewScan).toHaveBeenCalledWith(
    expect.objectContaining({ orgSlug: 'fixture', targets: ['web'] }),
  )
})

it('rejects positional inputs when the workspace already selected sub-paths', async () => {
  await writeDefaults()
  await mkdir(path.join(cwd, 'web'))
  await expect(
    run(
      '--org=fixture',
      '--no-interactive',
      '--workspace-name=frontend',
      '--sub-path=web',
      '.',
    ),
  ).rejects.toThrow('Use --sub-path or positional TARGETs')
  expect(handleCreateNewScan).not.toHaveBeenCalled()
})

it('accepts uv member scanning in dry-run mode for a Python member', async () => {
  await writeFile(
    path.join(cwd, 'pyproject.toml'),
    '[project]\nname = "fixture"\n',
  )
  await run(
    '--org=fixture',
    '--no-interactive',
    '--dry-run',
    '--uv-members',
    '--branch=main',
    '--repo=fixture',
    '.',
  )
  expect(process.exitCode).toBe(0)
  expect(handleCreateNewScan).not.toHaveBeenCalled()
})

it('reports a canceled organization choice without submitting a scan', async () => {
  vi.mocked(suggestOrgSlug)
    .mockResolvedValueOnce('')
    .mockResolvedValueOnce(undefined)

  await run('--repo=fixture', '--branch=main', '--json', '.')

  expect(logger.log).toHaveBeenCalledWith(
    expect.stringContaining('Canceled by user'),
  )
  expect(handleCreateNewScan).not.toHaveBeenCalled()
})

it('submits with the organization chosen after the initial discovery returned no choice', async () => {
  vi.mocked(suggestOrgSlug)
    .mockResolvedValueOnce('')
    .mockResolvedValueOnce('workspace-owner')

  await run('--repo=fixture', '--branch=main', '.')

  expect(handleCreateNewScan).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ orgSlug: 'workspace-owner', targets: ['.'] }),
  )
})

it('passes a lazy source generator for selected uv members', async () => {
  await writeFile(
    path.join(cwd, 'pyproject.toml'),
    '[project]\nname = "fixture"\n',
  )
  vi.mocked(generateUvMemberSboms).mockResolvedValueOnce({
    files: [],
    cleanup: async () => {},
  } as never)
  await run(
    '--org=fixture',
    '--no-interactive',
    '--uv-members',
    '--branch=main',
    '--repo=fixture',
    '.',
  )
  const [scan] = vi.mocked(handleCreateNewScan).mock.calls[0]!
  await scan.generateScanFiles?.()
  expect(generateUvMemberSboms).toHaveBeenCalledOnce()
})
