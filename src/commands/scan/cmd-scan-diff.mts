import path from 'node:path'

import { resolveCompanionPaths } from './companion-artifacts.mts'
import { handleDiffScan } from './handle-diff-scan.mts'
import constants, { FLAG_JSON, FLAG_MARKDOWN } from '../../constants.mts'
import { commonFlags, outputFlags } from '../../flags.mts'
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
      saveReport: {
        type: 'boolean',
        description:
          'Save the JSON report, summary, report link, and CycloneDX SBOM',
      },
      legalFormat: {
        type: 'string',
        description: 'Choose the legal export format: socket or fossa',
      },
      legal: {
        type: 'boolean',
        description:
          'Save the Socket legal bundle, including the package license inventory',
      },
      jsonFile: {
        type: 'string',
        description: 'Save the Python-compatible diff JSON to this file',
      },
      summaryFile: {
        type: 'string',
        description: 'Save the comparison summary to this file',
      },
      reportLinkFile: {
        type: 'string',
        description: 'Save the report URL to this file when available',
      },
      sbomFile: {
        type: 'string',
        description: 'Export the head scan as CycloneDX JSON to this file',
      },
      licenseFile: {
        type: 'string',
        description: 'Save the Socket license inventory to this file',
      },
      depth: {
        type: 'number',
        default: 2,
        description:
          'Max depth of JSON to display before truncating, use zero for no limit (without --json/--file)',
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
        description:
          'Allow for interactive elements, asking for input. Use --no-interactive to prevent any input questions,\ndefaulting them to cancel/no.',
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
      jsonFormat: {
        type: 'string',
        description:
          'Select a versioned JSON payload; python-v1 implies --json and cannot be combined with --markdown.',
      },
    },
    help: (command, config) => `
    Usage
      $ ${command} [options] <SCAN_ID1> <SCAN_ID2>

    API Token Requirements
      ${getFlagApiRequirementsOutput(`${parentName}:${CMD_NAME}`)}

    This command displays the package changes between two scans. The full output
    can be pretty large depending on the size of your repo and time range. It is
    best stored to disk (with --json) to be further analyzed by other tools.

    Note: While it will work in any order, the first Scan ID is assumed to be the
          older ID, even if it is a newer Scan. This is only relevant for the
          added/removed list (similar to diffing two files with git).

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
  const legalFormat = String(cli.flags['legalFormat'] ?? '')
  const fossa = legalFormat === 'fossa'
  const companionPaths = resolveCompanionPaths(
    Boolean(
      cli.flags['saveReport'] || cli.flags['legal'] || legalFormat === 'socket',
    ) && !fossa,
    {
      jsonFile: cli.flags['jsonFile'] as string | undefined,
      summaryFile: cli.flags['summaryFile'] as string | undefined,
      reportLinkFile: cli.flags['reportLinkFile'] as string | undefined,
      sbomFile: cli.flags['sbomFile'] as string | undefined,
    },
  )
  if (fossa) {
    companionPaths.jsonFile ??= 'fossa-analyze.json'
    companionPaths.summaryFile ??= 'fossa-test.txt'
    companionPaths.reportLinkFile ??= 'fossa-link.txt'
  }
  const licensesFile = cli.flags['licenseFile']
    ? String(cli.flags['licenseFile'])
    : fossa
      ? 'fossa-sbom.json'
      : cli.flags['legal'] || legalFormat === 'socket'
        ? 'socket-license.json'
        : undefined
  const destinations = Object.values(companionPaths).filter(
    (dest): dest is string => Boolean(dest),
  )
  if (licensesFile) {
    destinations.push(licensesFile)
  }
  if (file && file !== '-') {
    destinations.push(file)
  }
  const distinct = new Set(destinations.map(dest => path.resolve(dest)))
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
      test: destinations.length === distinct.size,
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
    pythonJsonFormat,
    pythonJsonContext: {
      legalMode: Boolean(cli.flags['legal'] || legalFormat),
    },
  })
}
