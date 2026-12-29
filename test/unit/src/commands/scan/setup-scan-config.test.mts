import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { cmdScanSetup } from '../../../../../src/commands/scan/cmd-scan-setup.mts'
import { setupScanConfig } from '../../../../../src/commands/scan/setup-scan-config.mts'
import { suggestBranchSlug } from '../../../../../src/commands/scan/suggest_branch_slug.mts'
import { DRY_RUN_BAILING_NOW } from '../../../../../src/constants.mts'
import * as gitUtils from '../../../../../src/utils/git.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import { input, select } from '../../../../../src/utils/prompts.mts'
import * as processUtils from '../../../../../src/utils/spawn.mts'

vi.mock(import('../../../../../src/utils/prompts.mts'), async original => ({
  ...(await original()),
  input: vi.fn(),
  select: vi.fn(),
}))

let cwd: string
let configPath: string

beforeEach(async () => {
  cwd = await mkdtemp(path.join(tmpdir(), 'socket-scan-defaults-'))
  configPath = path.join(cwd, 'socket.json')
  vi.mocked(input).mockReset()
  vi.mocked(select).mockReset()
  vi.spyOn(logger, 'log').mockReturnValue(logger)
  vi.spyOn(logger, 'info').mockReturnValue(logger)
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(cwd, { recursive: true, force: true })
})

function git(...args: string[]) {
  execFileSync('git', args, { cwd, stdio: 'pipe' })
}

async function writeConfig(config: object) {
  await writeFile(configPath, JSON.stringify(config))
}

async function readConfig() {
  return JSON.parse(await readFile(configPath, 'utf8'))
}

it.each([
  { source: 'Git', report: 'no' },
  { source: 'socket.json', report: 'yes' },
])(
  'uses $source defaults and persists the report choice $report',
  async ({ report, source }) => {
    const origin = vi.spyOn(gitUtils, 'getRepoInfo')
    if (source === 'socket.json') {
      await writeConfig({
        defaults: {
          scan: {
            create: {
              repo: 'example-app',
              workspace: 'example',
              branch: 'main',
              report: false,
            },
          },
        },
      })
    } else {
      git('init', '-q', '-b', 'main')
      git(
        'remote',
        'add',
        'origin',
        'https://github.com/example/example-app.git',
      )
    }
    vi.mocked(select)
      .mockResolvedValueOnce('create')
      .mockResolvedValueOnce('yes')
      .mockResolvedValueOnce(report)
      .mockResolvedValueOnce(true)
    vi.mocked(input)
      .mockImplementationOnce(async options => options.default)
      .mockImplementationOnce(async options => options.default)
      .mockResolvedValueOnce('release')

    expect(await setupScanConfig(cwd)).toMatchObject({ ok: true })

    if (source === 'socket.json') {
      expect(origin).not.toHaveBeenCalled()
    } else {
      expect(origin).toHaveBeenCalledExactlyOnceWith(cwd)
    }
    expect(input).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ default: 'main' }),
    )
    expect(await readConfig()).toMatchObject({
      defaults: {
        scan: {
          create: {
            repo: 'example-app',
            workspace: 'example',
            branch: 'release',
            autoManifest: true,
            report: report === 'yes',
          },
        },
      },
    })
  },
)

it('checks a missing origin once and never shares it with the next setup', async () => {
  const origin = vi
    .spyOn(gitUtils, 'getRepoInfo')
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ repo: 'test..app', owner: 'test..org' })
  vi.mocked(select).mockResolvedValue('create')
  vi.mocked(input)
    .mockResolvedValueOnce('app')
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce('app')
    .mockResolvedValueOnce(undefined)
  await setupScanConfig(cwd)
  expect(origin).toHaveBeenCalledOnce()
  expect(input).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({ default: 'socket-default-repository' }),
  )
  expect(input).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ default: '' }),
  )
  await setupScanConfig(cwd)
  expect(origin).toHaveBeenCalledTimes(2)
  expect(input).toHaveBeenNthCalledWith(
    3,
    expect.objectContaining({ default: 'test_app' }),
  )
  expect(input).toHaveBeenNthCalledWith(
    4,
    expect.objectContaining({ default: 'test_org' }),
  )
})

