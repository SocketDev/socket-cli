import path from 'node:path'

import { rejectRootIncludeToolingOptOut } from './build-root-config.mts'
import { convertDotnetToFacts } from './convert-dotnet-to-facts.mts'
import { resolveEcosystemConfig } from './generate-recursive-manifests.mts'
import { excludePathsFlag, skipToolingFlag } from './manifest-flags.mts'
import { parseBuildToolOpts } from './parse-build-tool-opts.mts'
import constants, { SOCKET_JSON } from '../../constants.mts'
import { commonFlags } from '../../flags.mts'
import { checkCommandInput } from '../../utils/check-input.mts'
import { cmdFlagValueToArray } from '../../utils/cmd.mts'
import { debugFn } from '../../utils/debug.mts'
import { safeStatsSync } from '../../utils/fs.mts'
import { getOutputKind } from '../../utils/get-output-kind.mts'
import { logger } from '../../utils/logger.mts'
import { meowOrExit } from '../../utils/meow-with-subcommands.mts'
import { getFlagListOutput } from '../../utils/output-formatting.mts'
import { readOrDefaultSocketJson } from '../../utils/socket-json.mts'
import { camelToKebab } from '../../utils/strings.mts'
import { assertValidExcludePaths } from '../scan/exclude-paths.mts'
import { rejectScanOnlyFlags } from '../scan/reject-manifest-only-flags.mts'

import type {
  CliCommandConfig,
  CliCommandContext,
} from '../../utils/meow-with-subcommands.mts'

const config: CliCommandConfig = {
  commandName: 'dotnet',
  description:
    '[beta] Generate Socket facts files from .NET solutions and projects',
  hidden: false,
  flags: {
    ...commonFlags,
    bin: {
      type: 'string',
      description:
        'Location of the dotnet binary to use, default: dotnet on PATH',
    },
    dotnetOpts: {
      type: 'string',
      description:
        'Additional options to pass on to `dotnet restore`, e.g. `-p:Configuration=Release --configfile nuget.config`. MSBuild properties among them also apply to project evaluation',
    },
    includeConfigs: {
      type: 'string',
      description:
        'Comma-separated glob patterns matched against target frameworks (case-sensitive; `*`, `?`, and `[...]` wildcards). Only target frameworks matching at least one pattern are read, e.g. `net8.0`. A runtime-specific target (`net8.0/win-x64`) also matches its framework. Default: every target framework',
    },
    excludeConfigs: {
      type: 'string',
      description:
        'Comma-separated glob patterns; target frameworks matching any pattern are skipped (applied after --include-configs)',
    },
    ...excludePathsFlag,
    ignoreUnresolved: {
      type: 'boolean',
      description:
        'Warn on unresolved dependencies instead of failing the run (unresolved deps are not emitted to the facts file)',
    },
    skipTooling: skipToolingFlag(),
    verbose: {
      type: 'boolean',
      description: 'Print debug messages',
    },
  },
  help: (command, config) => `
    Usage
      $ ${command} [options] [CWD=.|FILE]

    Options
      ${getFlagListOutput(config.flags)}

    Emits a \`<file>.socket.facts.json\` per solution or project describing its
    resolved NuGet dependency graph. Given a directory, it builds every
    solution (.sln, .slnx) and project (.csproj, .fsproj, .vbproj) at its top
    level, solutions first, skipping projects a solution already covers; given
    a file, just that one (a .slnf solution filter too).

    Dependencies come from your own \`dotnet restore\` (same SDK, global.json,
    nuget.config and credential providers), so a build that restores for you
    restores here. PackageReference projects (central package management and
    lock files included) and packages.config projects are supported. An
    unresolved dependency is a fatal error unless --ignore-unresolved.

    Support is beta. Please report issues or give us feedback on what's missing.

    Examples

      $ ${command} .
      $ ${command} ./App.sln
      $ ${command} --dotnet-opts="-p:Configuration=Release" .
  `,
}

export const cmdManifestDotnet = {
  description: config.description,
  hidden: config.hidden,
  run,
}

