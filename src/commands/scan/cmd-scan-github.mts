import path from 'node:path'

import {
  DEFAULT_GITHUB_API_URL,
  resolveGithubApiUrl,
} from './github-api-url-trust.mts'
import { handleCreateGithubScan } from './handle-create-github-scan.mts'
import { outputScanGithub } from './output-scan-github.mts'
import { suggestOrgSlug } from './suggest-org-slug.mts'
import constants, { SOCKET_JSON } from '../../constants.mts'
import {
  commonFlags,
  interactiveDescription,
  outputFlags,
} from '../../flags.mts'
import { checkCommandInput } from '../../utils/check-input.mts'
import { determineOrgSlug } from '../../utils/determine-org-slug.mts'
import { getOutputKind } from '../../utils/get-output-kind.mts'
import { logger } from '../../utils/logger.mts'
import { meowOrExit } from '../../utils/meow-with-subcommands.mts'
import {
  getFlagApiRequirementsOutput,
  getFlagListOutput,
} from '../../utils/output-formatting.mts'
import { hasDefaultApiToken } from '../../utils/sdk.mts'
import { readOrDefaultSocketJson } from '../../utils/socket-json.mts'

import type {
  CliCommandConfig,
  CliCommandContext,
} from '../../utils/meow-with-subcommands.mts'

export const CMD_NAME = 'github'

const description = 'Create a scan for given GitHub repo'

const hidden = true

