import isInteractive from '@socketregistry/is-interactive/index.cjs'

import { attemptLogin } from './attempt-login.mts'
import constants from '../../constants.mts'
import { commonFlags } from '../../flags.mts'
import { InputError } from '../../utils/errors.mts'
import { logger } from '../../utils/logger.mts'
import { meowOrExit } from '../../utils/meow-with-subcommands.mts'
import {
  getFlagApiRequirementsOutput,
  getFlagListOutput,
} from '../../utils/output-formatting.mts'
import { nonInteractive } from '../../utils/terminal/session.mts'

import type {
  CliCommandConfig,
  CliCommandContext,
} from '../../utils/meow-with-subcommands.mts'

export const CMD_NAME = 'login'

const description = 'Sign in to Socket and configure the CLI'

const hidden = false

export const cmdLogin = {
  description,
  hidden,
  run,
}

async function run(
  argv: string[] | readonly string[],
  importMeta: ImportMeta,
  { parentName }: CliCommandContext,
): Promise<void> {
  const config: CliCommandConfig = {
    commandName: CMD_NAME,
    description,
    hidden,
    flags: {
      ...commonFlags,
      apiToken: {
        type: 'boolean',
        default: false,
        description: 'Sign in with an API token',
      },
      readOnly: {
        type: 'boolean',
        default: false,
        description: 'Sign in without scan access',
      },
      apiBaseUrl: {
        type: 'string',
        default: '',
        description: 'API server for API-token login',
      },
      apiProxy: {
        type: 'string',
        default: '',
        description: 'Proxy to use when making connection to API server',
      },
    },
    help: (command, config) => `
    Usage
      $ ${command} [options]

    API Token Requirements
      ${getFlagApiRequirementsOutput(`${parentName}:${CMD_NAME}`)}

    Sign in with your browser to run scans. Socket checks your repo access.
    If you see a link, open it on this computer and keep this command running.
    For CI jobs with no browser, set SOCKET_CLI_API_TOKEN.

    Options
      ${getFlagListOutput(config.flags)}

    Examples
      $ ${command}
      $ ${command} --api-token
      $ ${command} --api-proxy=http://localhost:1234
  `,
  }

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

  const apiTokenMode = !!cli.flags['apiToken']
  const readOnly = !!cli.flags['readOnly']
  if (apiTokenMode && readOnly) {
    throw new InputError('Use either --api-token or --read-only.')
  }
  const interactive = !nonInteractive && isInteractive()
  if (apiTokenMode && !interactive) {
    throw new InputError(
      'API-token login requires an interactive terminal. Set SOCKET_CLI_API_TOKEN for automation.',
    )
  }

  const { apiBaseUrl, apiProxy } = cli.flags as {
    apiBaseUrl?: string | undefined
    apiProxy?: string | undefined
  }

  await attemptLogin(apiBaseUrl, apiProxy, apiTokenMode, interactive, readOnly)
}
