import { handleDiffScan } from './handle-diff-scan.mts'
import {
  diffReportFlags,
  hasDuplicatePaths,
  parseDiffReportFlags,
} from './report-flags.mts'
import constants, {
  DOT_SOCKET_DOT_FACTS_JSON,
  FLAG_JSON,
  FLAG_MARKDOWN,
} from '../../constants.mts'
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

import type {
  CliCommandConfig,
  CliCommandContext,
} from '../../utils/meow-with-subcommands.mts'

export const CMD_NAME = 'diff'

const description = 'See what changed between two Scans'

const hidden = false

export const cmdScanDiff = {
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
      ...diffReportFlags,
      depth: {
        type: 'number',
        default: 2,
        description:
          'Limit JSON depth. Use 0 for no limit. Ignored with --json or --file.',
      },
      file: {
        type: 'string',
        shortFlag: 'f',
        default: '',
        description:
          'Path to a local file where the output should be saved. Use `-` to force stdout.',
      },
      interactive: {
        type: 'boolean',
        default: true,
        description: interactiveDescription,
      },
      org: {
        type: 'string',
        description:
          'Force override the organization slug, overrides the default org from config',
      },
      strictBlocking: {
        type: 'boolean',
        default: false,
        description:
          'Fail when unchanged blocking alerts are present in the scan diff',
      },
      sarif: {
        type: 'boolean',
        default: false,
        description: 'Write scan diff findings as a SARIF 2.1.0 report',
      },
      sarifReachability: {
        type: 'string',
        default: 'all',
        description: 'Show all or only reachable findings in SARIF',
      },
      reachFacts: {
        type: 'string',
        description:
          'Read reachability from this file (default: .socket.facts.json)',
      },
      jsonFormat: {
        type: 'string',
        description:
          'Use python-v1 to enable --json. Cannot use with --markdown.',
      },
    },
    help: (command, config) => `
    Usage
      $ ${command} [options] <SCAN_ID1> <SCAN_ID2>

    API Token Requirements
      ${getFlagApiRequirementsOutput(`${parentName}:${CMD_NAME}`)}

    Compare packages in two scans. Put the older scan first so added
    and removed packages read correctly. Use --json to save large results.

    Options
      ${getFlagListOutput(config.flags)}

    Examples
      $ ${command} aaa0aa0a-aaaa-0000-0a0a-0000000a00a0 aaa1aa1a-aaaa-1111-1a1a-1111111a11a1
      $ ${command} aaa0aa0a-aaaa-0000-0a0a-0000000a00a0 aaa1aa1a-aaaa-1111-1a1a-1111111a11a1 --json
      $ ${command} aaa0aa0a-aaaa-0000-0a0a-0000000a00a0 aaa1aa1a-aaaa-1111-1a1a-1111111a11a1 --strict-blocking
  `,
  }

  const cli = meowOrExit({
    argv,
    config,
    importMeta,
    parentName,
  })

  const SOCKET_SBOM_URL_PREFIX = `${constants.SOCKET_WEBSITE_URL}/dashboard/org/SocketDev/sbom/`
  const SOCKET_SBOM_URL_PREFIX_LENGTH = SOCKET_SBOM_URL_PREFIX.length

  const {
    depth,
    dryRun,
    file,
    json,
    jsonFormat,
    markdown,
    org: orgFlag,
    sarif,
    strictBlocking,
  } = cli.flags as {
    depth: number
    dryRun: boolean
    file: string
    json: boolean
    markdown: boolean
    org: string
    strictBlocking: boolean
    sarif: boolean
    jsonFormat: string
  }
  const { companionPaths, destinations, fossa, legalFormat, licensesFile } =
    parseDiffReportFlags(cli.flags)
  if (file && file !== '-') {
    destinations.push(file)
  }
  const reachability = cli.flags['sarifReachability']
  const facts = cli.flags['reachFacts']
  const factsFile = typeof facts === 'string' ? facts : undefined
  const pythonJsonFormat = jsonFormat === 'python-v1'

  const interactive = !!cli.flags['interactive']

  let [id1 = '', id2 = ''] = cli.input
  // Support dropping in full socket urls to an sbom.
  if (id1.startsWith(SOCKET_SBOM_URL_PREFIX)) {
    id1 = id1.slice(SOCKET_SBOM_URL_PREFIX_LENGTH)
  }
  if (id2.startsWith(SOCKET_SBOM_URL_PREFIX)) {
    id2 = id2.slice(SOCKET_SBOM_URL_PREFIX_LENGTH)
  }

  const hasApiToken = hasDefaultApiToken()

  const { 0: orgSlug } = await determineOrgSlug(
    String(orgFlag || ''),
    interactive,
    dryRun,
  )

  const outputKind = pythonJsonFormat ? 'json' : getOutputKind(json, markdown)

  const wasValidInput = checkCommandInput(
    outputKind,
    {
      nook: true,
      test: !legalFormat || ['socket', 'fossa'].includes(legalFormat),
      message: '--legal-format must be socket or fossa.',
      fail: 'unknown legal format',
    },
    {
      nook: true,
      test: !hasDuplicatePaths(destinations),
      message: 'Choose a different path for each report output.',
      fail: 'duplicate output path',
    },
    {
      test: !!(id1 && id2),
      message:
        'Specify two Scan IDs.\nA Scan ID looks like `aaa0aa0a-aaaa-0000-0a0a-0000000a00a0`.',
      fail:
        !id1 && !id2
          ? 'missing both Scan IDs'
          : !id2
            ? 'missing second Scan ID'
            : 'missing first Scan ID', // Not sure how this can happen but ok.
    },
    {
      test: !!orgSlug,
      nook: true,
      message: 'Org name by default setting, --org, or auto-discovered',
      fail: 'missing',
    },
    {
      nook: true,
      test: !json || !markdown,
      message: `The \`${FLAG_JSON}\` and \`${FLAG_MARKDOWN}\` flags can not be used at the same time`,
      fail: 'bad',
    },
    {
      nook: true,
      test: !jsonFormat || pythonJsonFormat,
      message: 'Supported versioned JSON format: python-v1',
      fail: `unsupported format ${jsonFormat}`,
    },
    {
      nook: true,
      test: !pythonJsonFormat || !markdown,
      message: '--json-format python-v1 cannot be combined with --markdown',
      fail: 'bad',
    },
    {
      nook: true,
      test: !sarif || !markdown,
      message: '--sarif cannot be combined with --markdown',
      fail: 'bad',
    },
    {
      nook: true,
      test: !sarif || !pythonJsonFormat,
      message: '--sarif cannot be combined with --json-format python-v1',
      fail: 'bad',
    },
    {
      nook: true,
      test: reachability === 'all' || reachability === 'reachable',
      message: '--sarif-reachability must be all or reachable for scan diff',
      fail: 'bad',
    },
    {
      nook: true,
      test: reachability === 'all' || sarif,
      message: '--sarif-reachability reachable requires --sarif',
      fail: 'bad',
    },
    {
      nook: true,
      test: factsFile === undefined || reachability === 'reachable',
      message: '--reach-facts requires --sarif-reachability reachable',
      fail: 'bad',
    },
    {
      nook: true,
      test:
        reachability !== 'reachable' ||
        !hasDuplicatePaths([
          ...destinations,
          factsFile ?? DOT_SOCKET_DOT_FACTS_JSON,
        ]),
      message:
        'Choose a report path that is different from the reachability facts file.',
      fail: 'duplicate input and output path',
    },
    {
      nook: true,
      test: dryRun || hasApiToken,
      message: 'This command requires a Socket API token for access',
      fail: 'try `socket login`',
    },
  )
  if (!wasValidInput) {
    return
  }

  if (dryRun) {
    logger.log(constants.DRY_RUN_BAILING_NOW)
    return
  }

  const includeSarifAlert =
    reachability === 'reachable'
      ? await (
          await import('./diff-sarif-reachability.mts')
        ).loadDiffSarifReachability(factsFile)
      : undefined
  await handleDiffScan({
    fossa,
    companionPaths,
    licensesFile,
    id1,
    id2,
    depth,
    orgSlug,
    outputKind,
    file,
    strictBlocking,
    sarif,
    includeSarifAlert,
    pythonJsonFormat,
    pythonJsonContext: {
      legalMode: Boolean(cli.flags['legal'] || legalFormat),
    },
  })
}
