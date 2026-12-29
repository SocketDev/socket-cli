import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { getDefaultOrgSlug } from '../../../../../src/commands/ci/fetch-default-org-slug.mts'
import { cmdFix } from '../../../../../src/commands/fix/cmd-fix.mts'
import { handleFix } from '../../../../../src/commands/fix/handle-fix.mts'
import { logger } from '../../../../../src/utils/logger.mts'

vi.mock('../../../../../src/commands/ci/fetch-default-org-slug.mts', () => ({
  getDefaultOrgSlug: vi.fn(),
}))
vi.mock('../../../../../src/commands/fix/handle-fix.mts', () => ({
  handleFix: vi.fn(),
}))

let cwd: string
let previousExitCode: typeof process.exitCode

beforeEach(async () => {
  cwd = await mkdtemp(path.join(tmpdir(), 'socket-fix-options-'))
  previousExitCode = process.exitCode
  process.exitCode = 0
  vi.clearAllMocks()
  vi.mocked(getDefaultOrgSlug).mockResolvedValue({ ok: true, data: 'fixture' })
  vi.spyOn(logger, 'fail').mockReturnValue(logger)
  vi.spyOn(logger, 'log').mockReturnValue(logger)
})

afterEach(async () => {
  process.exitCode = previousExitCode
  vi.restoreAllMocks()
  await rm(cwd, { force: true, recursive: true })
})

function run(...args: string[]) {
  return cmdFix.run(args, import.meta, { parentName: 'socket' })
}

it('normalizes package managers, deduplicates selectors and passes workspace filters', async () => {
  await run(
    cwd,
    '--package-managers=npm,pnpm,bun',
    '--id=pkg:npm/fixture@1',
    '--purl=pkg:npm/fixture@1',
    '--include=apps/*',
    '--exclude=tools',
    '--exclude-paths=vendor,fixtures',
    '--no-apply-fixes',
    '--no-major-updates',
    '--json',
  )
  expect(handleFix).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      applyFixes: false,
      cwd,
      disableMajorUpdates: true,
      exclude: ['tools'],
      excludePaths: ['vendor', 'fixtures'],
      ghsas: ['pkg:npm/fixture@1'],
      include: ['apps/*'],
      orgSlug: 'fixture',
      outputKind: 'json',
      packageManagers: ['NPM', 'PNPM', 'BUN'],
    }),
  )
})

it.each([
  { flag: '--package-managers=unknown', message: 'Invalid package manager' },
  {
    flag: '--exclude-paths=../outside',
    message: 'cannot escape the scan root',
  },
  { flag: '--range-style=unknown', message: 'Expecting range style' },
])(
  'rejects invalid options before resolving an organization ($flag)',
  async ({ flag, message }) => {
    await run(cwd, flag)
    expect(logger.fail).toHaveBeenCalledWith(expect.stringContaining(message))
    expect(getDefaultOrgSlug).not.toHaveBeenCalled()
    expect(handleFix).not.toHaveBeenCalled()
  },
)

it('distinguishes package selectors from directories and reports a missing directory', async () => {
  await run('pkg:npm/example@1')
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('looks like a vulnerability identifier'),
  )
  await run(path.join(cwd, 'missing'))
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('Target directory does not exist'),
  )
  expect(getDefaultOrgSlug).not.toHaveBeenCalled()
})

it('checks for conflicting selectors and keeps dry runs offline', async () => {
  await run(cwd, '--all', '--id=pkg:npm/fixture@1')
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('cannot be used together'),
  )
  await run(cwd, '--dry-run')
  expect(logger.log).toHaveBeenCalledWith(expect.stringContaining('DryRun'))
  expect(getDefaultOrgSlug).not.toHaveBeenCalled()
})

it('reports a failed organization lookup without invoking the fixer', async () => {
  vi.mocked(getDefaultOrgSlug).mockResolvedValue({
    ok: false,
    code: 3,
    message: 'No organization',
  })
  await run(cwd)
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('SOCKET_CLI_API_TOKEN'),
  )
  expect(process.exitCode).toBe(3)
  expect(handleFix).not.toHaveBeenCalled()
})
