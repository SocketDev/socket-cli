import path from 'node:path'

import { explicitPullRequest } from './detect-ci-pull-request-context.mts'
import { handleCi } from './handle-ci.mts'
import { handleGithubComment } from './handle-github-comment.mts'
import { type CiReportFiles, parseCiReportFlags } from './report-files.mts'
import { withSupportFile } from './support-file.mts'
import constants from '../../constants.mts'
import { commonFlags } from '../../flags.mts'
import {
  setCiExitCode,
  setCiExitCodePolicy,
} from '../../utils/ci-exit-code.mts'
import { InputError } from '../../utils/errors.mts'
import { isFullCommitHash } from '../../utils/git.mts'
import { logger } from '../../utils/logger.mts'
import { meowOrExit } from '../../utils/meow-with-subcommands.mts'
import { getFlagListOutput } from '../../utils/output-formatting.mts'
import {
  findSocketJsonUp,
  readOrDefaultSocketJson,
} from '../../utils/socket-json.mts'
import {
  manifestDiscoveryFlags,
  parseManifestDiscoveryFlags,
} from '../scan/manifest-discovery-flags.mts'
import { resolveReachAdvisories } from '../scan/reach-advisories.mts'
import {
  excludePathsFlag,
  hasReachModifiers,
  parseExcludePaths,
  parseReachFlags,
  reachFlag,
  reachabilityFlags,
} from '../scan/reachability-flags.mts'
import {
  diffReportFlags,
  gitlabReportFlags,
  submittedFilesFlags,
} from '../scan/report-flags.mts'
import {
  resolveWorkspaceScan,
  workspaceScanFlags,
} from '../scan/workspace-scan.mts'

import type {
  CliCommandConfig,
  CliCommandContext,
} from '../../utils/meow-with-subcommands.mts'

const config: CliCommandConfig = {
  commandName: 'ci',
  description: 'Run `socket scan create --report`. Fail on an unhealthy scan.',
  hidden: false,
  flags: {
    ...commonFlags,
    excludePaths: {
      ...excludePathsFlag['excludePaths']!,
      description:
        'Skip files in scans and reach checks. Globs start at each --sub-path or the working directory.',
    },
    ...diffReportFlags,
    ...gitlabReportFlags,
    ...submittedFilesFlags,
    supportFile: {
      type: 'string',
      description: 'Save a local JSON file for support. No logs are sent.',
    },
    sarifFile: {
      type: 'string',
      description: 'Save findings as SARIF.',
    },
    sarifGrouping: {
      type: 'string',
      description: 'Group full results by instance (default) or alert.',
    },
    sarifReachability: {
      type: 'string',
      description:
        'Select all or reachable. Full also accepts potentially or reachable-or-potentially.',
    },
    sarifScope: {
      type: 'string',
      description: 'Save a diff (default) or full reach report with --reach.',
    },
    ...manifestDiscoveryFlags,
    reach: { type: 'boolean', description: reachFlag['reach']!.description },
    ...reachabilityFlags,
    reachOutputFile: {
      type: 'string',
      description: 'Save reach facts to a new JSON file.',
    },
    useCiDefaults: {
      type: 'boolean',
      description:
        'Use folder, reach and strict settings from a trusted socket.json.',
    },
    ...workspaceScanFlags,
    autoManifest: {
      type: 'boolean',
      // Dev tools in CI environments are not likely to be set up, so this is safer.
      default: false,
      description: 'Run `socket manifest auto` before the scan.',
    },
    baseCommitSha: {
      type: 'string',
      description:
        'Compare with the latest scan for this commit or its nearest scanned parent.',
    },
    baseScanId: {
      type: 'string',
      description: 'Compare with this full scan ID.',
    },
    baselineStrategy: {
      type: 'string',
      description:
        'Choose the automatic PR baseline: pr-base (default) or repo-head.',
    },
    repo: {
      type: 'string',
      description: 'Set the Socket repository slug.',
    },
    workspace: {
      type: 'string',
      description: 'Set the Socket workspace for this repo.',
    },
    branch: {
      type: 'string',
      description: 'Set the scan branch.',
    },
    commitSha: {
      type: 'string',
      description: 'Set the scan commit.',
    },
    defaultBranch: {
      type: 'boolean',
      description:
        'Mark the default branch. Use --no-default-branch to keep the current head.',
    },
    disableBlocking: {
      type: 'boolean',
      default: false,
      description:
        'Exit 0 for findings and system errors. Usage errors still fail.',
    },
    prHost: {
      type: 'string',
      description:
        'Set the PR host to github.com, gitlab.com or bitbucket.org.',
    },
    prNumber: {
      type: 'string',
      description:
        'Link a PR by number. Set its host, owner, repo and base too.',
    },
    prOwner: {
      type: 'string',
      description: 'Set the PR owner or group.',
    },
    prRepo: {
      type: 'string',
      description: 'Set the PR repo name.',
    },
    forceScan: {
      type: 'boolean',
      description: 'Scan a PR even if no package files changed.',
    },
    strictBlocking: {
      type: 'boolean',
      description:
        'Fail for existing blocking alerts as well as alerts introduced by this PR.',
    },
    reportOnlyFullScan: {
      type: 'boolean',
      default: false,
      description:
        'Report full-scan findings without failing the build for them.',
    },
    disableIgnore: {
      type: 'boolean',
      default: false,
      description:
        'Ignore no PR comments and do not show @SocketSecurity ignore instructions.',
    },
    exitCodeOnApiError: {
      type: 'number',
      default: 3,
      description:
        'Exit code for Socket API errors (default: 3). Ignored with --disable-blocking.',
    },
    ignoreAuthorization: {
      type: 'string',
      default: 'enforce',
      description:
        'Authorization policy for PR ignore commands: enforce (default), strict, or off.',
    },
    jsonFormat: {
      type: 'string',
      description: 'Use python-v1 JSON for a PR or an explicit base.',
    },
  },
  help: (command, _config) => `
    Usage
      $ ${command} [options]

    Options
      ${getFlagListOutput(config.flags)}

    Check the build with the default org for your API token.
    Exit codes: 0 pass, 1 blocked, 2 bad input, 3 system error, 130 stopped.
    --disable-blocking returns 0 for findings and runtime errors only.
    --strict-blocking also checks unchanged packages for blocking alerts.
    --exit-code-on-api-error sets the code for API errors.
    --auto-manifest needs local build tools such as Gradle or sbt.

    Examples
      $ ${command}
      $ ${command} --auto-manifest
      $ ${command} --disable-blocking
      $ ${command} --strict-blocking
      $ ${command} --disable-ignore
      $ ${command} --ignore-authorization strict
      $ ${command} --exit-code-on-api-error 5
  `,
}

