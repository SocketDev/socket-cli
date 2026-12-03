import { detectCiPullRequestContext } from './detect-ci-pull-request-context.mts'
import { getDefaultOrgSlug } from './fetch-default-org-slug.mts'
import { publishPullRequestComments } from './publish-pr-comments.mts'
import { selectBaselineScan } from './select-baseline-scan.mts'
import constants from '../../constants.mts'
import { setCiExitCode } from '../../utils/ci-exit-code.mts'
import { debugDir, debugFn } from '../../utils/debug.mts'
import { envAsBoolean } from '../../utils/env.mts'
import {
  detectDefaultBranch,
  getRepoName,
  gitBranch,
} from '../../utils/git.mts'
import { logger } from '../../utils/logger.mts'
import { serializeResultJson } from '../../utils/serialize-result-json.mts'
import { handleCreateNewScan } from '../scan/handle-create-new-scan.mts'

export async function handleCi(autoManifest: boolean): Promise<void> {
  debugFn('notice', 'Starting CI scan')
  debugDir('inspect', { autoManifest })

  const orgSlugCResult = await getDefaultOrgSlug()
  if (!orgSlugCResult.ok) {
    debugFn('warn', 'Failed to get default org slug')
    debugDir('inspect', { orgSlugCResult })
    setCiExitCode('api', orgSlugCResult.code ?? 1)
    // Always assume json mode.
    logger.log(serializeResultJson(orgSlugCResult))
    return
  }

  const orgSlug = orgSlugCResult.data
  const pullRequestContext = await detectCiPullRequestContext()
  const { number: pullRequest } = pullRequestContext
  const cwd = process.cwd()
  const branchName = (await gitBranch(cwd)) || (await detectDefaultBranch(cwd))
  const repoName = await getRepoName(cwd)
  let baselineScanId: string | undefined

  if (pullRequest) {
    const baselineCResult = await selectBaselineScan({
      branch: pullRequestContext.baseBranch ?? '',
      commitHash: pullRequestContext.baseCommitHash ?? '',
      orgSlug,
      repo: repoName,
    })
    if (!baselineCResult.ok) {
      process.exitCode = baselineCResult.code ?? 1
      logger.log(serializeResultJson(baselineCResult))
      return
    }
    baselineScanId = baselineCResult.data.id
    debugFn('notice', `Selected PR baseline scan ${baselineScanId}`)
  }

  debugFn(
    'notice',
    `CI scan for ${orgSlug}/${repoName} on branch ${branchName}`,
  )
  debugDir('inspect', { orgSlug, cwd, branchName, repoName })

  const [owner, repo] = constants.ENV.GITHUB_REPOSITORY.split('/')
  await handleCreateNewScan({
    autoManifest,
    branchName,
    commitMessage: '',
    commitHash: '',
    committers: '',
    cwd,
    defaultBranch: false,
    interactive: false,
    orgSlug,
    outputKind: 'json',
    // When 'pendingHead' is true, it requires 'branchName' set and 'tmp' false.
    pendingHead: true,
    pullRequest,
    baselineScanId,
    onDiffReport: async diffScanId => {
      if (
        pullRequestContext.provider !== 'github' ||
        !owner ||
        !repo ||
        !constants.ENV.SOCKET_CLI_GITHUB_TOKEN
      ) {
        return
      }
      try {
        await publishPullRequestComments({
          diffScanId,
          disableOverview: envAsBoolean(
            process.env['SOCKET_CLI_DISABLE_OVERVIEW_COMMENT'],
          ),
          disableSecurity: envAsBoolean(
            process.env['SOCKET_CLI_DISABLE_SECURITY_COMMENT'],
          ),
          orgSlug,
          owner,
          pullRequest,
          repo,
          serverUrl: constants.ENV.GITHUB_SERVER_URL,
        })
      } catch (error) {
        debugFn('warn', 'Could not publish pull request comments', error)
        process.stderr.write(
          'Socket could not publish the scan comments. Check the Socket API scopes and GitHub pull request write permission.\n',
        )
      }
    },
    reach: {
      dynamicSbomInference: undefined,
      excludePaths: [],
      reachAdvisories: [],
      reachAnalysisMemoryLimit: '',
      reachAnalysisTimeout: '',
      reachConcurrency: 1,
      reachContinueOnAnalysisErrors: false,
      reachContinueOnInstallErrors: false,
      reachContinueOnMissingLockFiles: false,
      reachContinueOnNoSourceFiles: false,
      reachDebug: false,
      reachDetailedAnalysisLogFile: false,
      reachDisableAnalytics: false,
      reachDisableDependencyDownloads: false,
      reachDisableExternalToolChecks: false,
      reachEcosystems: [],
      reachExcludePaths: [],
      reachFallbackToRegularScan: false,
      reachIncompleteAnalysisAsError: false,
      reachRetainFactsFile: false,
      reachSkipCache: false,
      reachUseOnlyPregeneratedSboms: false,
      reachVersion: undefined,
      runReachabilityAnalysis: false,
    },
    repoName,
    readOnly: false,
    report: true,
    reportLevel: constants.REPORT_LEVEL_ERROR,
    targets: ['.'],
    // Don't set 'tmp' when 'pendingHead' is true.
    tmp: false,
  })
}
