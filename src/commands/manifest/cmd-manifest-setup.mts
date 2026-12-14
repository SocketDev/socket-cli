import path from 'node:path'

import { handleManifestSetup } from './handle-manifest-setup.mts'
import constants, { SOCKET_JSON } from '../../constants.mts'
import { commonFlags } from '../../flags.mts'
import { cmdFlagValueToArray } from '../../utils/cmd.mts'
import { logger } from '../../utils/logger.mts'
import { meowOrExit } from '../../utils/meow-with-subcommands.mts'
import { getFlagListOutput } from '../../utils/output-formatting.mts'
import { assertValidExcludePaths } from '../scan/exclude-paths.mts'

import type {
  CliCommandConfig,
  CliCommandContext,
} from '../../utils/meow-with-subcommands.mts'

const config: CliCommandConfig = {
  commandName: 'setup',
  description: 'Set manifest defaults for this folder',
  hidden: false,
  flags: {
    ...commonFlags,
    // Only meaningful alongside --dynamic-sbom-inference below.
    excludePaths: {
      type: 'string',
      isMultiple: true,
      description:
        'Disable matching builds and all nested builds. Use legacy at the root or **/legacy at any depth. Repeat or use commas. No ! patterns.',
    },
    defaultOnReadError: {
      type: 'boolean',
      description: `Use defaults if ${SOCKET_JSON} cannot be read. This may overwrite the file.`,
    },
    dynamicSbomInference: {
      type: 'boolean',
      description:
        'Find .NET, Gradle, Maven and sbt builds. Disable --exclude-paths matches and set up a dynamic SBOM for each remaining build.',
    },
  },
  help: (command, config) => `
    Usage
      $ ${command} [CWD=.]

    Options
      ${getFlagListOutput(config.flags)}

    Pick build tools, set defaults or skip languages in ${SOCKET_JSON}.
    Flags take priority. Commit the file to share it with your team.

    Examples
      $ ${command}
      $ ${command} ./proj
  `,
}

export const cmdManifestSetup = {
  description: config.description,
  hidden: config.hidden,
  run,
}

async function run(
  argv: string[] | readonly string[],
  importMeta: ImportMeta,
  { parentName }: CliCommandContext,
): Promise<void> {
  const cli = meowOrExit({
    argv,
    config,
    importMeta,
    parentName,
  })

  const { defaultOnReadError = false, dynamicSbomInference = false } = cli.flags

  const dryRun = !!cli.flags['dryRun']

  let [cwd = '.'] = cli.input
  // Note: path.resolve vs .join:
  // If given path is absolute then cwd should not affect it.
  cwd = path.resolve(process.cwd(), cwd)

  if (dryRun) {
    logger.log(constants.DRY_RUN_BAILING_NOW)
    return
  }

  const excludePaths = cmdFlagValueToArray(cli.flags['excludePaths'])
  assertValidExcludePaths(excludePaths)

  await handleManifestSetup(
    cwd,
    Boolean(defaultOnReadError),
    Boolean(dynamicSbomInference),
    excludePaths,
  )
}
