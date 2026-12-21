import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { cmdConfig } from '../../../../../src/commands/config/cmd-config.mts'
import { discoverConfigValue } from '../../../../../src/commands/config/discover-config-value.mts'
import { outputConfigAuto } from '../../../../../src/commands/config/output-config-auto.mts'
import { outputConfigGet } from '../../../../../src/commands/config/output-config-get.mts'
import { outputConfigList } from '../../../../../src/commands/config/output-config-list.mts'
import { outputConfigSet } from '../../../../../src/commands/config/output-config-set.mts'
import { outputConfigUnset } from '../../../../../src/commands/config/output-config-unset.mts'
import { cmdLogout } from '../../../../../src/commands/logout/cmd-logout.mts'
import { fetchOrganization } from '../../../../../src/commands/organization/fetch-organization-list.mts'
import { suggestOrgSlug } from '../../../../../src/commands/scan/suggest-org-slug.mts'
import { DRY_RUN_BAILING_NOW } from '../../../../../src/constants.mts'
import * as localConfig from '../../../../../src/utils/config.mts'
import {
  getConfigValueOrUndef,
  overrideCachedConfig,
  resetConfigForTesting,
  updateConfigValue,
} from '../../../../../src/utils/config.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import { select } from '../../../../../src/utils/prompts.mts'

import type { Organizations } from '../../../../../src/commands/organization/fetch-organization-list.mts'
import type { CResult, OutputKind } from '../../../../../src/types.mts'

const settings = vi.hoisted(() => ({ directory: '' }))

vi.mock(import('../../../../../src/constants.mts'), async original => {
  const actual = await original()
  return {
    ...actual,
    default: new Proxy(actual.default, {
      get(target, key, receiver) {
        if (key === 'socketAppDataPath') {
          return settings.directory
        }
        if (key === 'ENV') {
          return {
            ...target.ENV,
            SOCKET_CLI_API_TOKEN: '',
            SOCKET_CLI_CONFIG: '',
            SOCKET_CLI_NO_API_TOKEN: false,
          }
        }
        return Reflect.get(target, key, receiver)
      },
    }),
  }
})

vi.mock(
  '../../../../../src/commands/organization/fetch-organization-list.mts',
  () => ({
    fetchOrganization: vi.fn(),
  }),
)
vi.mock(import('../../../../../src/utils/prompts.mts'), async original => ({
  ...(await original()),
  select: vi.fn(),
}))

function setOrganizations(organizations: Organizations) {
  vi.mocked(fetchOrganization).mockResolvedValue({
    ok: true,
    data: { organizations },
  })
}

const defaultOrg = {
  id: 'test-1',
  name: 'Fixture One',
  slug: 'first',
  plan: 'free',
}
const otherOrg = {
  id: 'test-2',
  name: 'Fixture Two',
  slug: 'second',
  plan: 'free',
}
let exitCode: typeof process.exitCode

beforeEach(async () => {
  exitCode = process.exitCode
  process.exitCode = 0
  settings.directory = await mkdtemp(
    path.join(tmpdir(), 'socket-config-output-'),
  )
  vi.clearAllMocks()
  vi.spyOn(logger, 'log').mockReturnValue(logger)
  vi.spyOn(logger, 'fail').mockReturnValue(logger)
})

afterEach(async () => {
  await new Promise<void>(resolve => process.nextTick(resolve))
  process.exitCode = exitCode
  resetConfigForTesting()
  vi.restoreAllMocks()
  await rm(settings.directory, { force: true, recursive: true })
})

it.each([
  ['unknown', 'not a valid config key'],
  ['apiBaseUrl', 'unset it'],
  ['apiProxy', 'network administrator'],
  ['apiToken', 'socket login'],
  ['test', 'you found the test key'],
  ['skipAskToPersistDefaultOrg', 'unreachable?'],
  ['defaultOrg', 'No API token set'],
  ['enforcedOrgs', 'No API token set'],
])(
  'explains why it cannot discover %s without querying the API',
  async (key, cause) => {
    expect(await discoverConfigValue(key)).toMatchObject({
      ok: false,
      cause: expect.stringContaining(cause),
    })
    expect(fetchOrganization).not.toHaveBeenCalled()
  },
)