it('clears optional scan defaults and preserves other command settings', async () => {
  const github = { orgGithub: 'example' }
  await writeConfig({
    defaults: {
      scan: {
        create: {
          repo: 'old',
          workspace: 'old',
          branch: 'old',
          autoManifest: false,
          report: true,
        },
        github,
      },
    },
  })
  vi.mocked(input).mockResolvedValue('')
  vi.mocked(select)
    .mockResolvedValueOnce('create')
    .mockResolvedValueOnce('')
    .mockResolvedValueOnce('')
    .mockResolvedValueOnce(true)

  expect(await setupScanConfig(cwd)).toMatchObject({ ok: true })
  expect((await readConfig()).defaults.scan).toEqual({ create: {}, github })
})

it('writes GitHub settings when the user provides an API URL and repositories', async () => {
  vi.mocked(select)
    .mockResolvedValueOnce('github')
    .mockResolvedValueOnce('')
    .mockResolvedValueOnce(true)
  vi.mocked(input)
    .mockResolvedValueOnce('one,two')
    .mockResolvedValueOnce('https://example.invalid/api/v3')
    .mockResolvedValueOnce('enterprise-example')

  expect(await setupScanConfig(cwd)).toMatchObject({ ok: true })
  expect((await readConfig()).defaults.scan.github).toEqual({
    repos: 'one,two',
    githubApiUrl: 'https://example.invalid/api/v3',
    orgGithub: 'enterprise-example',
  })
})

it('persists the all-repos option and removes cleared GitHub overrides', async () => {
  await writeConfig({
    defaults: {
      scan: {
        github: {
          githubApiUrl: 'https://example.invalid/api/v3',
          orgGithub: 'custom-org',
        },
      },
    },
  })
  vi.mocked(select)
    .mockResolvedValueOnce('github')
    .mockResolvedValueOnce('yes')
    .mockResolvedValueOnce(true)
  vi.mocked(input).mockResolvedValue('')

  expect(await setupScanConfig(cwd)).toMatchObject({ ok: true })
  expect(input).toHaveBeenCalledTimes(2)
  expect((await readConfig()).defaults.scan.github).toEqual({ all: true })
})

it('clears a saved repository list when leaving repository selection interactive', async () => {
  await writeConfig({ defaults: { scan: { github: { repos: 'old-repo' } } } })
  vi.mocked(select)
    .mockResolvedValueOnce('github')
    .mockResolvedValueOnce('no')
    .mockResolvedValueOnce(true)
  vi.mocked(input).mockResolvedValue('')

  expect(await setupScanConfig(cwd)).toMatchObject({ ok: true })
  expect((await readConfig()).defaults.scan.github).not.toHaveProperty('repos')
})

it('keeps the existing file when the user declines to write changes', async () => {
  const existing = { defaults: { scan: { github: { all: true } } } }
  await writeConfig(existing)
  vi.mocked(select)
    .mockResolvedValueOnce('github')
    .mockResolvedValueOnce('no')
    .mockResolvedValueOnce(false)
  vi.mocked(input).mockResolvedValue('')

  expect(await setupScanConfig(cwd)).toEqual({
    ok: true,
    data: { canceled: true },
  })
  expect(await readConfig()).toEqual(existing)
  expect(logger.log).not.toHaveBeenCalledWith(
    expect.stringContaining('Writing socket.json'),
  )
})

it.each(['create', 'github', ''])(
  'cancels %j before writing when a response is missing',
  async command => {
    const origin = vi
      .spyOn(gitUtils, 'getRepoInfo')
      .mockResolvedValue(undefined)
    vi.mocked(select).mockResolvedValueOnce(command)
    expect(await setupScanConfig(cwd)).toEqual({
      ok: true,
      data: { canceled: true },
    })
    expect(origin).toHaveBeenCalledTimes(command === 'create' ? 1 : 0)
    await expect(readFile(configPath, 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    })
  },
)

