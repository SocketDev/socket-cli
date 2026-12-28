import meow from 'meow'
import terminalLink from 'terminal-link'
import colors from 'yoctocolors-cjs'

import {
  getConfigValueOrUndef,
  isConfigFromFlag,
  overrideCachedConfig,
  overrideConfigApiToken,
} from './config.mts'
import { debugLog, isDebug } from './debug.mts'
import { InputError } from './errors.mts'
import { logger } from './logger.mts'
import { getOwn, hasOwn, toSortedObject } from './objects.mts'
import { getFlagListOutput, getHelpListOutput } from './output-formatting.mts'
import { normalizePath } from './path.mts'
import { getVisibleTokenPrefix } from './sdk.mts'
import { getCliSpinners } from './spinner.mts'
import { indentString, trimNewlines } from './strings.mts'
import { isSeaBuild } from '../build-target.mts'
import constants, {
  API_V0_URL,
  CONFIG_KEY_API_TOKEN,
  CONFIG_KEY_AUTH_TYPE,
  CONFIG_KEY_DEFAULT_ORG,
  FLAG_CONFIG,
  FLAG_HELP_FULL,
  FLAG_ORG,
} from '../constants.mts'
import { commonFlags } from '../flags.mts'
import { withNativeUi } from '../sea/native-ui.mts'
import {
  formatAsciiHeader,
  formatHeaderStatus,
  headerLabels,
} from './terminal/header/metadata.mts'
import {
  animateHelpHeader,
  getHelpLogo,
  headerVersionLines,
  renderTerminalHeader,
  supportsHeaderColor,
  supportsInlineHeader,
  trackWorkingHeader,
} from './terminal/header/render.mts'
import {
  deprecatedHelpCommands,
  helpCatalogForBuild,
} from './terminal/help/catalog.mts'
import { commandColumns, deprecatedSection } from './terminal/help/commands.mts'
import { warningRgb } from './terminal/help/palette.mts'
import {
  canUseNativeUi,
  configureInteraction,
  getTerminalEnv,
  isAgentSession,
  nonInteractive,
} from './terminal/session.mts'
import { socketPackageLink } from './terminal-link.mts'
import { tildify } from './tildify.mts'

import type { MeowFlag, MeowFlags } from '../flags.mts'
import type { HeaderDetails, HeaderMode } from './terminal/header/render.mts'
import type { HelpSection } from './terminal/help/commands.mts'
import type { Options, Result } from 'meow'

export interface CliAlias {
  description: string
  argv: readonly string[]
  hidden?: boolean | undefined
}

export type CliAliases = Record<string, CliAlias>

export type CliSubcommandRun = (
  argv: string[] | readonly string[],
  importMeta: ImportMeta,
  context: { parentName: string; rawArgv?: readonly string[] },
) => Promise<void> | void

export interface CliSubcommand {
  group?: 'firewall'
  description: string
  hidden?: boolean | undefined
  // Commands that forward arguments can restrict which flags Socket parses.
  socketArgs?: (argv: readonly string[]) => string[]
  run: CliSubcommandRun
}

// Property names are picked such that the name is at the top when the props
// get ordered by alphabet while flags is near the bottom and the help text
// at the bottom, because they tend ot occupy the most lines of code.
export interface CliCommandConfig {
  commandName: string
  description: string
  hidden: boolean
  flags: MeowFlags
  help: (command: string, config: CliCommandConfig) => string
}

export interface CliCommandContext {
  parentName: string
  rawArgv?: string[] | readonly string[]
}

export interface MeowConfig {
  name: string
  argv: string[] | readonly string[]
  importMeta: ImportMeta
  subcommands: Record<string, CliSubcommand>
}

// Use the same flag boundary for initial parsing and top-level errors.
export function socketCommandArgs(
  subcommands: MeowConfig['subcommands'],
  argv: MeowConfig['argv'],
) {
  return subcommands[argv[0] ?? '']?.socketArgs?.(argv.slice(1)) ?? argv
}

export interface MeowOptions extends Omit<Options<any>, 'argv' | 'importMeta'> {
  aliases?: CliAliases | undefined
  // When no sub-command is given, default to this sub-command.
  defaultSub?: string | undefined
}

const HELP_INDENT = 2

const HELP_PAD_NAME = 28

/**
 * Find the best matching command name for a typo.
 */
function findBestCommandMatch(
  input: string,
  subcommands: Record<string, unknown>,
  aliases: Record<string, unknown>,
): string | null {
  let bestMatch = null
  let bestScore = Infinity
  const allCommands = [...Object.keys(subcommands), ...Object.keys(aliases)]
  for (const command of allCommands) {
    const distance = levenshteinDistance(
      input.toLowerCase(),
      command.toLowerCase(),
    )
    const maxLength = Math.max(input.length, command.length)
    // Only suggest if the similarity is reasonable (more than 50% similar).
    if (distance < maxLength * 0.5 && distance < bestScore) {
      bestScore = distance
      bestMatch = command
    }
  }
  return bestMatch
}

