import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { cmdScanGithub } from '../../../../../src/commands/scan/cmd-scan-github.mts'
import { handleCreateGithubScan } from '../../../../../src/commands/scan/handle-create-github-scan.mts'
import { suggestOrgSlug } from '../../../../../src/commands/scan/suggest-org-slug.mts'
import { determineOrgSlug } from '../../../../../src/utils/determine-org-slug.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import { hasDefaultApiToken } from '../../../../../src/utils/sdk.mts'

vi.mock(
  '../../../../../src/commands/scan/handle-create-github-scan.mts',
  () => ({
    handleCreateGithubScan: vi.fn(),
  }),
)
vi.mock(import('../../../../../src/utils/sdk.mts'), async original => ({
  ...(await original()),
  hasDefaultApiToken: vi.fn(),
}))

vi.mock(
  import('../../../../../src/utils/determine-org-slug.mts'),
  async original => {
    const actual = await original()
    return { ...actual, determineOrgSlug: vi.fn(actual.determineOrgSlug) }
  },
)
vi.mock('../../../../../src/commands/scan/suggest-org-slug.mts', () => ({
  suggestOrgSlug: vi.fn(),
}))

let cwd: string
let previousExitCode: typeof process.exitCode

beforeEach(async () => {
  previousExitCode = process.exitCode
  process.exitCode = 0
  cwd = await mkdtemp(path.join(tmpdir(), 'socket-github-scan-options-'))
  vi.resetAllMocks()
  vi.mocked(hasDefaultApiToken).mockReturnValue(true)
  vi.spyOn(logger, 'fail').mockReturnValue(logger)
  vi.spyOn(logger, 'log').mockReturnValue(logger)
})

afterEach(async () => {
  process.exitCode = previousExitCode
  vi.restoreAllMocks()
  await rm(cwd, { force: true, recursive: true })
})

function run(...flags: string[]) {
  return cmdScanGithub.run(
    [cwd, '--no-interactive', '--org=socket-fixture', ...flags],
    import.meta,
    { parentName: 'socket scan' },
  )
}

it('uses saved repositories and the GitHub organization for a noninteractive scan', async () => {
  await writeFile(
    path.join(cwd, 'socket.json'),
    JSON.stringify({
      defaults: {
        scan: {
          github: { all: false, orgGithub: 'github-fixture', repos: 'one,two' },
        },
      },
    }),
  )
  await run('--github-token=synthetic')
  expect(handleCreateGithubScan).toHaveBeenCalledExactlyOnceWith({
    all: false,
    githubApiUrl: 'https://api.github.com',
    githubToken: 'synthetic',
    interactive: false,
    orgGithub: 'github-fixture',
    orgSlug: 'socket-fixture',
    outputKind: 'text',
    repos: 'one,two',
  })
})

it('passes explicit enterprise API routing and repository-wide mode through', async () => {
  await run(
    '--github-token=synthetic',
    '--github-api-url=https://example.invalid/api/v3',
    '--all',
    '--json',
  )
  expect(handleCreateGithubScan).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      all: true,
      githubApiUrl: 'https://example.invalid/api/v3',
      orgGithub: 'socket-fixture',
      outputKind: 'json',
    }),
  )
})

it('checks credentials for actual scans and allows dry runs without them', async () => {
  vi.mocked(hasDefaultApiToken).mockReturnValue(false)
  await run('--github-token=')
  expect(process.exitCode).toBe(2)
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('requires a Socket API token'),
  )
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('requires a GitHub API token'),
  )

  await run('--dry-run', '--github-token=')
  expect(logger.log).toHaveBeenCalledWith(expect.stringContaining('DryRun'))
  expect(handleCreateGithubScan).not.toHaveBeenCalled()
})

async function writeSavedGithubApiUrl(githubApiUrl: string) {
  await writeFile(
    path.join(cwd, 'socket.json'),
    JSON.stringify({
      defaults: {
        scan: {
          github: { all: true, githubApiUrl, orgGithub: 'saved-fixture' },
        },
      },
    }),
  )
}

it('reports a refused API URL before looking up an organization', async () => {
  await writeSavedGithubApiUrl('https://example.invalid/api/v3')
  await cmdScanGithub.run(
    [cwd, '--interactive', '--github-token=synthetic'],
    import.meta,
    { parentName: 'socket scan' },
  )
  expect(determineOrgSlug).not.toHaveBeenCalled()
  expect(suggestOrgSlug).not.toHaveBeenCalled()
  expect(handleCreateGithubScan).not.toHaveBeenCalled()
  expect(process.exitCode).toBe(1)
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('--trust-socket-json'),
  )
})

it('uses the saved GitHub API URL with --trust-socket-json', async () => {
  await writeSavedGithubApiUrl('https://example.invalid/api/v3')
  await run('--github-token=synthetic', '--trust-socket-json')
  expect(handleCreateGithubScan).toHaveBeenCalledWith(
    expect.objectContaining({
      all: true,
      githubApiUrl: 'https://example.invalid/api/v3',
      orgGithub: 'saved-fixture',
    }),
  )
})

it('prefers the command-line GitHub API URL over socket.json', async () => {
  await writeSavedGithubApiUrl('https://example.invalid/api/v3')
  await run(
    '--github-token=synthetic',
    '--github-api-url=https://ghes.example.invalid/api/v3',
  )
  expect(handleCreateGithubScan).toHaveBeenCalledWith(
    expect.objectContaining({
      githubApiUrl: 'https://ghes.example.invalid/api/v3',
    }),
  )
})

it('accepts a saved GitHub API URL that names api.github.com', async () => {
  await writeSavedGithubApiUrl('https://api.github.com')
  await run('--github-token=synthetic')
  expect(handleCreateGithubScan).toHaveBeenCalledWith(
    expect.objectContaining({ githubApiUrl: 'https://api.github.com' }),
  )
})

it('stops before starting a scan when organization selection is canceled', async () => {
  vi.mocked(determineOrgSlug).mockResolvedValueOnce(['', undefined])
  vi.mocked(suggestOrgSlug).mockResolvedValueOnce(undefined)
  await cmdScanGithub.run(
    [cwd, '--interactive', '--github-token=synthetic', '--json'],
    import.meta,
    { parentName: 'socket scan' },
  )
  expect(handleCreateGithubScan).not.toHaveBeenCalled()
  expect(
    JSON.parse(String(vi.mocked(logger.log).mock.lastCall?.[0])),
  ).toMatchObject({
    ok: false,
    message: 'Canceled by user',
  })
})

it('uses the organization selected interactively when no default exists', async () => {
  vi.mocked(determineOrgSlug).mockResolvedValueOnce(['', undefined])
  vi.mocked(suggestOrgSlug).mockResolvedValueOnce('selected-org')

  await cmdScanGithub.run(
    [cwd, '--interactive', '--github-token=synthetic', '--json'],
    import.meta,
    { parentName: 'socket scan' },
  )

  expect(handleCreateGithubScan).toHaveBeenCalledWith(
    expect.objectContaining({
      interactive: true,
      orgGithub: 'selected-org',
      orgSlug: 'selected-org',
      outputKind: 'json',
    }),
  )
})
