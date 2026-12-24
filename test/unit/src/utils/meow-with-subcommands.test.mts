import { stripVTControlCharacters } from 'node:util'

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

const animateHelpHeader = vi.hoisted(() => vi.fn(async () => false))
const mockMeow = vi.hoisted(() => vi.fn())
const mockDebugLog = vi.hoisted(() => vi.fn())
const mockBrowseHelp = vi.hoisted(() => vi.fn())
const mockWithNativeUi = vi.hoisted(() => vi.fn())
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

vi.mock('../../../../src/utils/terminal/header/render.mts', async original => ({
  ...(await original<
    typeof import('../../../../src/utils/terminal/header/render.mts')
  >()),
  animateHelpHeader,
}))
vi.mock('meow', () => ({ default: mockMeow }))
vi.mock('../../../../src/sea/native-ui.mts', () => ({
  withNativeUi: mockWithNativeUi,
}))
vi.mock('../../../../src/constants.mts', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../../../../src/constants.mts')>()
  return {
    ...actual,
    default: {
      __proto__: actual.default,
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
  debugLog: mockDebugLog,
  isDebug: vi.fn(() => false),
}))
vi.mock('../../../../src/utils/sdk.mts', () => ({
  getVisibleTokenPrefix: mockGetVisibleTokenPrefix,
}))

import constants from '../../../../src/constants.mts'
import {
  getHeaderStyle,
  getLastSeenCommand,
  getReportHeaderDetails,
  meowOrExit,
  meowWithSubcommands,
} from '../../../../src/utils/meow-with-subcommands.mts'
import { headerRows } from '../../../../src/utils/terminal/header/block-logo.mts'
import { configureInteraction } from '../../../../src/utils/terminal/session.mts'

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

