import { existsSync } from 'node:fs'

import which from 'which'

import { postinstallWrapper } from './postinstall-wrapper.mts'
import { setFirewallAliases } from './profile.mts'
import { isSeaBuild } from '../../build-target.mts'
import constants from '../../constants.mts'
import { commonFlags } from '../../flags.mts'
import { checkCommandInput } from '../../utils/check-input.mts'
import { failCommand } from '../../utils/fail-command.mts'
import { getOutputKind } from '../../utils/get-output-kind.mts'
import { logger } from '../../utils/logger.mts'
import { meowOrExit } from '../../utils/meow-with-subcommands.mts'
import { getFlagListOutput } from '../../utils/output-formatting.mts'

import type {
  CliCommandConfig,
  CliCommandContext,
} from '../../utils/meow-with-subcommands.mts'

const config: CliCommandConfig = {
  commandName: 'wrapper',
  description: 'Set up Socket Firewall for npm and npx',
  hidden: false,
  flags: {
    ...commonFlags,
  },
  help: (command, config) => `
    Usage
      $ ${command} <"on" | "off">

    Options
      ${getFlagListOutput(config.flags)}

    ${isSeaBuild() ? 'Use on to run npm and npx through Socket Firewall.' : 'Install Socket Firewall (sfw), then use on to route npm and npx through it.'}
    Use off to remove the aliases. Open a new Bash or Zsh session after either change.

    Examples
      $ ${command} on
      $ ${command} off
  `,
}

export const cmdSfw = {
  description: config.description,
  hidden: false,
  run: (
    argv: readonly string[],
    importMeta: ImportMeta,
    context: CliCommandContext,
  ) => run(argv, importMeta, context, 'sfw'),
}

export const cmdWrapper = {
  description: config.description,
  hidden: config.hidden,
  run,
}

async function run(
  argv: readonly string[],
  importMeta: ImportMeta,
  { parentName }: CliCommandContext,
  commandName = 'wrapper',
): Promise<void> {
  // I don't think meow would mess with this but ...
  if (argv[0] === '--postinstall') {
    await postinstallWrapper()
    return
  }

  const cli = meowOrExit({
    argv,
    config: { ...config, commandName },
    importMeta,
    parentName,
  })

  // TODO: Implement json/md further.
  const { json, markdown } = cli.flags

  const dryRun = !!cli.flags['dryRun']

  let enable = false
  let disable = false
  const [arg] = cli.input
  if (arg === 'on' || arg === 'enable' || arg === 'enabled') {
    enable = true
    disable = false
  } else if (arg === 'off' || arg === 'disable' || arg === 'disabled') {
    enable = false
    disable = true
  }

  const outputKind = getOutputKind(json, markdown)

  const wasValidInput = checkCommandInput(
    outputKind,
    {
      test: enable || disable,
      message: 'Must specify "on" or "off" argument',
      fail: 'missing',
    },
    {
      nook: true,
      test: cli.input.length <= 1,
      message: 'expecting exactly one argument',
      fail: `got multiple`,
    },
  )
  if (!wasValidInput) {
    return
  }

  if (dryRun) {
    logger.log(constants.DRY_RUN_BAILING_NOW)
    return
  }

  // Only v1 aliases run sfw directly. Native aliases call Socket.
  if (enable && !isSeaBuild() && !which.sync('sfw', { nothrow: true })) {
    failCommand(
      'Install Socket Firewall and put sfw on your PATH, then run socket sfw on.',
    )
    return
  }
  const profiles = [constants.bashRcPath, constants.zshRcPath].filter(file =>
    existsSync(file),
  )
  if (!profiles.length) {
    failCommand(
      'No Bash or Zsh profile found. Create ~/.bashrc or ~/.zshrc, then try again.',
    )
    return
  }
  for (const file of profiles) {
    setFirewallAliases(file, enable, isSeaBuild() ? 'socket' : 'sfw')
  }
  logger.success(
    enable
      ? 'Open a new shell to use Socket Firewall. Run `socket sfw off` to remove the aliases.'
      : 'Socket Firewall aliases removed. Open a new shell.',
  )
}