// List the supplied override names, even when a higher-priority input wins.
// isConfigFromFlag() also covers environment overrides, so use the parsed flag.
function configOverrideNames(hasConfigFlag: boolean): string[] {
  const names: string[] = []
  if (hasConfigFlag) {
    names.push(FLAG_CONFIG)
  }
  if (constants.ENV.SOCKET_CLI_CONFIG) {
    names.push('SOCKET_CLI_CONFIG')
  }
  if (constants.ENV.SOCKET_CLI_NO_API_TOKEN) {
    names.push('SOCKET_CLI_NO_API_TOKEN')
  }
  return names
}

function getTokenOrigin(interactive: boolean, configOrigin: string): string {
  if (constants.ENV.SOCKET_CLI_NO_API_TOKEN) {
    return ''
  }
  if (constants.ENV.SOCKET_CLI_API_TOKEN) {
    return '(env)'
  }
  const configToken = getConfigValueOrUndef(CONFIG_KEY_API_TOKEN)
  if (configToken) {
    if (interactive) {
      return configOrigin
    }
    return isConfigFromFlag() ? '(--config flag)' : '(config)'
  }
  return ''
}

/**
 * Generate the ASCII banner header for Socket CLI commands.
 */
function getAsciiHeader(
  command: string,
  orgFlag: string | undefined,
  compactMode: boolean = false,
  headerMode: HeaderMode = 'static',
  hasConfigFlag = false,
  env = getTerminalEnv(),
): { text: string; details?: HeaderDetails } {
  // Note: In tests we return <redacted> because otherwise snapshots will fail.
  const { REDACTED } = constants
  const redacting = constants.ENV.VITEST

  // Version display: show hash in debug mode, otherwise show semantic version.
  const fullVersion = constants.ENV.INLINED_SOCKET_CLI_VERSION
  const versionHash = constants.ENV.INLINED_SOCKET_CLI_VERSION_HASH
  const cliVersion = redacting
    ? REDACTED
    : isDebug()
      ? versionHash
      : `v${fullVersion}`

  const nodeVersion = redacting ? REDACTED : process.version
  const showNodeVersion = !redacting && isDebug()
  const defaultOrg = getConfigValueOrUndef(CONFIG_KEY_DEFAULT_ORG)
  const configFromFlagDot = isConfigFromFlag() ? '*' : '.'

  // Token display with origin indicator.
  const noApiToken = constants.ENV.SOCKET_CLI_NO_API_TOKEN
  const savedToken =
    !noApiToken &&
    !constants.ENV.SOCKET_CLI_API_TOKEN &&
    !isConfigFromFlag() &&
    getConfigValueOrUndef(CONFIG_KEY_AUTH_TYPE) === 'external-token'
  const tokenPrefix = savedToken ? '' : getVisibleTokenPrefix()
  const tokenLabel = savedToken
    ? 'saved'
    : tokenPrefix
      ? tokenPrefix + '***'
      : ''
  const term = env['TERM']
  const interactive =
    !compactMode && process.stderr.isTTY && term !== 'dumb' && term !== 'linux'
  const overrides =
    interactive && !redacting ? configOverrideNames(hasConfigFlag) : []
  const configOrigin = overrides.length ? '' : '(config.json)'
  const tokenOrigin =
    redacting || savedToken ? '' : getTokenOrigin(interactive, configOrigin)
  // Use the graphical header palette on truecolor terminals and the user's
  // ANSI palette on terminals with fewer colors.
  const trueColor = process.stderr.isTTY && supportsHeaderColor(env)
  const orgColor = trueColor
    ? (value: string) => `\x1b[38;2;115;215;250m${value}\x1b[39m`
    : colors.cyan
  const unsetColor = trueColor
    ? (value: string) => `\x1b[38;2;153;152;159m${value}\x1b[39m`
    : colors.gray
  const disabledColor = trueColor
    ? (value: string) => `\x1b[38;2;255;113;107m${value}\x1b[39m`
    : colors.red
  const originLabel = (origin: string) =>
    origin ? ' ' + unsetColor(origin) : ''
  const org =
    orgFlag || (defaultOrg && defaultOrg !== 'null' ? defaultOrg : undefined)
  const coloredToken = () => colors.green(tokenLabel) + originLabel(tokenOrigin)
  if (compactMode) {
    const token =
      tokenLabel && tokenLabel + (tokenOrigin ? ' ' + tokenOrigin : '')
    if (!isSeaBuild()) {
      const compactToken = noApiToken ? '(disabled)' : token || '(not set)'
      return {
        text: `CLI: ${cliVersion} | cmd: ${command} | org: ${org || '(not set)'} | token: ${compactToken}`,
      }
    }
    if (
      nonInteractive ||
      constants.ENV.CI ||
      !process.stderr.isTTY ||
      'NO_COLOR' in env ||
      term === 'dumb' ||
      !process.stderr.hasColors?.()
    ) {
      return {
        text: formatHeaderStatus({
          command,
          version: cliVersion,
          org,
          token: noApiToken ? headerLabels.disabled : token,
        }),
      }
    }
    return {
      text: formatHeaderStatus({
        command: colors.bold(command),
        version: colors.bold(cliVersion),
        org: org && orgColor(org),
        token: noApiToken
          ? disabledColor(headerLabels.disabled)
          : tokenLabel && coloredToken(),
        unsetColor,
      }),
    }
  }

  const unsetLabel = interactive ? headerLabels.none : '(not set)'
  const disabledLabel = interactive ? headerLabels.disabled : '(disabled)'
  const shownToken = redacting
    ? REDACTED
    : noApiToken
      ? disabledColor(disabledLabel)
      : tokenLabel
        ? coloredToken()
        : unsetColor(unsetLabel)

  const relCwd = redacting ? REDACTED : normalizePath(tildify(process.cwd()))

  // Consolidated org display format.
  const orgOrigin = interactive ? configOrigin : '(config)'
  const orgName = redacting
    ? REDACTED
    : org
      ? orgColor(org) + originLabel(orgFlag ? `(${FLAG_ORG})` : orgOrigin)
      : undefined

  const orgPart = 'org: ' + (orgName ?? unsetColor(unsetLabel))
  if (interactive) {
    const warning = trueColor
      ? (value: string) => `\x1b[38;2;${warningRgb.join(';')}m${value}\x1b[39m`
      : colors.yellow
    if (headerMode === 'help') {
      const dot = ' ' + unsetColor(headerLabels.dot) + ' '
      const status = formatHeaderStatus({
        version: colors.bold(cliVersion),
        org: orgName,
        token: redacting || tokenLabel || noApiToken ? shownToken : undefined,
        unsetColor,
      })
      const details: HeaderDetails = [
        ...headerVersionLines(
          showNodeVersion ? status + dot + 'Node ' + nodeVersion : status,
          showNodeVersion ? overrides : [],
          warning,
          unsetColor(headerLabels.dot),
        ),
        colors.bold(command) + dot + unsetColor('cwd:') + ' ' + relCwd,
      ]
      return { text: renderTerminalHeader(details, headerMode, env), details }
    }
    const details: HeaderDetails = [
      ...headerVersionLines(
        `CLI: ${colors.bold(cliVersion)}`,
        overrides,
        warning,
        unsetColor(headerLabels.divider),
      ),
      `${showNodeVersion ? `Node: ${nodeVersion}, ` : ''}${orgPart}, token: ${shownToken}`,
      `Command: ${colors.bold(command)}, cwd: ${relCwd}`,
    ]
    return { text: renderTerminalHeader(details, headerMode, env), details }
  }

  return {
    text: formatAsciiHeader({
      version: cliVersion,
      mark: configFromFlagDot,
      account: `${showNodeVersion ? `Node: ${nodeVersion}, ` : ''}token: ${shownToken}, ${orgPart}`,
      command,
      cwd: relCwd,
    }),
  }
}