it('returns a single default, or the accessible slugs when a choice is needed', async () => {
  overrideCachedConfig('{"apiToken":"synthetic"}')
  setOrganizations([defaultOrg])
  expect(await discoverConfigValue('defaultOrg')).toMatchObject({
    ok: true,
    data: 'first',
  })

  setOrganizations([defaultOrg, otherOrg])
  expect(await discoverConfigValue('defaultOrg')).toMatchObject({
    ok: true,
    data: ['first', 'second'],
  })
  expect(await discoverConfigValue('enforcedOrgs')).toMatchObject({
    ok: true,
    data: ['first', 'second'],
  })
})

it.each([
  ['defaultOrg', 'determine default org'],
  ['enforcedOrgs', 'determine any orgs'],
] as const)(
  'reports empty and inaccessible organization lists when discovering %s',
  async (key, cause) => {
    overrideCachedConfig('{"apiToken":"synthetic"}')
    setOrganizations([])
    expect(await discoverConfigValue(key)).toMatchObject({
      ok: false,
      cause: expect.stringContaining(cause),
    })
    vi.mocked(fetchOrganization).mockResolvedValue({
      ok: false,
      code: 403,
      message: 'Forbidden',
    })
    expect(await discoverConfigValue(key)).toMatchObject({
      ok: false,
      cause: expect.stringContaining(cause),
    })
  },
)

it('writes the selected enforced organization as a list without replacing defaultOrg', async () => {
  expect(updateConfigValue('defaultOrg', 'first').ok).toBe(true)
  vi.mocked(select).mockResolvedValue('second')

  await outputConfigAuto(
    'enforcedOrgs',
    { ok: true, data: ['first', 'second'] },
    'text',
  )

  expect(select).toHaveBeenCalledWith(
    expect.objectContaining({
      choices: expect.arrayContaining([
        expect.objectContaining({ value: 'second' }),
      ]),
    }),
  )
  expect(getConfigValueOrUndef('enforcedOrgs')).toEqual(['second'])
  expect(getConfigValueOrUndef('defaultOrg')).toBe('first')
})

it('applies defaultOrg only after a choice and leaves read-only settings alone', async () => {
  const result = { ok: true, data: 'second' } as const
  vi.mocked(select).mockResolvedValueOnce('').mockResolvedValueOnce('second')
  await outputConfigAuto('defaultOrg', result, 'text')
  expect(getConfigValueOrUndef('defaultOrg')).toBeUndefined()

  await outputConfigAuto('defaultOrg', result, 'text')
  expect(getConfigValueOrUndef('defaultOrg')).toBe('second')

  vi.mocked(select).mockClear()
  overrideCachedConfig('{"defaultOrg":"first"}')
  await outputConfigAuto('defaultOrg', result, 'text')
  expect(select).not.toHaveBeenCalled()
  expect(getConfigValueOrUndef('defaultOrg')).toBe('first')
  expect(logger.log).toHaveBeenCalledWith(
    expect.stringContaining('read-only mode'),
  )
})

it('emits JSON failures and summarizes discovery results as Markdown without prompting', async () => {
  await outputConfigAuto(
    'defaultOrg',
    { ok: false, code: 3, message: 'No orgs' },
    'json',
  )
  expect(
    JSON.parse(String(vi.mocked(logger.log).mock.calls[0]![0])),
  ).toMatchObject({
    ok: false,
    code: 3,
    message: 'No orgs',
  })
  expect(process.exitCode).toBe(3)

  await outputConfigAuto(
    'defaultOrg',
    { ok: true, data: 'first', message: 'Found one org' },
    'markdown',
  )
  expect(logger.log).toHaveBeenCalledWith('The discovered value is: "first"')
  expect(logger.log).toHaveBeenCalledWith('Found one org')
  expect(select).not.toHaveBeenCalled()
})

