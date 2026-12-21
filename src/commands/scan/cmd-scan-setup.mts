import path from 'node:path'

import { handleScanConfig } from './handle-scan-config.mts'
import { migratePythonScanConfig } from './python-config.mts'
import constants, { SOCKET_JSON } from '../../constants.mts'
import { commonFlags } from '../../flags.mts'
import { InputError } from '../../utils/errors.mts'
import { logger } from '../../utils/logger.mts'
import { meowOrExit } from '../../utils/meow-with-subcommands.mts'
import { getFlagListOutput } from '../../utils/output-formatting.mts'

import type {
  CliCommandConfig,
  CliCommandContext,
} from '../../utils/meow-with-subcommands.mts'

const config: CliCommandConfig = {
  commandName: 'setup',
  description: 'Set scan defaults in socket.json',
  hidden: false,
  flags: {
    ...commonFlags,
    fromPython: {
      type: 'string',
      description:
        'Create a new socket.json from a Python CLI TOML or JSON file.',
    },
    defaultOnReadError: {
      type: 'boolean',
      description: `Start with defaults if ${SOCKET_JSON} cannot be read. Saving can overwrite the file.`,
    },
  },
  help: (command, config) => `
    Usage
      $ ${command} [options] [CWD=.]

    Options
      ${getFlagListOutput(config.flags)}

    Run without flags for guided setup. To check an import before writing,
    use --from-python with --dry-run.

    Examples
      $ ${command}
      $ ${command} --from-python socketcli.toml ./proj
  `,
}

export const cmdScanSetup = {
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
    parentName,
    importMeta,
  })

  const dryRun = !!cli.flags['dryRun']

  let [cwd = '.'] = cli.input
  // Note: path.resolve vs .join:
  // If given path is absolute then cwd should not affect it.
  cwd = path.resolve(process.cwd(), cwd)

  const fromPython = cli.flags['fromPython']
  if (fromPython !== undefined) {
    if (!fromPython || typeof fromPython !== 'string' || cli.input.length > 1) {
      throw new InputError(
        'Use --from-python FILE with at most one output directory.',
      )
    }
    const destination = await migratePythonScanConfig(
      fromPython,
      cwd,
      dryRun,
      settings => logger.log(settings),
    )
    logger.log(
      dryRun
        ? `Valid scan defaults in ${fromPython}`
        : `Created ${destination}`,
    )
    return
  }

  if (dryRun) {
    logger.log(constants.DRY_RUN_BAILING_NOW)
    return
  }
  const { defaultOnReadError = false } = cli.flags
  await handleScanConfig(cwd, Boolean(defaultOnReadError))
}