/**
 * Calculate Levenshtein distance between two strings for fuzzy matching.
 */
function levenshteinDistance(a: string, b: string): number {
  const matrix = Array.from({ length: a.length + 1 }, () =>
    Array(b.length + 1).fill(0),
  )
  for (let i = 0; i <= a.length; i++) {
    matrix[i]![0] = i
  }
  for (let j = 0; j <= b.length; j++) {
    matrix[0]![j] = j
  }
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      matrix[i]![j] = Math.min(
        // Deletion.
        matrix[i - 1]![j]! + 1,
        // Insertion.
        matrix[i]![j - 1]! + 1,
        // Substitution.
        matrix[i - 1]![j - 1]! + cost,
      )
    }
  }
  return matrix[a.length]![b.length]!
}

export function getHeaderStyle(flags: Record<string, unknown>) {
  const fallback = constants.ENV.CI || nonInteractive ? 'compact' : 'full'
  if (flags['json'] || flags['markdown'] || flags['silence']) {
    return 'none'
  }
  if (!isSeaBuild()) {
    if (flags['banner'] === false) {
      return 'none'
    }
    return flags['compactHeader'] ? 'compact' : fallback
  }
  const value = flags['header']
  switch (value) {
    case undefined:
      return fallback
    case false:
    case 'no':
    case 'none':
      return 'none'
    case 'full':
    case 'compact':
      return nonInteractive ? 'compact' : value
    default:
      throw new InputError(
        'Use --header=full, --header=compact or --no-header.',
      )
  }
}

/**
 * Emit the Socket CLI banner to stderr for branding and debugging.
 */
