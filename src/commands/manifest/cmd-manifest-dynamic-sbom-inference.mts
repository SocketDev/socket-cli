import path from 'node:path'

import { handleManifestDynamicSbomInference } from './handle-manifest-dynamic-sbom-inference.mts'
import { excludePathsFlag, skipToolingFlag } from './manifest-flags.mts'
import constants, { FLAG_JSON, FLAG_MARKDOWN } from '../../constants.mts'
import { commonFlags, outputFlags } from '../../flags.mts'
import { checkCommandInput } from '../../utils/check-input.mts'
import { cmdFlagValueToArray } from '../../utils/cmd.mts'
import { getOutputKind } from '../../utils/get-output-kind.mts'
import { logger } from '../../utils/logger.mts'
import { meowOrExit } from '../../utils/meow-with-subcommands.mts'
import { getFlagListOutput } from '../../utils/output-formatting.mts'
import { assertValidExcludePaths } from '../scan/exclude-paths.mts'
import {
  MANIFEST_BUILD_TIMEOUT_KEY,
  buildTimeoutFlags,
  parseBuildTimeout,
} from '../scan/reachability-flags.mts'
import { rejectScanOnlyFlags } from '../scan/reject-manifest-only-flags.mts'

import type {
  CliCommandConfig,
  CliCommandContext,
} from '../../utils/meow-with-subcommands.mts'

const config: CliCommandConfig = {
  commandName: 'dynamic-sbom-inference',
  description:
    'Recursively discover .NET, Gradle, Maven, and sbt build roots and generate a Socket facts SBOM for each',
  hidden: false,
  flags: {
    ...commonFlags,
    ...outputFlags,
    ...excludePathsFlag,
    ...buildTimeoutFlags(MANIFEST_BUILD_TIMEOUT_KEY),
    continueOnResolutionErrors: {
      type: 'boolean',
      default: false,
      description:
        'Leave out a build root whose own build fails, and the build roots it holds back, instead of failing the run. Other build roots, including builds of their own beneath it, are still built. A failure of Coana or the CLI still fails the run.',
    },
    ignoreUnresolved: {
      type: 'boolean',
      description:
        "Warn on unresolved dependencies instead of failing the run (unresolved deps are not emitted to the facts files); overrides each build's socket.json setting",
    },
    skipTooling: skipToolingFlag({ overridesSocketJson: true }),
    verbose: {
      type: 'boolean',
      default: false,
      description: 'Print debug messages',
    },
  },
  help: (command, config) => `
    Usage
      $ ${command} [options] [CWD=.]

    Recursively walks CWD, discovers independent gradle, sbt, and maven build
    roots, and generates a Socket facts SBOM for each
    (pom.xml.socket.facts.json, gradle.socket.facts.json, or
    sbt.socket.facts.json, so builds sharing a directory never overwrite each
    other),
    skipping build roots whose build file a parent build already reports for
    one of its subprojects. Unlike \`socket manifest auto\`, this looks beyond
    CWD itself.

    Options
      ${getFlagListOutput(config.flags)}

    Examples

      $ ${command}
      $ ${command} ./monorepo
  `,
}

export const cmdManifestDynamicSbomInference = {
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

  const {
    continueOnResolutionErrors,
    dryRun,
    ignoreUnresolved,
    json,
    markdown,
    skipTooling,
    verbose: verboseFlag,
  } = cli.flags as {
    continueOnResolutionErrors: boolean
    dryRun: boolean
    ignoreUnresolved: boolean | undefined
    json: boolean
    markdown: boolean
    skipTooling: boolean | undefined
    verbose: boolean | undefined
  }
  const verbose = !!verboseFlag

  let [cwd = '.'] = cli.input
  // Note: path.resolve vs .join:
  // If given path is absolute then cwd should not affect it.
  cwd = path.resolve(process.cwd(), cwd)

  // This debug block prints to stdout; --json's payload does too, so skip it
  // here (unlike the other manifest commands, this one supports --json).
  if (verbose && !json) {
    logger.group('- ', parentName, config.commandName, ':')
    logger.group('- flags:', cli.flags)
    logger.groupEnd()
    logger.log('- target:', cwd)
    logger.groupEnd()
  }

  const outputKind = getOutputKind(json, markdown)

  const wasValidInput = checkCommandInput(
    outputKind,
    {
      nook: true,
      test: cli.input.length <= 1,
      message: 'Can only accept one DIR (make sure to escape spaces!)',
      fail: `received ${cli.input.length}`,
    },
    {
      nook: true,
      test: !json || !markdown,
      message: `The \`${FLAG_JSON}\` and \`${FLAG_MARKDOWN}\` flags can not be used at the same time`,
      fail: 'bad',
    },
  )
  if (!wasValidInput) {
    return
  }

  const excludePaths = cmdFlagValueToArray(cli.flags['excludePaths'])
  assertValidExcludePaths(excludePaths)
  const buildTimeout = parseBuildTimeout(cli.flags, MANIFEST_BUILD_TIMEOUT_KEY)

  if (dryRun) {
    logger.log(constants.DRY_RUN_BAILING_NOW)
    return
  }

  await handleManifestDynamicSbomInference({
    buildTimeout,
    continueOnResolutionErrors,
    cwd,
    excludePaths,
    ignoreUnresolved,
    outputKind,
    skipTooling,
    verbose,
  })
}