it('masks credentials in JSON and text unless full configuration is requested', async () => {
  overrideCachedConfig(
    '{"apiToken":"synthetic","enforcedOrgs":["first","second"]}',
  )
  await outputConfigList({ full: false, outputKind: 'json' })
  expect(
    JSON.parse(String(vi.mocked(logger.log).mock.calls[0]![0])),
  ).toMatchObject({
    ok: true,
    data: {
      readOnly: true,
      config: { apiToken: '********', enforcedOrgs: ['first', 'second'] },
    },
  })

  await outputConfigList({ full: false, outputKind: 'text' })
  const output = vi.mocked(logger.log).mock.calls.flat().join('\n')
  expect(output).toContain('first, second')
  expect(output).toContain('read-only mode')
  expect(output).not.toContain('synthetic')

  await outputConfigList({ full: true, outputKind: 'json' })
  expect(
    JSON.parse(String(vi.mocked(logger.log).mock.lastCall![0])),
  ).toMatchObject({
    ok: true,
    data: { full: true, config: { apiToken: 'synthetic' } },
  })
})

it.each([
  ['text', 'defaultOrg: example'],
  ['markdown', "Config key 'defaultOrg' has value 'example'"],
] as const)(
  'labels values from read-only config in %s',
  async (outputKind, line) => {
    overrideCachedConfig('{"defaultOrg":"example"}')
    await outputConfigGet(
      'defaultOrg',
      { ok: true, data: 'example' },
      outputKind,
    )
    expect(logger.log).toHaveBeenCalledWith(line)
    expect(logger.log).toHaveBeenCalledWith(
      expect.stringContaining('read-only mode'),
    )
  },
)

it.each([
  ['get', (result, format) => outputConfigGet('defaultOrg', result, format)],
  ['set', outputConfigSet],
  ['unset', outputConfigUnset],
] satisfies Array<
  [
    string,
    (result: CResult<string | undefined>, format: OutputKind) => Promise<void>,
  ]
>)(
  'reports config %s failures with the original exit code in text and JSON',
  async (_, output) => {
    const failure = {
      ok: false,
      code: 2,
      message: 'Unknown configuration key',
    } as const
    await output(failure, 'text')
    expect(logger.fail).toHaveBeenCalledWith(
      expect.stringContaining(failure.message),
    )
    expect(process.exitCode).toBe(2)
    process.exitCode = 0
    await output(failure, 'json')
    expect(JSON.parse(String(vi.mocked(logger.log).mock.lastCall![0]))).toEqual(
      failure,
    )
    expect(process.exitCode).toBe(2)
  },
)

it.each([
  ['text', 'OK'],
  ['markdown', '# Update config'],
] as const)('confirms config mutations in %s', async (outputKind, heading) => {
  await outputConfigSet(
    { ok: true, data: undefined, message: 'Updated defaultOrg' },
    outputKind,
  )
  expect(logger.log).toHaveBeenCalledWith(heading)
  expect(logger.log).toHaveBeenCalledWith('Updated defaultOrg')
  vi.mocked(logger.log).mockClear()
  await outputConfigUnset(
    { ok: true, message: 'Removed defaultOrg', data: 'Stored default cleared' },
    outputKind,
  )
  expect(logger.log).toHaveBeenCalledWith(heading)
  expect(logger.log).toHaveBeenCalledWith('Removed defaultOrg')
  expect(logger.log).toHaveBeenCalledWith('Stored default cleared')
})

function runConfig(...args: string[]) {
  return cmdConfig.run(args, import.meta, { parentName: 'socket' })
}

function lastJson() {
  return JSON.parse(String(vi.mocked(logger.log).mock.lastCall?.[0]))
}