async function run(
  argv: string[] | readonly string[],
  importMeta: ImportMeta,
  { parentName }: CliCommandContext,
): Promise<void> {
  const cli = meowOrExit(
    {
      argv,
      config,
      importMeta,
      parentName,
    },
    {
      checkFlags: flags =>
        rejectScanOnlyFlags(
          flags,
          `${parentName} ${config.commandName}`,
          config.flags,
        ),
    },
  )

  const { json = false, markdown = false } = cli.flags

  const dryRun = !!cli.flags['dryRun']

  const outputKind = getOutputKind(json, markdown)

  const wasValidInput = checkCommandInput(outputKind, {
    nook: true,
    test: cli.input.length <= 1,
    message: 'Can only accept one DIR or FILE (make sure to escape spaces!)',
    fail: 'received ' + cli.input.length,
  })
  if (!wasValidInput) {
    return
  }

  const target = path.resolve(process.cwd(), cli.input[0] ?? '.')
  const isFile = !!safeStatsSync(target)?.isFile()
  const cwd = isFile ? path.dirname(target) : target
  const entryFile = isFile ? path.basename(target) : undefined

  const sockJson = readOrDefaultSocketJson(cwd)
  const defaults = sockJson.defaults?.manifest?.dotnet

  debugFn('inspect', `override: ${SOCKET_JSON} dotnet`, defaults)

  const dotnetConfig = resolveEcosystemConfig('dotnet', cwd, sockJson)
  const given = cli.flags as {
    bin?: string | undefined
    dotnetOpts?: string | undefined
    excludeConfigs?: string | undefined
    ignoreUnresolved?: boolean | undefined
    includeConfigs?: string | undefined
    skipTooling?: boolean | undefined
    verbose?: boolean | undefined
  }
  // An empty --bin or --dotnet-opts leaves the default in place.
  const flags = {
    ...given,
    bin: given.bin || undefined,
    dotnetOpts: given.dotnetOpts || undefined,
  }
  for (const key of [
    'bin',
    'dotnetOpts',
    'excludeConfigs',
    'ignoreUnresolved',
    'includeConfigs',
    'skipTooling',
    'verbose',
  ] as const) {
    const configured = defaults?.[key]
    if (
      flags[key] === undefined &&
      configured !== undefined &&
      configured !== null &&
      configured !== ''
    ) {
      logger.info(
        `Using default --${camelToKebab(key)} from ${SOCKET_JSON}:`,
        configured,
      )
    }
  }
  dotnetConfig.bin = flags.bin ?? dotnetConfig.bin
  if (flags.dotnetOpts) {
    dotnetConfig.buildOpts = parseBuildToolOpts(flags.dotnetOpts)
  }
  dotnetConfig.excludeConfigs =
    flags.excludeConfigs ?? dotnetConfig.excludeConfigs
  dotnetConfig.ignoreUnresolved =
    flags.ignoreUnresolved ?? dotnetConfig.ignoreUnresolved
  dotnetConfig.includeConfigs =
    flags.includeConfigs ?? dotnetConfig.includeConfigs
  dotnetConfig.skipTooling = flags.skipTooling ?? dotnetConfig.skipTooling
  dotnetConfig.verbose = flags.verbose ?? dotnetConfig.verbose
  const { bin, verbose } = dotnetConfig

  if (verbose) {
    logger.group('- ', parentName, config.commandName, ':')
    logger.group('- flags:', cli.flags)
    logger.groupEnd()
    logger.log('- input:', cli.input)
    logger.groupEnd()
    logger.group()
    logger.info('- cwd:', cwd)
    logger.info('- entry:', entryFile ?? '(every solution and project)')
    logger.info('- dotnet bin:', bin)
    logger.groupEnd()
  }

  if (dryRun) {
    logger.log(constants.DRY_RUN_BAILING_NOW)
    return
  }

  const excludePaths = cmdFlagValueToArray(cli.flags['excludePaths'])
  assertValidExcludePaths(excludePaths)

  rejectRootIncludeToolingOptOut(sockJson, 'dotnet', cli.flags['skipTooling'])
  await convertDotnetToFacts({
    config: dotnetConfig,
    cwd,
    entryFile,
    excludePaths,
  })
}