export function emitBanner(
  name: string,
  orgFlag: string | undefined,
  compactMode: boolean = false,
  headerMode: HeaderMode = 'static',
  hasConfigFlag = false,
) {
  // Print a banner at the top of each command.
  // This helps with brand recognition and marketing.
  // It also helps with debugging since it contains version and command details.
  // Note: print over stderr to preserve stdout for flags like --json and
  //       --markdown. If we don't do this, you can't use --json in particular
  //       and pipe the result to other tools. By emitting the banner over stderr
  //       you can do something like `socket scan view xyz | jq | process`.
  //       The spinner also emits over stderr for example.
  const { text: header } = getAsciiHeader(
    name,
    orgFlag,
    compactMode,
    headerMode,
    hasConfigFlag,
  )
  logger.error(header)
  return header
}

// For debugging. Whenever you call meowOrExit it will store the command here
// This module exports a getter that returns the current value.
let lastSeenCommand = ''
let readReportHeader:
  | ((
      command: string,
    ) => { details: HeaderDetails; animate: boolean } | undefined)
  | undefined

export function getReportHeaderDetails(command: string) {
  return readReportHeader?.(command)
}

/**
 * Get the last command that was processed by meowOrExit (for debugging).
 */
export function getLastSeenCommand(): string {
  return lastSeenCommand
}

/**
 * Main function for handling CLI with subcommands using meow.
 * @param config Configuration object with name, argv, importMeta, and subcommands.
 * @param options Optional settings like aliases and defaultSub.
 * @example
 * meowWithSubcommands(
 *   { name, argv, importMeta, subcommands },
 *   { aliases, defaultSub }
 * )
 */
