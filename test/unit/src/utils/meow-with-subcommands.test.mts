import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

const mockMeow = vi.hoisted(() => vi.fn())
const mockLogger = vi.hoisted(() => ({
  error: vi.fn(),
  fail: vi.fn(),
  info: vi.fn(),
  log: vi.fn(),
}))
const mockGetConfigValueOrUndef = vi.hoisted(() => vi.fn())
const mockIsConfigFromFlag = vi.hoisted(() => vi.fn(() => false))
const mockOverrideCachedConfig = vi.hoisted(() => vi.fn(() => ({ ok: true })))
const mockOverrideConfigApiToken = vi.hoisted(() => vi.fn())
const mockGetVisibleTokenPrefix = vi.hoisted(() => vi.fn(() => 'sk-test'))

vi.mock('meow', () => ({ default: mockMeow }))
vi.mock('../../../../src/constants.mts', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../../../../src/constants.mts')>()
  return {
    ...actual,
    default: {
      ...actual.default,
      ENV: { ...actual.default.ENV },
    },
  }
})
vi.mock('../../../../src/utils/config.mts', () => ({
  getConfigValueOrUndef: mockGetConfigValueOrUndef,
  isConfigFromFlag: mockIsConfigFromFlag,
  overrideCachedConfig: mockOverrideCachedConfig,
  overrideConfigApiToken: mockOverrideConfigApiToken,
}))
vi.mock('../../../../src/utils/logger.mts', () => ({ logger: mockLogger }))
vi.mock('../../../../src/utils/debug.mts', () => ({
  isDebug: vi.fn(() => false),
}))
vi.mock('../../../../src/utils/sdk.mts', () => ({
  getVisibleTokenPrefix: mockGetVisibleTokenPrefix,
}))

import constants from '../../../../src/constants.mts'
import {
  getLastSeenCommand,
  meowOrExit,
  meowWithSubcommands,
} from '../../../../src/utils/meow-with-subcommands.mts'

const importMeta = { url: 'file:///socket-cli-test.mts' } as ImportMeta