it('persists a config value through set, reads it through get and list, then removes it', async () => {
  await runConfig('set', 'defaultOrg', 'example', '--json')
  expect(lastJson()).toMatchObject({ ok: true })
  await new Promise<void>(resolve => process.nextTick(resolve))
  resetConfigForTesting()

  await runConfig('get', 'defaultOrg', '--json')
  expect(lastJson()).toMatchObject({ ok: true, data: 'example' })
  await runConfig('list', '--json')
  expect(lastJson()).toMatchObject({
    ok: true,
    data: { config: { defaultOrg: 'example' } },
  })

  await runConfig('unset', 'defaultOrg', '--json')
  expect(lastJson()).toMatchObject({ ok: true })
  await new Promise<void>(resolve => process.nextTick(resolve))
  resetConfigForTesting()
  expect(getConfigValueOrUndef('defaultOrg')).toBeUndefined()
})

it('reports a rejected write and preserves the stored config under an inline override', async () => {
  await runConfig('set', 'defaultOrg', 'stored', '--json')
  await new Promise<void>(resolve => process.nextTick(resolve))
  await runConfig(
    'set',
    'defaultOrg',
    'replacement',
    '--config={"defaultOrg":"override"}',
    '--json',
  )
  expect(lastJson()).toMatchObject({
    ok: false,
    message: expect.stringContaining('was not saved'),
    cause: expect.stringContaining('read-only'),
  })
  expect(process.exitCode).toBe(1)
  resetConfigForTesting()
  expect(getConfigValueOrUndef('defaultOrg')).toBe('stored')
})

it('discovers an organization in JSON mode without prompting or storing it', async () => {
  overrideCachedConfig('{"apiToken":"synthetic"}')
  setOrganizations([defaultOrg])
  await runConfig('auto', 'defaultOrg', '--json')
  expect(lastJson()).toMatchObject({ ok: true, data: 'first' })
  expect(select).not.toHaveBeenCalled()
  expect(getConfigValueOrUndef('defaultOrg')).toBeUndefined()
})

it.each([
  [['set', 'defaultOrg'], 'Key value should be'],
  [['get', 'invalid'], 'Config key should be'],
  [['unset', 'invalid'], 'Config key should be'],
  [['auto', 'invalid'], 'Config key should be'],
  [['list', '--markdown'], 'can not be used at the same time'],
] as const)('rejects invalid config input (%#)', async (args, message) => {
  await runConfig(...args, '--json')
  expect(lastJson()).toMatchObject({
    ok: false,
    data: expect.stringContaining(message),
  })
  expect(process.exitCode).toBe(2)
})

it.each([
  ['set', 'defaultOrg', 'ignored'],
  ['get', 'defaultOrg'],
  ['unset', 'defaultOrg'],
  ['auto', 'defaultOrg'],
  ['list'],
])('returns early in a %s config dry run', async (...args) => {
  await runConfig(...args, '--dry-run')
  expect(logger.log).toHaveBeenCalledWith(DRY_RUN_BAILING_NOW)
  expect(getConfigValueOrUndef('defaultOrg')).toBeUndefined()
  expect(fetchOrganization).not.toHaveBeenCalled()
})

it('previews logout and clears stored credentials while preserving the default organization', async () => {
  expect(updateConfigValue('apiToken', 'fixture-token').ok).toBe(true)
  expect(updateConfigValue('defaultOrg', 'first').ok).toBe(true)
  const context = { parentName: 'socket' }
  await cmdLogout.run(['--dry-run'], import.meta, context)
  expect(logger.log).toHaveBeenCalledWith(DRY_RUN_BAILING_NOW)
  expect(getConfigValueOrUndef('apiToken')).toBe('fixture-token')
  const success = vi.spyOn(logger, 'success').mockReturnValue(logger)
  await cmdLogout.run([], import.meta, context)
  expect(success).toHaveBeenCalledWith('Successfully logged out')
  expect(getConfigValueOrUndef('apiToken')).toBeNull()
  expect(getConfigValueOrUndef('defaultOrg')).toBe('first')
})