export const cmdCI = {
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

  let cwd = process.cwd()
  if (cli.flags['useCiDefaults']) {
    const file = await findSocketJsonUp(cwd)
    const configDir = file ? path.dirname(file) : cwd
    const settings = file && readOrDefaultSocketJson(configDir).defaults?.ci
    if (!settings) {
      throw new InputError(
        'Set defaults.ci in socket.json or drop --use-ci-defaults.',
      )
    }
    const flags: Record<string, unknown> = cli.flags
    for (const key of ['reach', 'strictBlocking'] as const) {
      const value = settings[key]
      if (value !== undefined && typeof value !== 'boolean') {
        throw new InputError('Expected true or false for defaults.ci.' + key)
      }
      if (flags[key] === undefined) {
        flags[key] = value
      }
    }
    const paths = flags['subPath']
    if (
      !(Array.isArray(paths) && paths.length) &&
      cli.flags['workspaceName'] === undefined
    ) {
      if (settings.subPath?.length) {
        cwd = configDir
      }
      flags['subPath'] = settings.subPath
      flags['workspaceName'] = settings.workspaceName
    }
  }
  const policy = {
    disableBlocking: Boolean(cli.flags['disableBlocking']),
    exitCodeOnApiError: Number(cli.flags['exitCodeOnApiError']),
  }
  setCiExitCodePolicy(policy)
  const reportFiles = parseCiReportFlags(cli.flags)
  const skipSupport =
    cli.flags['dryRun'] || process.env['GITHUB_EVENT_NAME'] === 'issue_comment'
  await withSupportFile(skipSupport ? undefined : reportFiles?.support, () =>
    runChecks(argv, cli, reportFiles, policy, cwd),
  )
}