function setParsedFlags(flags: Record<string, unknown> = {}) {
  mockMeow.mockReturnValue({
    flags: {
      compactHeader: false,
      config: undefined,
      dryRun: false,
      help: false,
      json: false,
      markdown: false,
      org: undefined,
      silence: false,
      spinner: true,
      version: false,
      ...flags,
    },
    showHelp: vi.fn(),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockOverrideCachedConfig.mockReset()
  mockOverrideCachedConfig.mockReturnValue({ ok: true })
  process.exitCode = 0
  constants.ENV.SOCKET_CLI_CONFIG = ''
  constants.ENV.SOCKET_CLI_NO_API_TOKEN = ''
  constants.ENV.SOCKET_CLI_API_TOKEN = ''
  constants.ENV.CI = false
  constants.ENV.VITEST = true
  setParsedFlags()
})

describe('subcommand dispatch', () => {
  it('forwards aliases to their target command with trailing arguments', async () => {
    const run = vi.fn()
    const subcommands = { scan: { description: 'create scans', run } }

    await meowWithSubcommands(
      { name: 'socket', argv: ['s', '--json'], importMeta, subcommands },
      { aliases: { s: { argv: ['scan'], description: 'scan alias' } } },
    )

    expect(run).toHaveBeenCalledWith(['--json'], importMeta, {
      parentName: 'socket',
    })
  })

  it('routes package URL shorthand to the deep package command', async () => {
    const run = vi.fn()
    const subcommands = {
      package: { description: 'score packages', run },
    }

    await meowWithSubcommands({
      name: 'socket',
      argv: ['npm/lodash', '--json'],
      importMeta,
      subcommands,
    })

    expect(run).toHaveBeenCalledWith(
      ['deep', 'pkg:npm/lodash', '--json'],
      importMeta,
      { parentName: 'socket' },
    )
    expect(mockLogger.info).toHaveBeenCalledWith(
      'Invoking `socket package score`.',
    )
  })

  it('routes purl shorthand to the deep package command', async () => {
    const run = vi.fn()
    await meowWithSubcommands({
      name: 'socket',
      argv: ['pkg:npm/lodash@4.17.21'],
      importMeta,
      subcommands: { package: { description: 'score packages', run } },
    })

    expect(run).toHaveBeenCalledWith(
      ['deep', 'pkg:npm/lodash@4.17.21'],
      importMeta,
      { parentName: 'socket' },
    )
  })

  it('suggests a nearby command name for a typo', async () => {
    await meowWithSubcommands({
      name: 'socket',
      argv: ['scann'],
      importMeta,
      subcommands: { scan: { description: 'scan projects', run: vi.fn() } },
    })

    expect(mockLogger.fail).toHaveBeenCalledWith(
      'Unknown command "scann". Did you mean "scan"?',
    )
    expect(process.exitCode).toBe(2)
  })

  it('shows usage when the root command has no subcommand', async () => {
    const showHelp = vi.fn()
    setParsedFlags({ help: false })
    mockMeow.mockReturnValue({
      flags: {
        compactHeader: false,
        config: undefined,
        dryRun: false,
        help: false,
        json: false,
        markdown: false,
        org: undefined,
        silence: false,
        spinner: true,
        version: false,
      },
      showHelp,
    })
    const publicNames = [
      'analytics',
      'audit-log',
      'ci',
      'cdxgen',
      'config',
      'dependencies',
      'fix',
      'install',
      'license',
      'login',
      'logout',
      'manifest',
      'npm',
      'npx',
      'optimize',
      'organization',
      'package',
      'patch',
      'raw-npm',
      'raw-npx',
      'repository',
      'scan',
      'threat-feed',
      'uninstall',
      'wrapper',
    ]
    const subcommands = Object.fromEntries(
      publicNames.map(name => [name, { description: name, run: vi.fn() }]),
    )

    await meowWithSubcommands({
      name: 'socket',
      argv: [],
      importMeta,
      subcommands,
    })

    expect(showHelp).toHaveBeenCalledWith(2)
  })

  it('prints the configured version without rendering help', async () => {
    const showHelp = vi.fn()
    setParsedFlags({ version: true })
    mockMeow.mockReturnValue({
      flags: {
        compactHeader: false,
        config: undefined,
        dryRun: false,
        help: false,
        json: false,
        markdown: false,
        org: undefined,
        silence: false,
        spinner: true,
        version: true,
      },
      showHelp,
    })

    await meowWithSubcommands({
      name: 'tool',
      argv: ['--version'],
      importMeta,
      subcommands: {},
    })

    expect(mockLogger.log).toHaveBeenCalledWith(
      constants.ENV.INLINED_SOCKET_CLI_VERSION,
    )
    expect(showHelp).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(0)
  })

  it('runs the configured default subcommand when no command is supplied', async () => {
    const run = vi.fn()
    await meowWithSubcommands(
      {
        name: 'tool',
        argv: [],
        importMeta,
        subcommands: { status: { description: 'show status', run } },
      },
      { defaultSub: 'status' },
    )

    expect(run).toHaveBeenCalledWith([], importMeta, { parentName: 'tool' })
  })

  it('resolves aliases to hidden target commands while keeping hidden aliases private', async () => {
    const showHelp = vi.fn()
    setParsedFlags({ help: true })
    mockMeow.mockReturnValue({
      flags: {
        compactHeader: false,
        config: undefined,
        dryRun: false,
        help: true,
        json: false,
        markdown: false,
        org: undefined,
        silence: false,
        spinner: true,
        version: false,
      },
      showHelp,
    })

    await meowWithSubcommands(
      {
        name: 'tool',
        argv: ['--help'],
        importMeta,
        subcommands: {
          visible: { description: 'public operation', run: vi.fn() },
          hidden: {
            description: 'internal operation',
            hidden: true,
            run: vi.fn(),
          },
        },
      },
      {
        aliases: {
          v: { argv: ['visible'], description: 'short name' },
          x: { argv: ['hidden'], description: 'internal alias', hidden: true },
        },
      },
    )

    const help = mockMeow.mock.calls.at(-1)?.[0].help as string
    expect(help).toContain('visible')
    expect(help).toContain('short name')
    expect(help).not.toContain('internal operation')
    expect(help).not.toContain('internal alias')
    expect(showHelp).toHaveBeenCalledWith(0)
  })

  it.each([false, true])(
    'documents environment variables for the selected build (native=%s)',
    async native => {
      vi.stubEnv('SOCKET_SEA_BUILD', String(native))
      onTestFinished(() => vi.unstubAllEnvs())
      const showHelp = vi.fn()
      setParsedFlags({ help: true })
      mockMeow.mockReturnValue({
        flags: {
          compactHeader: false,
          config: undefined,
          dryRun: false,
          help: true,
          json: false,
          markdown: false,
          org: undefined,
          silence: false,
          spinner: true,
          version: false,
        },
        showHelp,
      })
      const publicNames = [
        'analytics',
        'audit-log',
        'ci',
        'cdxgen',
        'config',
        'dependencies',
        'fix',
        'install',
        'license',
        'login',
        'logout',
        'manifest',
        'npm',
        'npx',
        'optimize',
        'organization',
        'package',
        'patch',
        'raw-npm',
        'raw-npx',
        'repository',
        'scan',
        'threat-feed',
        'uninstall',
        'wrapper',
      ]
      const subcommands = Object.fromEntries(
        publicNames.map(name => [name, { description: name, run: vi.fn() }]),
      )

      await meowWithSubcommands({
        name: 'socket',
        argv: ['--help-full'],
        importMeta,
        subcommands,
      })

      const help = mockMeow.mock.calls.at(-1)?.[0].help as string
      expect(help).toContain('Environment variables for development')
      expect(help).toContain('SOCKET_CLI_GITHUB_TOKEN')
      expect(help.includes('SOCKET_CLI_ACCEPT_RISKS')).toBe(!native)
      expect(help.includes('SOCKET_CLI_VIEW_ALL_RISKS')).toBe(!native)
      expect(showHelp).toHaveBeenCalledWith(0)
    },
  )

  it('prints a successful no-op for a subcommand group in dry-run mode', async () => {
    const showHelp = vi.fn()
    setParsedFlags({ dryRun: true })
    mockMeow.mockReturnValue({
      flags: {
        compactHeader: false,
        config: undefined,
        dryRun: true,
        help: false,
        json: false,
        markdown: false,
        org: undefined,
        silence: false,
        spinner: true,
        version: false,
      },
      showHelp,
    })

    await meowWithSubcommands({
      name: 'tool',
      argv: [],
      importMeta,
      subcommands: {},
    })

    expect(mockLogger.log).toHaveBeenCalledWith(
      expect.stringContaining('No-op, call a sub-command'),
    )
    expect(process.exitCode).toBe(0)
    expect(showHelp).not.toHaveBeenCalled()
  })

  it('prints a compact diagnostic header with an environment token and configured organization', async () => {
    constants.ENV.VITEST = false
    constants.ENV.SOCKET_CLI_API_TOKEN = 'environment-token'
    mockGetConfigValueOrUndef.mockImplementation(key =>
      key === 'defaultOrg' ? 'configured-org' : undefined,
    )
    setParsedFlags({ compactHeader: true })
    mockMeow.mockReturnValue({
      flags: {
        compactHeader: true,
        config: undefined,
        dryRun: false,
        help: false,
        json: false,
        markdown: false,
        org: undefined,
        silence: false,
        spinner: true,
        version: false,
      },
      showHelp: vi.fn(),
    })

    await meowWithSubcommands({
      name: 'tool',
      argv: [],
      importMeta,
      subcommands: {},
    })

    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.stringContaining('token: sk-test*** (env)'),
    )
    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.stringContaining('org: configured-org'),
    )
  })

  it('shows the disabled-token state and marks config-sourced credentials', async () => {
    constants.ENV.VITEST = false
    mockGetConfigValueOrUndef.mockImplementation(key =>
      key === 'apiToken' ? 'saved-token' : undefined,
    )
    mockIsConfigFromFlag.mockReturnValue(true)
    setParsedFlags({ compactHeader: true })
    mockMeow.mockReturnValue({
      flags: {
        compactHeader: true,
        config: undefined,
        dryRun: false,
        help: false,
        json: false,
        markdown: false,
        org: undefined,
        silence: false,
        spinner: true,
        version: false,
      },
      showHelp: vi.fn(),
    })

    await meowWithSubcommands({
      name: 'tool',
      argv: [],
      importMeta,
      subcommands: {},
    })

    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.stringContaining('token: sk-test*** (--config flag)'),
    )

    constants.ENV.SOCKET_CLI_NO_API_TOKEN = '1'
    await meowWithSubcommands({
      name: 'tool',
      argv: [],
      importMeta,
      subcommands: {},
    })
    expect(mockOverrideConfigApiToken).toHaveBeenCalledWith(undefined)
    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.stringContaining('token: (disabled)'),
    )
  })

  it('applies a config flag and selects the CI spinner when spinner output is disabled', async () => {
    setParsedFlags({ config: '{"defaultOrg":"flag-org"}', spinner: false })
    mockMeow.mockReturnValue({
      flags: {
        compactHeader: false,
        config: '{"defaultOrg":"flag-org"}',
        dryRun: false,
        help: false,
        json: false,
        markdown: false,
        org: undefined,
        silence: false,
        spinner: false,
        version: false,
      },
      showHelp: vi.fn(),
    })

    await meowWithSubcommands({
      name: 'tool',
      argv: [],
      importMeta,
      subcommands: {},
    })

    expect(mockOverrideCachedConfig).toHaveBeenCalledWith(
      '{"defaultOrg":"flag-org"}',
    )
  })

  it('reports missing public root commands when the command registry is incomplete', async () => {
    await meowWithSubcommands({
      name: 'socket',
      argv: [],
      importMeta,
      subcommands: { scan: { description: 'scan projects', run: vi.fn() } },
    })

    expect(mockLogger.fail).toHaveBeenCalledWith(
      'Found commands in the list that were not marked as public or not defined at all:',
      expect.stringContaining("'analytics'"),
    )
  })

  it('shows help for a parsed subcommand and records its diagnostic name', () => {
    const showHelp = vi.fn()
    setParsedFlags({ help: true, spinner: false })
    mockMeow.mockReturnValue({
      flags: {
        compactHeader: false,
        config: undefined,
        dryRun: false,
        help: true,
        json: false,
        markdown: false,
        org: undefined,
        silence: false,
        spinner: false,
        version: false,
      },
      showHelp,
    })

    meowOrExit({
      argv: ['--help'],
      config: {
        commandName: 'list',
        description: 'list items',
        hidden: false,
        flags: { help: { type: 'boolean' } },
        help: () => 'List help',
      },
      parentName: 'socket items',
      importMeta,
    })

    expect(showHelp).toHaveBeenCalledWith(0)
    expect(getLastSeenCommand()).toBe('socket items list')
  })

  it.each([
    ['true', true, false, true],
    ['true', false, false, false],
    ['true', true, true, false],
    ['false', true, false, false],
  ] as const)(
    'selects the header spinner for build=%s spinner=%s help=%s',
    (build, spinner, help, tracksHeader) => {
      constants.ENV.VITEST = false
      mockGetVisibleTokenPrefix.mockReturnValueOnce('')
      setParsedFlags({ org: 'fixture-org', spinner, help })
      const stderr = vi.spyOn(process, 'stderr', 'get').mockReturnValue(
        Object.create(process.stderr, {
          isTTY: { value: true },
          hasColors: { value: () => true },
          columns: { value: 180 },
          rows: { value: 30 },
        }),
      )
      const stdout = vi
        .spyOn(process, 'stdout', 'get')
        .mockReturnValue(
          Object.create(process.stdout, { isTTY: { value: true } }),
        )
      vi.stubEnv('CI', undefined)
      vi.stubEnv('TERM', 'xterm-256color')
      vi.stubEnv('TERM_PROGRAM', 'xterm')
      vi.stubEnv('NO_COLOR', undefined)
      vi.stubEnv('NO_MOTION', undefined)
      vi.stubEnv('SOCKET_SEA_BUILD', build)
      try {
        meowOrExit({
          argv: [],
          config: {
            commandName: 'list',
            description: 'list items',
            hidden: false,
            flags: {},
            help: () => 'List help',
          },
          parentName: 'socket items',
          importMeta,
        })
        const header = String(mockLogger.error.mock.calls[0]?.[0])
        expect(header).toContain('\x1b[38;2;115;215;250mfixture-org\x1b[39m')
        expect(header).toContain('\x1b[38;2;229;192;123m(not set)\x1b[39m')
        expect(header).toMatch(/[\u2801-\u28ff]/u)
        expect(Boolean(constants.spinner.workingHeader?.visible())).toBe(
          tracksHeader,
        )
      } finally {
        constants.spinner.workingHeader = undefined
        stderr.mockRestore()
        stdout.mockRestore()
        vi.unstubAllEnvs()
      }
    },
  )

  it('reports unregistered root commands instead of hiding them from help output', async () => {
    await meowWithSubcommands({
      name: 'socket',
      argv: [],
      importMeta,
      subcommands: {
        unexpected: { description: 'unregistered command', run: vi.fn() },
      },
    })

    expect(mockLogger.fail).toHaveBeenCalledWith(
      'Received an unknown command:',
      'unexpected',
    )
  })

  it('handles the legacy version flag explicitly when a command does not define it', () => {
    const exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never)
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)
    setParsedFlags({ version: true })

    try {
      expect(() =>
        meowOrExit({
          argv: ['--version'],
          config: {
            commandName: 'list',
            description: 'list items',
            hidden: false,
            flags: {},
            help: () => 'List help',
          },
          parentName: 'socket items',
          importMeta,
        }),
      ).toThrow('process.exit called')
      expect(exitSpy).toHaveBeenCalledWith(2)
      expect(consoleError).toHaveBeenCalledWith('Unknown flag\n--version')
    } finally {
      exitSpy.mockRestore()
      consoleError.mockRestore()
    }
  })

  it('renders the header without token origin when no token source is configured', async () => {
    constants.ENV.VITEST = false
    constants.ENV.SOCKET_CLI_API_TOKEN = ''
    mockGetConfigValueOrUndef.mockReturnValue(undefined)

    await meowWithSubcommands({
      name: 'tool',
      argv: [],
      importMeta,
      subcommands: {},
    })

    const header = String(mockLogger.error.mock.calls[0]?.[0]).replaceAll(
      new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g'),
      '',
    )
    expect(header).toContain('token: sk-test***, org: (not set)')
    expect(header).not.toContain('(env)')
  })

  it('applies the explicit API token to configuration before command dispatch', async () => {
    constants.ENV.SOCKET_CLI_API_TOKEN = 'environment-token'
    const run = vi.fn()

    await meowWithSubcommands({
      name: 'tool',
      argv: ['run'],
      importMeta,
      subcommands: { run: { description: 'run task', run } },
    })

    expect(mockOverrideConfigApiToken).toHaveBeenCalledWith('environment-token')
    expect(run).toHaveBeenCalledOnce()
  })

  it('reports invalid configuration and exits before dispatch', async () => {
    constants.ENV.SOCKET_CLI_CONFIG = '{invalid'
    mockOverrideCachedConfig.mockReturnValue({
      ok: false,
      message: 'configuration must be valid JSON',
    })
    const run = vi.fn()

    await meowWithSubcommands(
      {
        name: 'tool',
        argv: ['run'],
        importMeta,
        subcommands: { run: { description: 'run task', run } },
      },
      { flags: { config: { type: 'string' } } },
    )

    expect(mockLogger.fail).toHaveBeenCalledWith(
      'configuration must be valid JSON',
    )
    expect(run).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(2)
  })
})

describe('meow command parsing', () => {
  it('records the latest parsed command for diagnostics', () => {
    meowOrExit({
      argv: ['--json'],
      config: {
        commandName: 'list',
        description: 'list items',
        hidden: false,
        flags: { help: { type: 'boolean' } },
        help: () => 'List help',
      },
      parentName: 'socket items',
      importMeta,
    })

    expect(getLastSeenCommand()).toBe('socket items list')
  })
})