export async function meowWithSubcommands(
  config: MeowConfig,
  options?: MeowOptions | undefined,
): Promise<void> {
  const {
    argv: rawArgs,
    importMeta,
    name,
    subcommands,
  } = {
    __proto__: null,
    ...config,
  } as MeowConfig
  const {
    aliases = {},
    defaultSub,
    ...additionalOptions
  } = { __proto__: null, ...options } as MeowOptions
  const flags: MeowFlags = {
    ...commonFlags,
    version: {
      type: 'boolean',
      hidden: true,
      description: 'Print the app version',
    },
    ...getOwn(additionalOptions, 'flags'),
  }

  const skipInput =
    isSeaBuild() &&
    name === 'socket' &&
    (rawArgs[0] === '--no-interactive' || rawArgs[0] === '-n')
  const argv = skipInput ? rawArgs.slice(1) : rawArgs
  const [commandOrAliasName_, ...rawCommandArgv] = argv
  let commandOrAliasName = commandOrAliasName_
  if (!commandOrAliasName && defaultSub) {
    commandOrAliasName = defaultSub
  }

  // No further args or first arg is a flag (shrug).
  const isRootCommand =
    name === 'socket' &&
    (!commandOrAliasName || commandOrAliasName?.startsWith('-'))

  // Try to support `socket <purl>` as a shorthand for `socket package score <purl>`.
  if (!isRootCommand) {
    if (commandOrAliasName?.startsWith('pkg:')) {
      logger.info('Invoking `socket package score`.')
      return await meowWithSubcommands(
        { name, argv: ['package', 'deep', ...argv], importMeta, subcommands },
        options,
      )
    }
    // Support `socket npm/lodash` or whatever as a shorthand, too.
    // Accept any ecosystem and let the remote sort it out.
    if (/^[a-z]+\//.test(commandOrAliasName || '')) {
      logger.info('Invoking `socket package score`.')
      return await meowWithSubcommands(
        {
          name,
          argv: [
            'package',
            'deep',
            `pkg:${commandOrAliasName}`,
            ...rawCommandArgv,
          ],
          importMeta,
          subcommands,
        },
        options,
      )
    }
  }

  if (isRootCommand) {
    const hiddenDebugFlag = !isDebug()

    const headerKey = isSeaBuild() ? 'header' : 'compactHeader'
    flags[headerKey] = {
      ...flags[headerKey],
      hidden: false,
    } as MeowFlag

    flags['config'] = {
      ...flags['config'],
      hidden: false,
    } as MeowFlag

    flags['dryRun'] = {
      ...flags['dryRun'],
      hidden: false,
    } as MeowFlag

    flags['help'] = {
      ...flags['help'],
      hidden: false,
    } as MeowFlag

    const helpKey = isSeaBuild() ? 'helpText' : 'helpFull'
    flags[helpKey] = { ...flags[helpKey], hidden: false } as MeowFlag

    flags['maxOldSpaceSize'] = {
      ...flags['maxOldSpaceSize'],
      hidden: hiddenDebugFlag,
    } as MeowFlag

    flags['maxSemiSpaceSize'] = {
      ...flags['maxSemiSpaceSize'],
      hidden: hiddenDebugFlag,
    } as MeowFlag

    flags['version'] = {
      ...flags['version'],
      hidden: false,
    } as MeowFlag

    delete flags['json']
    delete flags['markdown']
  } else {
    delete flags['help']
    delete flags[isSeaBuild() ? 'helpText' : 'helpFull']
    delete flags['version']
  }

  // This is basically a dry-run parse of cli args and flags. We use this to
  // determine config overrides and expected output mode.
  const cli1 = meow({
    argv: socketCommandArgs(subcommands, argv),
    importMeta,
    ...additionalOptions,
    flags,
    // Ensure we don't check unknown flags.
    allowUnknownFlags: true,
    // Prevent meow from potentially exiting early.
    autoHelp: false,
    autoVersion: false,
    // We want to detect whether a bool flag is given at all.
    booleanDefault: undefined,
  })

  if (name === 'socket') {
    configureInteraction(skipInput ? { interactive: false } : cli1.flags)
  }
  const {
    config: configFlag,
    org: orgFlag,
    spinner: spinnerFlag,
  } = cli1.flags as {
    config: string
    org: string
    spinner: boolean
  }

  const headerStyle = getHeaderStyle(cli1.flags)
  const compactMode = headerStyle === 'compact'
  const noSpinner = nonInteractive || spinnerFlag === false || isDebug()

  // Use CI spinner style when --no-spinner is passed or debug mode is enabled.
  // This prevents the spinner from interfering with debug output.
  if (noSpinner) {
    constants.spinner.spinner = getCliSpinners('ci')!
  }
  // Hard override the config if instructed to do so.
  // The env var overrides the --flag, which overrides the persisted config
  // Also, when either of these are used, config updates won't persist.
  let configOverrideResult
  if (constants.ENV.SOCKET_CLI_CONFIG) {
    configOverrideResult = overrideCachedConfig(constants.ENV.SOCKET_CLI_CONFIG)
  } else if (configFlag) {
    configOverrideResult = overrideCachedConfig(configFlag)
  }

  if (constants.ENV.SOCKET_CLI_NO_API_TOKEN) {
    // This overrides the config override and even the explicit token env var.
    // The config will be marked as readOnly to prevent persisting it.
    overrideConfigApiToken(undefined)
  } else {
    const tokenOverride = constants.ENV.SOCKET_CLI_API_TOKEN
    if (tokenOverride) {
      // The env token overrides authentication only. getDefaultApiToken reads it
      // straight from the environment, so overrideConfigApiToken does not inject
      // it into the cached config and leaves the config writable — unrelated keys
      // still persist, while the env token itself is never written to disk.
      overrideConfigApiToken(tokenOverride)
    }
  }

  if (configOverrideResult?.ok === false) {
    if (headerStyle !== 'none') {
      emitBanner(name, orgFlag, compactMode, 'static', Boolean(configFlag))
      // Add newline in stderr.
      logger.error('')
    }
    logger.fail(configOverrideResult.message)
    process.exitCode = 2
    return
  }

  // If we have got some args, then lets find out if we can find a command.
  if (commandOrAliasName) {
    const alias = aliases[commandOrAliasName]
    // First: Resolve argv data from alias if its an alias that's been given.
    const [commandName, ...commandArgv] = alias
      ? [...alias.argv, ...rawCommandArgv]
      : [commandOrAliasName, ...rawCommandArgv]
    // Second: Find a command definition using that data.
    const commandDefinition = commandName ? subcommands[commandName] : undefined
    // Third: If a valid command has been found, then we run it...
    if (commandDefinition) {
      // Extract the original command arguments from the full argv
      // by skipping the command name
      return await commandDefinition.run(commandArgv, importMeta, {
        parentName: name,
      })
    }

    // Suggest similar commands for typos.
    if (commandName && !commandDefinition) {
      const suggestion = findBestCommandMatch(commandName, subcommands, aliases)
      if (suggestion) {
        process.exitCode = 2
        logger.fail(
          `Unknown command "${commandName}". Did you mean "${suggestion}"?`,
        )
        return
      }
    }
  }

  const terminalEnv = getTerminalEnv()
  const agentHelp = isAgentSession && Boolean(cli1.flags['help'])
  const showFullHelp =
    isRootCommand &&
    (agentHelp || argv.includes(isSeaBuild() ? '--help-text' : FLAG_HELP_FULL))
  const canBrowse =
    isSeaBuild() &&
    !showFullHelp &&
    canUseNativeUi() &&
    process.stderr.isTTY &&
    !constants.ENV.CI &&
    !terminalEnv['NO_COLOR'] &&
    !cli1.flags['json'] &&
    !cli1.flags['markdown'] &&
    process.stdout.columns >= 64 &&
    terminalEnv['TERM'] !== 'linux' &&
    terminalEnv['TERM'] !== 'dumb'
  const sections: HelpSection[] = []
  function section(title: string, ...lines: string[]) {
    sections.push({ title, lines })
    return lines
  }
  const deprecatedLines: string[] = []
  if (isRootCommand) {
    const remaining = new Set(
      Object.keys(subcommands).filter(key => !subcommands[key]!.hidden),
    )
    function appendCommands(lines: string[], commands: Record<string, string>) {
      for (const [command, summary] of Object.entries(commands)) {
        if (!remaining.delete(command)) {
          logger.fail('Help lists a missing or hidden command:', command)
          continue
        }
        lines.push(`  ${`${name} ${command}`.padEnd(commandColumns)}${summary}`)
      }
    }
    const native = isSeaBuild()
    for (const [title, commands] of Object.entries(
      helpCatalogForBuild(native),
    )) {
      const lines: string[] = []
      appendCommands(lines, commands)
      if (title === deprecatedSection) {
        deprecatedLines.push(...lines)
      }
      sections.push({ title, lines, commands })
    }
    appendCommands(deprecatedLines, deprecatedHelpCommands(native))
    for (const command of remaining) {
      logger.fail('Received an unknown command:', command)
    }
  } else {
    section('Usage', `  $ ${name} <command>`)
    section(
      'Commands',
      `  ${getHelpListOutput(
        {
          ...toSortedObject(
            Object.fromEntries(
              Object.entries(subcommands).filter(
                ({ 1: subcommand }) => !subcommand.hidden,
              ),
            ),
          ),
          ...toSortedObject(
            Object.fromEntries(
              Object.entries(aliases).filter(({ 1: alias }) => {
                const { hidden } = alias
                const cmdName = hidden ? '' : alias.argv[0]
                const subcommand = cmdName ? subcommands[cmdName] : undefined
                return subcommand && !subcommand.hidden
              }),
            ),
          ),
        },
        { indent: HELP_INDENT, padName: HELP_PAD_NAME },
      )}`,
    )
  }

  if (!isRootCommand || showFullHelp) {
    section(
      isRootCommand ? 'Flags' : 'Options',
      '',
      `  ${getFlagListOutput(
        {
          ...flags,
          ...(isSeaBuild()
            ? {
                noInteractive: {
                  ...flags['noInteractive'],
                  hidden: false,
                } as MeowFlag,
                header: { ...flags['header'], hidden: false } as MeowFlag,
              }
            : { noBanner: { ...flags['banner'], hidden: false } as MeowFlag }),
          // Explicitly document the negated --no-spinner variant.
          noSpinner: {
            ...flags['spinner'],
            hidden: false,
          } as MeowFlag,
        },
        { indent: HELP_INDENT, padName: HELP_PAD_NAME },
      )}`,
    )
  }
  if (showFullHelp) {
    section(
      'Environment variables',
      '  SOCKET_CLI_API_TOKEN        Set the Socket API token',
      '  SOCKET_CLI_CONFIG           A JSON stringified Socket configuration object',
      '  SOCKET_CLI_GITHUB_API_URL   Change the base URL for GitHub REST API calls',
      '  SOCKET_CLI_GIT_USER_EMAIL   The git config `user.email` used by Socket CLI',
      `                              ${colors.italic('Defaults:')} github-actions[bot]@users.noreply.github.com`,
      '  SOCKET_CLI_GIT_USER_NAME    The git config `user.name` used by Socket CLI',
      `                              ${colors.italic('Defaults:')} github-actions[bot]`,
      `  SOCKET_CLI_GITHUB_TOKEN     A classic or fine-grained ${terminalLink('GitHub personal access token', 'https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens')}`,
      `                              ${colors.italic('Aliases:')} GITHUB_TOKEN`,
      '  SOCKET_CLI_NO_API_TOKEN     Make the default API token `undefined`',
      '  SOCKET_CLI_NPM_PATH         The absolute location of the npm directory',
      '  SOCKET_CLI_SOCKET_PATCH_PATH  Executable socket-patch path for standalone builds',
      '  SOCKET_CLI_ORG_SLUG         Specify the Socket organization slug',
      ...(isSeaBuild()
        ? []
        : [
            '',
            '  SOCKET_CLI_ACCEPT_RISKS     Accept risks of a Socket wrapped npm/npx run',
            '  SOCKET_CLI_VIEW_ALL_RISKS   View all risks of a Socket wrapped npm/npx run',
          ]),
    )
    section(
      'Debug settings',
      '  SOCKET_CLI_API_BASE_URL     Change the base URL for Socket API calls',
      `                              ${colors.italic('Defaults:')} The "apiBaseUrl" value of socket/settings local app data`,
      `                              if present, else ${API_V0_URL}`,
      '  SOCKET_CLI_API_PROXY        Set the proxy Socket API requests are routed through, e.g. if set to',
      `                              ${terminalLink('http://127.0.0.1:9090', 'https://docs.proxyman.io/troubleshooting/couldnt-see-any-requests-from-3rd-party-network-libraries')} then all request are passed through that proxy`,
      `                              ${colors.italic('Aliases:')} HTTPS_PROXY, https_proxy, HTTP_PROXY, and http_proxy`,
      '  SOCKET_CLI_API_TIMEOUT      Set the timeout in milliseconds for Socket API requests',
      '  SOCKET_CLI_DEBUG            Enable debug logging in Socket CLI',
      `  DEBUG                       Enable debug logging based on the ${socketPackageLink('npm', 'debug', undefined, 'debug')} package`,
    )
  }

  // Printed help also lists legacy wrappers. Keep one Deprecated section last.
  const printSections = deprecatedLines.length
    ? [
        ...sections.filter(section => section.title !== deprecatedSection),
        { title: deprecatedSection, lines: deprecatedLines },
      ]
    : sections

  // Parse it again. Config overrides should now be applied (may affect help).
  // Note: this is displayed as help screen if the command does not override it
  //       (which is the case for most sub-commands with sub-commands).
  const cli2 = meow({
    argv,
    importMeta,
    ...additionalOptions,
    flags,
    // Do not strictly check for flags here.
    allowUnknownFlags: true,
    // We will emit help when we're ready.
    // Plus, if we allow this then meow may exit here.
    autoHelp: false,
    autoVersion: false,
    // We want to detect whether a bool flag is given at all.
    booleanDefault: undefined,
    help: (isRootCommand && isSeaBuild()
      ? [
          {
            title: 'Usage',
            lines: [
              '  socket <command> [options]',
              ...(showFullHelp
                ? []
                : ['  socket --help-text  Show all flags and settings']),
            ],
          },
          ...printSections,
        ]
      : printSections
    )
      .flatMap(({ lines, title }) => ['', title, ...lines])
      .map(line => indentString(line, HELP_INDENT))
      .join('\n'),
  })

  const {
    dryRun,
    help: requestedHelp,
    version: versionFlag,
  } = cli2.flags as {
    dryRun: boolean
    help: boolean
    version: boolean
  }

  // Handle --version: print version and exit successfully.
  if (versionFlag) {
    logger.log(constants.ENV.INLINED_SOCKET_CLI_VERSION)
    process.exitCode = 0
    return
  }

  const helpFlag = requestedHelp && !(isSeaBuild() && showFullHelp)
  const showBanner = headerStyle !== 'none'
  const helpCommand = helpFlag && canBrowse ? `${name} --help` : name
  const header = showBanner
    ? getAsciiHeader(
        helpCommand,
        orgFlag,
        compactMode,
        helpFlag ? 'help' : 'static',
        Boolean(configFlag),
        terminalEnv,
      )
    : undefined
  if (helpFlag && canBrowse) {
    const details = header?.details
    const graphics =
      details && supportsInlineHeader(details, terminalEnv)
        ? getHelpLogo()
        : undefined
    const animate = !noSpinner && !terminalEnv['NO_MOTION']
    const blockLogo =
      details && !graphics
        ? { color: supportsHeaderColor(terminalEnv) }
        : undefined
    const shown = await withNativeUi(ui =>
      ui.browseHelp(
        sections,
        graphics || blockLogo ? details!.join('\n') : header?.text,
        graphics,
        animate,
        helpCommand,
        terminalEnv,
        blockLogo,
      ),
    ).catch(() => false)
    // Report each skipped style once, after the terminal has been restored.
    if (graphics?.missingRows.size) {
      debugLog(
        'notice',
        'Skipped Help artwork for %s',
        [...graphics.missingRows].join(', '),
      )
    }
    if (shown) {
      process.exitCode = 0
      return
    }
  }
  if (header) {
    const { text } = header
    const animate =
      helpFlag && isSeaBuild() && canUseNativeUi() && !noSpinner && !compactMode
    logger.error(text)
    if (animate && (await animateHelpHeader(text, cli2.help))) {
      process.exitCode = 0
      return
    }
  }
  if (!helpFlag && !showFullHelp && dryRun) {
    process.exitCode = 0
    logger.log(`${constants.DRY_RUN_LABEL}: No-op, call a sub-command; ok`)
  } else {
    // When you explicitly request --help, the command should be successful
    // so we exit(0). If we do it because we need more input, we exit(2).
    cli2.showHelp(helpFlag || showFullHelp ? 0 : 2)
  }
}