it('reports a discovery error in text and returns its default failure status', async () => {
  await outputConfigAuto(
    'enforcedOrgs',
    {
      ok: false,
      message: 'No eligible organizations',
      cause: 'Organization list was empty',
    },
    'text',
  )
  expect(process.exitCode).toBe(1)
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('No eligible organizations'),
  )
  expect(select).not.toHaveBeenCalled()
})

it('does not persist an enforced organization when the prompt is declined', async () => {
  expect(updateConfigValue('enforcedOrgs', ['first']).ok).toBe(true)
  vi.mocked(select).mockResolvedValue('')
  await outputConfigAuto(
    'enforcedOrgs',
    {
      ok: true,
      data: 'second',
      message: 'Discovered an eligible organization',
    },
    'text',
  )
  expect(logger.log).toHaveBeenCalledWith('Discovered an eligible organization')
  expect(logger.log).toHaveBeenCalledWith('OK. No changes made.')
  expect(getConfigValueOrUndef('enforcedOrgs')).toEqual(['first'])
})

it.each(['first', ''] as const)(
  'uses a URL-safe organization choice for scans, with selection %j',
  async selection => {
    setOrganizations([defaultOrg, { ...otherOrg, name: null }])
    vi.mocked(select).mockResolvedValueOnce(selection)

    await expect(suggestOrgSlug()).resolves.toBe(selection || undefined)
    expect(select).toHaveBeenCalledWith(
      expect.objectContaining({
        choices: [
          expect.objectContaining({
            name: 'Yes [Fixture One]',
            value: 'first',
          }),
          expect.objectContaining({ name: 'Yes [second]', value: 'second' }),
          expect.objectContaining({ name: 'No', value: '' }),
        ],
      }),
    )
  },
)

it('keeps scans from guessing an organization when lookup fails', async () => {
  vi.mocked(fetchOrganization).mockResolvedValueOnce({
    ok: false,
    message: 'Organization lookup unavailable',
  })

  await expect(suggestOrgSlug()).resolves.toBeUndefined()
  expect(logger.fail).toHaveBeenCalledWith(
    'Failed to lookup organization list from API, unable to suggest',
  )
  expect(select).not.toHaveBeenCalled()
})

it('reports failed config reads both as structured data and in the text list', async () => {
  const read = vi.spyOn(localConfig, 'getConfigValue')
  const failure = { ok: false, message: 'configuration read failed' } as const
  read.mockReturnValueOnce(failure)
  await outputConfigList({ full: false, outputKind: 'json' })

  const output = JSON.parse(String(vi.mocked(logger.log).mock.lastCall?.[0]))
  expect(output).toMatchObject({
    ok: false,
    message: expect.stringContaining('config key failed'),
  })
  expect(output.data).toContain('Failed to retrieve: configuration read failed')
  expect(process.exitCode).toBe(1)

  read.mockReturnValueOnce(failure)
  await outputConfigList({ full: false, outputKind: 'text' })
  expect(logger.log).toHaveBeenCalledWith(
    expect.stringContaining('failed to read: configuration read failed'),
  )
})

it.each(['defaultOrg', 'enforcedOrgs'] as const)(
  'reports a rejected update after the user selects a value for %s',
  async key => {
    vi.mocked(select).mockResolvedValueOnce('first')
    const update = vi
      .spyOn(localConfig, 'updateConfigValue')
      .mockReturnValueOnce({
        ok: false,
        message: 'configuration update failed',
      })

    await outputConfigAuto(key, { ok: true, data: 'first' }, 'text')

    expect(update).toHaveBeenCalledExactlyOnceWith(
      key,
      key === 'defaultOrg' ? 'first' : ['first'],
    )
    expect(logger.log).toHaveBeenCalledWith(
      expect.stringContaining('configuration update failed'),
    )
    expect(logger.log).not.toHaveBeenCalledWith(
      expect.stringContaining('OK. Updated'),
    )
  },
)
