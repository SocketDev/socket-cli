import isInteractive from '@socketregistry/is-interactive/index.cjs'

import { attemptLogin } from './attempt-login.mts'
import { attemptStoredLogin } from './attempt-stored-login.mts'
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
import { validLoginTokenReference } from '../../utils/token-store.mts'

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
        description: 'Fallback if browser sign-in does not work',
      },
      withToken: {
        type: 'boolean',
        default: false,
        description: 'Read a token from stdin and save it in macOS Keychain',
      },
      from: {
        type: 'string',
        description: 'Read a token from 1password (op) or bitwarden',
      },
      ref: {
        type: 'string',
        description: '1Password field or tag, or Bitwarden item ID',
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

    Choose read or scan access, then sign in with your browser.
    If you see a link, open it on this computer and keep this command running.
    For CI jobs with no browser, set SOCKET_CLI_API_TOKEN.

    Options
      ${getFlagListOutput(config.flags)}

    Examples
      $ ${command}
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
  const interactive = !nonInteractive && isInteractive()
  const { apiBaseUrl, apiProxy } = cli.flags as {
    apiBaseUrl?: string | undefined
    apiProxy?: string | undefined
  }

  const { from, ref, withToken } = cli.flags
  const vaultMode = typeof from === 'string' || typeof ref === 'string'
  if (
    (withToken && apiTokenMode) ||
    ((withToken || apiTokenMode) && vaultMode)
  ) {
    throw new InputError('Choose one way to supply a Socket API token.')
  }
  if (apiTokenMode && !interactive) {
    throw new InputError(
      'To enter an API token, use a terminal with prompts on. For scripts, set SOCKET_CLI_API_TOKEN.',
    )
  }
  if (withToken) {
    await attemptStoredLogin({
      apiBaseUrl,
      apiProxy,
      interactive,
      provider: 'keychain',
    })
    return
  }
  if (vaultMode) {
    const provider = from === 'op' ? '1password' : from
    if (provider !== '1password' && provider !== 'bitwarden') {
      throw new InputError('Use --from op or --from bitwarden with --ref.')
    }
    if (typeof ref !== 'string' || !validLoginTokenReference(provider, ref)) {
      throw new InputError(
        'Use a 1Password field link, a 1Password tag such as tag:socket-api-token, or a Bitwarden item ID.',
      )
    }
    await attemptStoredLogin({
      apiBaseUrl,
      apiProxy,
      interactive,
      provider,
      reference: ref,
    })
    return
  }
  await attemptLogin(apiBaseUrl, apiProxy, apiTokenMode, interactive)
}
