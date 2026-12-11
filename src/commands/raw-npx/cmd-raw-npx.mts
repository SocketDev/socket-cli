import { runRawNpx } from './run-raw-npx.mts'
import constants, { FLAG_DRY_RUN, FLAG_HELP } from '../../constants.mts'
import { commonFlags } from '../../flags.mts'
import { logger } from '../../utils/logger.mts'
import { meowOrExit } from '../../utils/meow-with-subcommands.mts'

import type {
  CliCommandConfig,
  CliCommandContext,
} from '../../utils/meow-with-subcommands.mts'

const config: CliCommandConfig = {
  commandName: 'raw-npx',
  description: 'Run npx without the Socket wrapper',
  hidden: false,
  flags: {
    ...commonFlags,
  },
  help: command => `
    Usage
      $ ${command} ...

    Pass all args except ${FLAG_HELP} and ${FLAG_DRY_RUN} to npx.
    This skips Socket’s safety checks.

    Examples
      $ ${command} cowsay
  `,
}

export const cmdRawNpx = {
  description: config.description,
  hidden: config.hidden,
  run,
}

async function run(
  argv: readonly string[],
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

  if (dryRun) {
    logger.log(constants.DRY_RUN_BAILING_NOW)
    return
  }

  await runRawNpx(argv)
}