it('leaves malformed configuration alone before asking prompts', async () => {
  await writeFile(configPath, '{')
  expect(await setupScanConfig(cwd)).toMatchObject({ ok: false })
  expect(select).not.toHaveBeenCalled()
  expect(await readFile(configPath, 'utf8')).toBe('{')
})

it.each([
  { command: 'create', prompts: ['fixture', undefined], choices: [] },
  {
    command: 'create',
    prompts: ['fixture', 'workspace', undefined],
    choices: [],
  },
  {
    command: 'create',
    prompts: ['fixture', 'workspace', 'main'],
    choices: [undefined],
  },
  {
    command: 'create',
    prompts: ['fixture', 'workspace', 'main'],
    choices: ['no', undefined],
  },
  { command: 'github', prompts: [undefined], choices: [''] },
  { command: 'github', prompts: [undefined], choices: ['yes'] },
  { command: 'github', prompts: ['', undefined], choices: ['yes'] },
])(
  'leaves the file untouched when $command is canceled after $prompts / $choices',
  async ({ choices, command, prompts }) => {
    const initial = {
      defaults: {
        scan: { create: { repo: 'persisted', workspace: 'original' } },
      },
    }
    // Exercise the fallback without searching for local and remote branches
    // in a temporary directory that deliberately has no Git repository.
    const origin = vi.spyOn(gitUtils, 'getRepoInfo')
    vi.spyOn(gitUtils, 'gitBranch').mockResolvedValue(undefined)
    const fallback = vi
      .spyOn(gitUtils, 'detectDefaultBranch')
      .mockResolvedValue('main')
    await writeConfig(initial)
    vi.mocked(select).mockResolvedValueOnce(command)
    for (const choice of choices) {
      vi.mocked(select).mockResolvedValueOnce(choice)
    }
    for (const answer of prompts) {
      vi.mocked(input).mockResolvedValueOnce(answer)
    }
    expect(await setupScanConfig(cwd)).toEqual({
      ok: true,
      data: { canceled: true },
    })
    expect(origin).not.toHaveBeenCalled()
    expect(fallback).toHaveBeenCalledTimes(
      command === 'create' && prompts.length >= 3 ? 1 : 0,
    )
    expect(await readConfig()).toEqual(initial)
  },
)

it('leaves an existing configuration untouched in a setup command dry run', async () => {
  const raw = '{'
  await writeFile(configPath, raw)
  await cmdScanSetup.run(['--dry-run', cwd], import.meta, {
    parentName: 'socket scan',
  })
  expect(select).not.toHaveBeenCalled()
  expect(logger.log).toHaveBeenCalledWith(DRY_RUN_BAILING_NOW)
  await expect(readFile(configPath, 'utf8')).resolves.toBe(raw)
})

it('allows guided setup from defaults when requested after a configuration read error', async () => {
  await writeFile(configPath, '{')
  vi.mocked(select).mockResolvedValueOnce(undefined)
  await cmdScanSetup.run(['--default-on-read-error', cwd], import.meta, {
    parentName: 'socket scan',
  })
  expect(select).toHaveBeenCalledOnce()
  expect(logger.log).toHaveBeenCalledWith('Finished')
  await expect(readFile(configPath, 'utf8')).resolves.toBe('{')
})

it.each([
  ['main', 'main', 'main', ['feature', 'main', '']],
  ['feature', 'feature', 'feature', ['feature', '']],
  ['main', '', undefined, ['feature', 'main', '']],
] as const)(
  'offers the current branch and distinct default %s when the user chooses %j',
  async (defaultBranch, choice, expected, values) => {
    const branch = vi.spyOn(processUtils, 'spawn').mockResolvedValue({
      cmd: 'git',
      args: ['branch', '--show-current'],
      code: 0,
      signal: null,
      stderr: '',
      stdout: 'feature\n',
    })
    vi.mocked(select).mockResolvedValueOnce(choice)

    await expect(suggestBranchSlug(defaultBranch)).resolves.toBe(expected)
    expect(branch).toHaveBeenCalledExactlyOnceWith('git', [
      'branch',
      '--show-current',
    ])
    expect(select).toHaveBeenCalledWith(
      expect.objectContaining({
        choices: values.map(value => expect.objectContaining({ value })),
      }),
    )
  },
)