function publicCommands(native: boolean) {
  const publicNames = [
    ...(native
      ? [
          'pnpm',
          'yarn',
          'pip',
          'uv',
          'cargo',
          'go',
          'gem',
          'bundle',
          'bundler',
          'nuget',
        ]
      : []),
    'analytics',
    'audit-log',
    'ci',
    'cdxgen',
    'config',
    'deps',
    'fix',
    'install',
    'license',
    'login',
    'logout',
    'manifest',
    'npm',
    'npx',
    'optimize',
    'org',
    'package',
    'patch',
    'raw-npm',
    'raw-npx',
    'repository',
    'scan',
    'sfw',
    'threat-feed',
    'uninstall',
    'wrapper',
  ]
  return Object.fromEntries(
    publicNames.map(name => [name, { description: name, run: vi.fn() }]),
  )
}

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
    const subcommands = publicCommands(false)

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
    'documents full help for the selected build (native=%s)',
    async native => {
      vi.stubEnv('SOCKET_SEA_BUILD', String(native))
      onTestFinished(() => vi.unstubAllEnvs())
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
      const subcommands = publicCommands(native)

      await meowWithSubcommands({
        name: 'socket',
        argv: [native ? '--help-text' : '--help-full'],
        importMeta,
        subcommands,
      })

      const help = mockMeow.mock.calls.at(-1)?.[0].help as string
      expect(help).toContain(native ? '--help-text' : '--help-full')
      expect(help).not.toContain(native ? '--help-full' : '--help-text')
      expect(help).toContain('Flags')
      expect(help).toContain('Debug settings')
      expect(help.includes('socket pip')).toBe(native)
      expect(help.includes('Use sfw npm.')).toBe(!native)
      expect(help.includes('SOCKET_CLI_ACCEPT_RISKS')).toBe(!native)
      expect(help.includes('SOCKET_CLI_VIEW_ALL_RISKS')).toBe(!native)
      expect(help).toContain('SOCKET_CLI_GITHUB_TOKEN')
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

  it.each([
    [false, false],
    [true, false],
    [true, true],
  ])(
    'masks the token in the compact header (native=%s, color=%s)',
    async (native, color) => {
      vi.stubEnv('SOCKET_SEA_BUILD', String(native))
      vi.stubEnv('CI', undefined)
      configureInteraction({})
      vi.stubEnv('TERM', 'xterm-256color')
      vi.stubEnv('COLORTERM', 'truecolor')
      vi.stubEnv('NO_COLOR', undefined)
      const stderr = vi.spyOn(process, 'stderr', 'get').mockReturnValue(
        Object.create(process.stderr, {
          hasColors: { value: () => color },
          isTTY: { value: color },
        }),
      )
      onTestFinished(() => {
        stderr.mockRestore()
        vi.unstubAllEnvs()
        configureInteraction({})
      })
      constants.ENV.VITEST = false
      constants.ENV.SOCKET_CLI_API_TOKEN = 'environment-token'
      mockGetConfigValueOrUndef.mockImplementation(key =>
        key === 'defaultOrg' ? 'configured-org' : undefined,
      )
      setParsedFlags(native ? { header: 'compact' } : { compactHeader: true })
      await meowWithSubcommands({
        name: 'socket scan',
        argv: [],
        importMeta,
        subcommands: {},
      })
      const version = 'v' + constants.ENV.INLINED_SOCKET_CLI_VERSION
      const header = String(mockLogger.error.mock.calls[0]?.[0])
      expect(stripVTControlCharacters(header)).toBe(
        native
          ? `socket scan · ${version} · org: configured-org · token sk-test*** (env)`
          : `CLI: ${version} | cmd: socket scan | org: configured-org | token: sk-test*** (env)`,
      )
      expect(header.includes('\x1b[38;2;115;215;250m')).toBe(color)
    },
  )

  it.each([
    [false, 'compact', 'token: saved'],
    [true, 'compact', 'token saved'],
    [true, 'full', 'token: saved'],
  ])(
    'shows saved tokens without reading a token prefix (native=%s, header=%s)',
    async (native, style, label) => {
      vi.stubEnv('SOCKET_SEA_BUILD', String(native))
      onTestFinished(() => {
        vi.unstubAllEnvs()
        mockGetConfigValueOrUndef.mockReset()
      })
      constants.ENV.VITEST = false
      mockGetConfigValueOrUndef.mockImplementation(key =>
        key === 'authType' ? 'external-token' : undefined,
      )
      setParsedFlags(native ? { header: style } : { compactHeader: true })

      await meowWithSubcommands({
        name: 'socket scan',
        argv: [],
        importMeta,
        subcommands: {},
      })

      const header = String(mockLogger.error.mock.calls[0]?.[0])
      expect(stripVTControlCharacters(header)).toContain(label)
      expect(mockGetVisibleTokenPrefix).not.toHaveBeenCalled()
    },
  )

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
      'Help lists a missing or hidden command:',
      'analytics',
    )
  })

  it('disables an explicitly interactive subcommand in a noninteractive standalone session', () => {
    vi.stubEnv('SOCKET_SEA_BUILD', 'true')
    configureInteraction({ interactive: false })
    setParsedFlags({ interactive: true, spinner: false })
    try {
      meowOrExit({
        argv: ['--interactive'],
        config: {
          commandName: 'list',
          description: 'list items',
          hidden: false,
          flags: { interactive: { type: 'boolean' } },
          help: () => 'List help',
        },
        parentName: 'socket items',
        importMeta,
      })

      expect(mockMeow.mock.results.at(-1)?.value.flags.interactive).toBe(false)
    } finally {
      vi.unstubAllEnvs()
      configureInteraction({})
    }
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
    { fromFlag: false, envToken: false, fileLabels: 2 },
    { fromFlag: false, envToken: true, fileLabels: 1 },
    { fromFlag: true, envToken: false, fileLabels: 0 },
  ])(
    'labels the source without exposing the token (flag: $fromFlag, env token: $envToken)',
    async ({ envToken, fileLabels, fromFlag }) => {
      constants.ENV.VITEST = false
      constants.ENV.SOCKET_CLI_API_TOKEN = envToken ? 'private-value' : ''
      mockGetConfigValueOrUndef.mockImplementation(key =>
        key === 'defaultOrg'
          ? 'fixture-org'
          : key === 'apiToken'
            ? 'private-value'
            : undefined,
      )
      mockIsConfigFromFlag.mockReturnValue(fromFlag)
      if (fromFlag) {
        setParsedFlags({ config: '{"defaultOrg":"fixture-org"}' })
      }
      const stderr = vi.spyOn(process, 'stderr', 'get').mockReturnValue(
        Object.create(process.stderr, {
          isTTY: { value: true },
          hasColors: { value: () => true },
        }),
      )
      vi.stubEnv('TERM', 'xterm-256color')
      vi.stubEnv('TERM_PROGRAM', 'xterm')
      vi.stubEnv('NO_COLOR', undefined)
      try {
        await meowWithSubcommands({
          name: 'tool',
          argv: [],
          importMeta,
          subcommands: {},
        })
        const header = String(mockLogger.error.mock.calls[0]?.[0])
        expect(
          header.split('\x1b[38;2;153;152;159m(config.json)\x1b[39m'),
        ).toHaveLength(fileLabels + 1)
        expect(header.includes('(env)')).toBe(envToken)
        expect(
          header.split('override: \x1b[38;2;255;163;92m--config\x1b[39m'),
        ).toHaveLength(fromFlag ? 2 : 1)
        expect(header).not.toContain('private-value')
        expect(header).not.toContain('settings read-only')
      } finally {
        mockIsConfigFromFlag.mockReturnValue(false)
        stderr.mockRestore()
        mockGetConfigValueOrUndef.mockReset()
        vi.unstubAllEnvs()
      }
    },
  )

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
        const missing = help ? 'no token' : 'none'
        expect(header).toContain(`\x1b[38;2;153;152;159m${missing}\x1b[39m`)
        if (help) {
          expect(header).toContain('\x1b[38;2;153;152;159m·\x1b[39m')
          expect(header.split('\n')).toHaveLength(headerRows.length)
        }
        expect(stripVTControlCharacters(header)).toContain(headerRows[0])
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

  it.each([
    [false, '(not set)'],
    [true, 'none'],
  ] as const)(
    'omits the token origin for isTTY=%s when none is configured',
    async (isTTY, missingOrg) => {
      constants.ENV.VITEST = false
      constants.ENV.SOCKET_CLI_API_TOKEN = ''
      mockGetConfigValueOrUndef.mockReturnValue(undefined)
      vi.stubEnv('TERM', 'xterm')
      const stderr = vi
        .spyOn(process, 'stderr', 'get')
        .mockReturnValue(
          Object.create(process.stderr, { isTTY: { value: isTTY } }),
        )
      onTestFinished(() => {
        stderr.mockRestore()
        vi.unstubAllEnvs()
      })

      await meowWithSubcommands({
        name: 'tool',
        argv: [],
        importMeta,
        subcommands: {},
      })

      const header = stripVTControlCharacters(
        String(mockLogger.error.mock.calls[0]?.[0]),
      )
      expect(header).toContain(
        isTTY
          ? `org: ${missingOrg}, token: sk-test***`
          : `token: sk-test***, org: ${missingOrg}`,
      )
      expect(header).not.toContain('(env)')
    },
  )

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