export interface MeowOrExitConfig {
  argv: string[] | readonly string[]
  config: CliCommandConfig
  parentName: string
  importMeta: ImportMeta
}

export type MeowOrExitOptions = {
  allowUnknownFlags?: boolean | undefined
  // Runs before unknown flags are rejected, so it can explain a known mistake.
  checkFlags?: ((flags: Record<string, unknown>) => void) | undefined
}

/**
 * Create meow CLI instance or exit with help/error (meow will exit immediately
 * if it calls .showHelp()).
 * @param config Configuration object with argv, config, parentName, and importMeta.
 * @param options Optional settings like allowUnknownFlags.
 * @example
 * meowOrExit(
 *   { argv, config, parentName, importMeta },
 *   { allowUnknownFlags: false }
 * )
 */
export function meowOrExit(
  config: MeowOrExitConfig,
  options?: MeowOrExitOptions | undefined,
): Result<MeowFlags> {
  const {
    argv,
    config: cliConfig,
    importMeta,
    parentName,
  } = { __proto__: null, ...config } as MeowOrExitConfig
  const { allowUnknownFlags = true, checkFlags } = {
    __proto__: null,
    ...options,
  } as MeowOrExitOptions
  const command = `${parentName} ${cliConfig.commandName}`
  lastSeenCommand = command

  // This exits if .printHelp() is called either by meow itself or by us.
  const cli = meow({
    argv,
    // Prevent meow from potentially exiting early.
    autoHelp: false,
    autoVersion: false,
    // We want to detect whether a bool flag is given at all.
    booleanDefault: undefined,
    collectUnknownFlags: true,
    description: cliConfig.description,
    flags: cliConfig.flags,
    help: trimNewlines(cliConfig.help(command, cliConfig)),
    importMeta,
  })

  const {
    help: helpFlag,
    org: orgFlag,
    spinner: spinnerFlag,
    version: versionFlag,
  } = cli.flags as {
    help: boolean
    org: string
    spinner: boolean
    version: boolean | undefined
  }

  if (nonInteractive) {
    Object.assign(cli.flags, { interactive: false })
  }
  const headerStyle = getHeaderStyle(cli.flags)
  const compactMode = headerStyle === 'compact'
  const noSpinner = nonInteractive || spinnerFlag === false || isDebug()
  readReportHeader =
    headerStyle === 'full' && isSeaBuild()
      ? name => {
          const { details } = getAsciiHeader(
            name,
            orgFlag,
            false,
            'help',
            Boolean(cli.flags['config']),
          )
          return details ? { details, animate: !noSpinner } : undefined
        }
      : undefined

  // Use CI spinner style when --no-spinner is passed.
  // This prevents the spinner from interfering with debug output.
  if (noSpinner) {
    constants.spinner.spinner = getCliSpinners('ci')!
  }

  if (headerStyle !== 'none') {
    const animate = isSeaBuild() && !noSpinner && !compactMode && !helpFlag
    const headerMode = helpFlag ? 'help' : 'static'
    const header = emitBanner(
      command,
      orgFlag,
      compactMode,
      headerMode,
      Boolean(cli.flags['config']),
    )
    // Add newline in stderr.
    // Meow help adds a newline too so we do it here.
    logger.error('')
    if (animate) {
      constants.spinner.workingHeader = trackWorkingHeader(header)
    }
  }

  // As per https://github.com/sindresorhus/meow/issues/178
  // Setting `allowUnknownFlags: false` makes it reject camel cased flags.
  // if (!allowUnknownFlags) {
  //   // Run meow specifically with the flag setting. It will exit(2) if an
  //   // invalid flag is set and print a message.
  //   meow({
  //     argv,
  //     allowUnknownFlags: false,
  //     // Prevent meow from potentially exiting early.
  //     autoHelp: false,
  //     autoVersion: false,
  //     description: config.description,
  //     flags: config.flags,
  //     help: trimNewlines(config.help(command, config)),
  //     importMeta,
  //   })
  // }

  if (helpFlag) {
    cli.showHelp(0)
  }

  // Meow doesn't detect 'version' as an unknown flag, so we do the leg work here.
  if (versionFlag && !hasOwn(cliConfig.flags, 'version')) {
    // Use `console.error` here instead of `logger.error` to match Meow behavior.
    console.error('Unknown flag\n--version')
    // eslint-disable-next-line n/no-process-exit
    process.exit(2)
    // This line is never reached in production, but helps tests.
    throw new Error('process.exit called')
  }

  checkFlags?.(cli.flags)

  // Now test for help state. Run Meow again. If it exits now, it must be due
  // to wanting to print the help screen. But it would exit(0) and we want a
  // consistent exit(2) for that case (missing input).
  process.exitCode = 2
  meow({
    argv,
    // As per https://github.com/sindresorhus/meow/issues/178
    // Setting `allowUnknownFlags: false` makes it reject camel cased flags.
    allowUnknownFlags: Boolean(allowUnknownFlags),
    // Prevent meow from potentially exiting early.
    autoHelp: false,
    autoVersion: false,
    description: cliConfig.description,
    help: trimNewlines(cliConfig.help(command, cliConfig)),
    importMeta,
    flags: cliConfig.flags,
  })
  // Ok, no help, reset to default.
  process.exitCode = 0

  return cli
}