async function runChecks(
  argv: readonly string[],
  cli: ReturnType<typeof meowOrExit>,
  reportFiles: CiReportFiles | undefined,
  {
    disableBlocking,
    exitCodeOnApiError,
  }: { disableBlocking: boolean; exitCodeOnApiError: number },
  cwd: string,
): Promise<void> {
  const baseScanId = cli.flags['baseScanId']
  const baseCommitSha = cli.flags['baseCommitSha']
  if (baseScanId !== undefined && baseCommitSha !== undefined) {
    logger.fail('Use either --base-scan-id or --base-commit-sha.')
    setCiExitCode('usage')
    return
  }
  if (
    baseScanId !== undefined &&
    (typeof baseScanId !== 'string' || !baseScanId.trim())
  ) {
    logger.fail('Pass a full scan ID to --base-scan-id.')
    setCiExitCode('usage')
    return
  }
  if (baseCommitSha !== undefined && !isFullCommitHash(baseCommitSha)) {
    logger.fail('Pass a full Git commit SHA to --base-commit-sha.')
    setCiExitCode('usage')
    return
  }
  const baselineStrategy = cli.flags['baselineStrategy']
  if (
    baselineStrategy !== undefined &&
    baselineStrategy !== 'pr-base' &&
    baselineStrategy !== 'repo-head'
  ) {
    logger.fail('--baseline-strategy must be pr-base or repo-head.')
    setCiExitCode('usage')
    return
  }

  const workspaceScan = resolveWorkspaceScan(cli.flags, cwd)
  if (workspaceScan && cli.input.length) {
    logger.fail('Use --sub-path for each scan directory.')
    setCiExitCode('usage')
    return
  }

  if (
    !Number.isInteger(exitCodeOnApiError) ||
    exitCodeOnApiError < 0 ||
    exitCodeOnApiError > 255
  ) {
    logger.fail('--exit-code-on-api-error must be an integer from 0 to 255.')
    setCiExitCode('usage')
    return
  }

  const repo = cli.flags['repo'] as string | undefined
  const workspace = cli.flags['workspace'] as string | undefined
  if (repo !== undefined && (!repo.trim() || repo.includes('/'))) {
    logger.fail('Pass a repository slug without an owner to --repo.')
    setCiExitCode('usage')
    return
  }
  if (workspace !== undefined && !workspace.trim()) {
    logger.fail('Pass a Socket workspace to --workspace.')
    setCiExitCode('usage')
    return
  }

  const branch = cli.flags['branch'] as string | undefined
  const commitSha = cli.flags['commitSha'] as string | undefined
  if (branch !== undefined && !branch.trim()) {
    logger.fail('Pass a branch name to --branch.')
    setCiExitCode('usage')
    return
  }
  if (commitSha !== undefined && !commitSha.trim()) {
    logger.fail('Pass a commit SHA to --commit-sha.')
    setCiExitCode('usage')
    return
  }
  if (
    argv.includes('--default-branch') &&
    argv.includes('--no-default-branch')
  ) {
    logger.fail('Use either --default-branch or --no-default-branch.')
    setCiExitCode('usage')
    return
  }

  const legalFormat = cli.flags['legalFormat']
  if (legalFormat && legalFormat !== 'socket' && legalFormat !== 'fossa') {
    throw new InputError('--legal-format must be socket or fossa.')
  }
  const manifestDiscovery = parseManifestDiscoveryFlags(cli.flags)
  const reach = parseReachFlags(cli.flags, parseExcludePaths(cli.flags))
  if (!reach.runReachabilityAnalysis && hasReachModifiers(cli.flags)) {
    throw new InputError('Add --reach to use --reach-* options.')
  }
  if (reach.runReachabilityAnalysis && workspaceScan) {
    const { targets } = workspaceScan
    workspaceScan.targets = targets.filter(
      dir =>
        !targets.some(
          parent =>
            parent !== dir && (parent === '.' || dir.startsWith(parent + '/')),
        ),
    )
    if (workspaceScan.targets.some(dir => dir.startsWith('-'))) {
      throw new InputError('Reach folder names cannot start with a dash.')
    }
  }
  const manualPr = await explicitPullRequest(cli.flags)
  if (cli.flags['dryRun']) {
    logger.log(constants.DRY_RUN_BAILING_NOW)
    return
  }

  const jsonFormat = String(cli.flags['jsonFormat'] ?? '')
  if (jsonFormat && jsonFormat !== 'python-v1') {
    logger.fail('--json-format must be python-v1.')
    setCiExitCode('usage')
    return
  }

  const ignoreAuthorization = String(
    cli.flags['ignoreAuthorization'] ?? 'enforce',
  )
  if (
    ignoreAuthorization !== 'enforce' &&
    ignoreAuthorization !== 'strict' &&
    ignoreAuthorization !== 'off'
  ) {
    logger.fail('--ignore-authorization must be enforce, strict, or off.')
    setCiExitCode('usage')
    return
  }

  if (process.env['GITHUB_EVENT_NAME'] === 'issue_comment') {
    if (!cli.flags['disableIgnore']) {
      await handleGithubComment(
        process.env,
        ignoreAuthorization,
        workspaceScan?.name,
      )
    }
    return
  }

  if (reach.runReachabilityAnalysis) {
    // A non-blocking job should still report alerts if reach fails.
    reach.reachFallbackToRegularScan ||= disableBlocking
    reach.reachAdvisories = await resolveReachAdvisories(reach.reachAdvisories)
  }
  await handleCi(
    Boolean(cli.flags['autoManifest']),
    jsonFormat === 'python-v1',
    Boolean(cli.flags['strictBlocking']),
    {
      manualPr,
      forceScan: Boolean(cli.flags['forceScan']),
      reportOnlyFullScan: Boolean(cli.flags['reportOnlyFullScan']),
      ref: {
        branch,
        commitSha,
        defaultBranch: argv.includes('--no-default-branch')
          ? false
          : (cli.flags['defaultBranch'] as boolean | undefined),
      },
      authorization: ignoreAuthorization,
      baseCommitSha: baseCommitSha?.toLowerCase(),
      baseScanId: baseScanId?.trim(),
      baselineStrategy,
      disabled: Boolean(cli.flags['disableIgnore']),
      disableBlocking,
      cwd,
      manifestDiscovery,
      reach,
      repo: repo?.trim(),
      reportFiles,
      workspace: workspace?.trim(),
      workspaceScan,
    },
  )
}