describe('native header style', () => {
  beforeEach(() => {
    vi.stubEnv('SOCKET_SEA_BUILD', 'true')
    onTestFinished(() => vi.unstubAllEnvs())
  })

  it('respects explicit styles and keeps data output clean', () => {
    expect(getHeaderStyle({})).toBe('full')
    expect(getHeaderStyle({ header: 'compact' })).toBe('compact')
    constants.ENV.CI = true
    expect(getHeaderStyle({})).toBe('compact')
    expect(getHeaderStyle({ header: 'full' })).toBe('full')
    for (const key of ['json', 'markdown', 'silence']) {
      expect(getHeaderStyle({ header: 'full', [key]: true })).toBe('none')
    }
  })

  it('explains how to fix an invalid style', () => {
    expect(() => getHeaderStyle({ header: 'large' })).toThrow('--header=full')
  })
})

it('labels forced configuration and disabled API tokens in the terminal banner', async ({
  onTestFinished,
}) => {
  constants.ENV.VITEST = false
  constants.ENV.SOCKET_CLI_CONFIG = '{"defaultOrg":"fixture"}'
  constants.ENV.SOCKET_CLI_NO_API_TOKEN = '1'
  mockGetVisibleTokenPrefix.mockReturnValueOnce('')
  const stderr = vi.spyOn(process, 'stderr', 'get').mockReturnValue(
    Object.create(process.stderr, {
      hasColors: { value: () => true },
      isTTY: { value: true },
    }),
  )
  onTestFinished(() => {
    stderr.mockRestore()
    vi.unstubAllEnvs()
  })
  vi.stubEnv('TERM', 'xterm-256color')
  vi.stubEnv('NO_COLOR', undefined)
  vi.stubEnv('SOCKET_SEA_BUILD', 'false')
  await meowWithSubcommands({
    argv: [],
    importMeta,
    name: 'socket',
    subcommands: {},
  })
  const header = stripVTControlCharacters(
    String(mockLogger.error.mock.calls[0]?.[0]),
  )
  expect(header).toContain('SOCKET_CLI_CONFIG')
  expect(header).toContain('SOCKET_CLI_NO_API_TOKEN')
  expect(header).toContain('token: disabled')
  expect(getHeaderStyle({ banner: false })).toBe('none')
  vi.stubEnv('SOCKET_SEA_BUILD', 'true')
  expect(getHeaderStyle({ header: 'none' })).toBe('none')
})