export const cmdScanGithub = {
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
      ...outputFlags,
      all: {
        type: 'boolean',
        description:
          'Apply for all known repositories reported by the Socket API. Supersedes `repos`.',
      },
      githubToken: {
        type: 'string',
        default: constants.ENV.SOCKET_CLI_GITHUB_TOKEN,
        description:
          'GitHub token. You can also set GITHUB_TOKEN or SOCKET_CLI_GITHUB_TOKEN.',
      },
      githubApiUrl: {
        type: 'string',
        description: `Base URL of the GitHub API (default: ${DEFAULT_GITHUB_API_URL})`,
      },
      interactive: {
        type: 'boolean',
        default: true,
        description: interactiveDescription,
      },
      org: {
        type: 'string',
        default: '',
        description:
          'Force override the organization slug, overrides the default org from config',
      },
      orgGithub: {
        type: 'string',
        default: '',
        description:
          'Alternate GitHub Org if the name is different than the Socket Org',
      },
      repos: {
        type: 'string',
        default: '',
        description: 'List repos with commas, pick from a prompt or use --all.',
      },
      trustSocketJson: {
        type: 'boolean',
        default: false,
        description: `Use the GitHub API URL from ${SOCKET_JSON}. Off by default. Only use with trusted repos.`,
      },
    },
    help: (command, config) => `
    Usage
      $ ${command} [options] [CWD=.]

    API Token Requirements
      ${getFlagApiRequirementsOutput(`${parentName}:${CMD_NAME}`)}

    This is similar to the \`socket scan create\` command except it pulls the files
    from GitHub. See the help for that command for more details.

    A GitHub Personal Access Token (PAT) will at least need read access to the repo
    ("contents", read-only) for this command to work.

    Note: This command cannot run the \`socket manifest auto\` things because that
    requires local access to the repo while this command runs entirely through the
    GitHub for file access.

    You can use \`socket scan setup\` to configure certain repo flag defaults.

    A ${SOCKET_JSON} that sets \`githubApiUrl\` to a host other than
    ${DEFAULT_GITHUB_API_URL} is refused unless you pass --trust-socket-json,
    because the CLI sends your GitHub token to that host. Pass
    --github-api-url or set SOCKET_CLI_GITHUB_API_URL to use a GitHub
    Enterprise Server without trusting ${SOCKET_JSON}.

    Options
      ${getFlagListOutput(config.flags)}

    Examples
      $ ${command}
      $ ${command} ./proj
  `,
  }

  const cli = meowOrExit({
    argv,
    config,
    importMeta,
    parentName,
  })

  const {
    githubToken = constants.ENV.SOCKET_CLI_GITHUB_TOKEN,
    interactive = true,
    json,
    markdown,
    org: orgFlag,
  } = cli.flags as {
    githubToken: string
    interactive: boolean
    json: boolean
    markdown: boolean
    org: string
    orgGithub: string
  }

  const dryRun = !!cli.flags['dryRun']

  let { all, orgGithub, repos } = cli.flags as {
    all: boolean | undefined
    orgGithub: string
    repos: string
  }

  let [cwd = '.'] = cli.input
  // Note: path.resolve vs .join:
  // If given path is absolute then cwd should not affect it.
  cwd = path.resolve(process.cwd(), cwd)

  const sockJson = readOrDefaultSocketJson(cwd)
  const outputKind = getOutputKind(json, markdown)

  const apiUrlResult = resolveGithubApiUrl({
    cliValue: cli.flags['githubApiUrl'],
    cwd,
    envValue: constants.ENV.SOCKET_CLI_GITHUB_API_URL,
    socketJson: sockJson,
    trustSocketJson: Boolean(cli.flags['trustSocketJson']),
  })
  if (!apiUrlResult.ok) {
    process.exitCode = 1
    await outputScanGithub(apiUrlResult, outputKind)
    return
  }
  const { githubApiUrl } = apiUrlResult.data
  if (apiUrlResult.data.source === 'socket.json') {
    logger.info(`Using default --github-api-url from ${SOCKET_JSON}`)
  }

  let { 0: orgSlug } = await determineOrgSlug(
    String(orgFlag || ''),
    interactive,
    dryRun,
  )

  if (all === undefined) {
    if (sockJson.defaults?.scan?.github?.all !== undefined) {
      all = sockJson.defaults?.scan?.github?.all
    } else {
      all = false
    }
  }
  if (!all && !repos) {
    if (sockJson.defaults?.scan?.github?.repos !== undefined) {
      repos = sockJson.defaults.scan.github.repos
    } else {
      repos = ''
    }
  }

  // We will also be needing that GitHub token.
  const hasGithubApiToken = !!githubToken

  // We're going to need an api token to suggest data because those suggestions
  // must come from data we already know. Don't error on missing api token yet.
  // If the api-token is not set, ignore it for the sake of suggestions.
  const hasSocketApiToken = hasDefaultApiToken()

  // If the current cwd is unknown and is used as a repo slug anyways, we will
  // first need to register the slug before we can use it.
  // Only do suggestions with an apiToken and when not in dryRun mode
  if (hasSocketApiToken && !dryRun && interactive) {
    if (!orgSlug) {
      const suggestion = await suggestOrgSlug()
      if (suggestion === undefined) {
        await outputScanGithub(
          {
            ok: false,
            message: 'Canceled by user',
            cause: 'Org selector was canceled by user',
          },
          outputKind,
        )
        return
      }
      if (suggestion) {
        orgSlug = suggestion
      }
    }
  }

  if (!orgGithub) {
    if (sockJson.defaults?.scan?.github?.orgGithub !== undefined) {
      orgGithub = sockJson.defaults.scan.github.orgGithub
    } else {
      // Default to Socket org slug. Often that's fine. Vanity and all that.
      orgGithub = orgSlug
    }
  }

  const wasValidInput = checkCommandInput(
    outputKind,
    {
      nook: true,
      test: !json || !markdown,
      message: 'The json and markdown flags cannot be both set, pick one',
      fail: 'omit one',
    },
    {
      nook: true,
      test: dryRun || hasSocketApiToken,
      message: 'This command requires a Socket API token for access',
      fail: 'try `socket login`',
    },
    {
      test: dryRun || hasGithubApiToken,
      message: 'This command requires a GitHub API token for access',
      fail: 'missing',
    },
  )
  if (!wasValidInput) {
    return
  }

  // Note exiting earlier to skirt a hidden auth requirement
  if (dryRun) {
    logger.log(constants.DRY_RUN_BAILING_NOW)
    return
  }

  await handleCreateGithubScan({
    all: Boolean(all),
    githubApiUrl,
    githubToken,
    interactive: Boolean(interactive),
    orgSlug,
    orgGithub,
    outputKind,
    repos,
  })
}