it.each([
  [true, false, false],
  [true, false, true],
  [false, false, false],
  [false, true, false],
])(
  'uses native terminal help and falls back to text or animation (shown=%s, animation=%s, graphics=%s)',
  async (shown, animation, graphic) => {
    const stderr = vi.spyOn(process, 'stderr', 'get').mockReturnValue(
      Object.create(process.stderr, {
        columns: { value: 164 },
        hasColors: { value: () => graphic },
        rows: { value: 54 },
        isTTY: { value: true },
      }),
    )
    const stdout = vi.spyOn(process, 'stdout', 'get').mockReturnValue(
      Object.create(process.stdout, {
        columns: { value: 96 },
        isTTY: { value: true },
      }),
    )
    const stdin = vi
      .spyOn(process, 'stdin', 'get')
      .mockReturnValue(Object.create(process.stdin, { isTTY: { value: true } }))
    vi.stubEnv('SOCKET_SEA_BUILD', 'true')
    vi.stubEnv('CI', undefined)
    vi.stubEnv('TERM', 'xterm-256color')
    vi.stubEnv('TERM_PROGRAM', graphic ? 'iTerm.app' : undefined)
    vi.stubEnv('TERM_PROGRAM_VERSION', '3.7.9')
    vi.stubEnv('STY', undefined)
    vi.stubEnv('TMUX', undefined)
    vi.stubEnv('NO_COLOR', undefined)
    vi.stubEnv('NO_MOTION', animation ? undefined : '1')
    constants.ENV.VITEST = !animation
    setParsedFlags({ help: true, spinner: animation })
    animateHelpHeader.mockResolvedValue(animation)
    mockWithNativeUi.mockImplementationOnce(async use => {
      if (!shown) {
        throw new Error('native library unavailable')
      }
      return await use({ browseHelp: mockBrowseHelp })
    })
    mockBrowseHelp.mockImplementation((_sections, _header, graphics) => {
      // Repaint the same missing style twice before leaving the screen.
      graphics?.selection(1, 2, 80, '#123456')
      graphics?.selection(1, 2, 80, '#123456')
      expect(mockDebugLog).not.toHaveBeenCalled()
      return true
    })
    try {
      await meowWithSubcommands({
        argv: ['--help'],
        importMeta,
        name: 'socket',
        subcommands: publicCommands(true),
      })
      expect(mockWithNativeUi).toHaveBeenCalledOnce()
      expect(
        mockMeow.mock.results.at(-1)?.value.showHelp,
      ).toHaveBeenCalledTimes(shown || animation ? 0 : 1)
      if (animation) {
        expect(animateHelpHeader).toHaveBeenCalledOnce()
      }
      if (graphic) {
        expect(mockDebugLog).toHaveBeenCalledExactlyOnceWith(
          'notice',
          'Skipped Help artwork for %s',
          '#123456/',
        )
        expect(process.exitCode).toBe(0)
      } else if (shown) {
        expect(mockDebugLog).not.toHaveBeenCalled()
        expect(mockBrowseHelp).toHaveBeenCalledWith(
          expect.any(Array),
          expect.any(String),
          undefined,
          false,
          'socket --help',
          expect.any(Object),
          expect.objectContaining({ color: expect.any(Boolean) }),
        )
        expect(process.exitCode).toBe(0)
      }
    } finally {
      stderr.mockRestore()
      stdout.mockRestore()
      stdin.mockRestore()
      vi.unstubAllEnvs()
    }
  },
)

it('supplies the current native report header to the renderer', () => {
  vi.stubEnv('SOCKET_SEA_BUILD', 'true')
  vi.stubEnv('CI', undefined)
  vi.stubEnv('TERM', 'xterm-256color')
  onTestFinished(() => vi.unstubAllEnvs())
  const stderr = vi
    .spyOn(process, 'stderr', 'get')
    .mockReturnValue(Object.create(process.stderr, { isTTY: { value: true } }))
  onTestFinished(() => stderr.mockRestore())
  setParsedFlags({ header: 'full' })
  meowOrExit({
    argv: [],
    importMeta,
    parentName: 'socket',
    config: {
      commandName: 'audit-log',
      description: 'Audit log',
      hidden: false,
      flags: {},
      help: () => '',
    },
  })
  expect(getReportHeaderDetails('socket audit-log')).toMatchObject({
    details: expect.arrayContaining([
      expect.stringContaining('socket audit-log'),
    ]),
  })
})
