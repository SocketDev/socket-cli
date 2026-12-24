import { prepareBitbucketComments } from './bitbucket-comments.mts'
import {
  type CiRef,
  isPullRequest,
  readCiCommitDetails,
  resolveBranchHead,
  resolveScanBranchName,
} from './branch-head.mts'
import {
  type CiPullRequestContext,
  buildkiteCommentTarget,
  buildkiteRepositoryPath,
  detectCiPullRequestContext,
  matchesOpenPullRequest,
} from './detect-ci-pull-request-context.mts'
import { getDefaultOrgSlug } from './fetch-default-org-slug.mts'
import {
  markPrIgnoreCommandsProcessed,
  readPrIgnoreCommands,
} from './pr-ignore-commands.mts'
import {
  reportGitLabCommitStatusFailure,
  withGitLabCommitStatus,
} from './publish-gitlab-commit-status.mts'
import { publishGitLabMergeRequestNotes } from './publish-gitlab-mr-notes.mts'
import { publishPullRequestComments } from './publish-pr-comments.mts'
import {
  type CiReportFiles,
  writeCiReports,
  writeCiScanFailure,
} from './report-files.mts'
import {
  type BaselineStrategy,
  selectBaselineScan,
  selectRepoHeadBaselineScan,
} from './select-baseline-scan.mts'
import {
  checkCiManifestChanges,
  hasTrackedManifestInputs,
} from './skip-unchanged-manifests.mts'
import constants, {
  REPORT_LEVEL_ERROR,
  SCAN_TYPE_SOCKET,
  SCAN_TYPE_SOCKET_TIER1,
} from '../../constants.mts'
import { setCiExitCode } from '../../utils/ci-exit-code.mts'
import { findSocketYmlSync } from '../../utils/config.mts'
import { debugDir, debugFn } from '../../utils/debug.mts'
import { envAsBoolean, snapshotEnv } from '../../utils/env.mts'
import { InputError, errorMessage } from '../../utils/errors.mts'
import {
  detectDefaultBranch,
  getCiBranch,
  getRepoName,
  gitBranch,
} from '../../utils/git.mts'
import { getOctokit } from '../../utils/github.mts'
import { logger } from '../../utils/logger.mts'
import { getPackageFilesForScan } from '../../utils/path-resolve.mts'
import { serializeResultJson } from '../../utils/serialize-result-json.mts'
import { readOrDefaultSocketJsonUp } from '../../utils/socket-json.mts'
import {
  createDiffReportFailure,
  createSkippedDiffReport,
  createUnsupportedDiffReport,
} from '../scan/diff-report.mts'
import { reportUrl } from '../scan/report-url.mts'
import { excludePathToScanIgnores } from '../scan/exclude-paths.mts'
import { fetchSupportedScanFileNames } from '../scan/fetch-supported-scan-file-names.mts'
import { handleCreateNewScan } from '../scan/handle-create-new-scan.mts'
import { parseReachFlags } from '../scan/reachability-flags.mts'
import { workspaceRepoName } from '../scan/workspace-scan.mts'

import type { IgnoreAuthorization } from './pr-ignore-commands.mts'
import type { GitLabScanOutcome } from './publish-gitlab-commit-status.mts'
import type { CResult } from '../../types.mts'
import type { DiffReportContext } from '../scan/diff-report.mts'
import type { HandleCreateNewScanConfig } from '../scan/handle-create-new-scan.mts'
import type { ManifestDiscoveryOptions } from '../scan/manifest-discovery-flags.mts'
import type { WorkspaceScan } from '../scan/workspace-scan.mts'

export function getCiEnv(env = process.env) {
  return snapshotEnv(
    [
      'BITBUCKET_BRANCH',
      'BITBUCKET_COMMIT',
      'BITBUCKET_PR_DESTINATION_BRANCH',
      'BITBUCKET_PR_DESTINATION_COMMIT',
      'BITBUCKET_PR_ID',
      'BITBUCKET_REPO_FULL_NAME',
      'BUILD_REASON',
      'BUILD_REPOSITORY_NAME',
      'BUILD_REPOSITORY_URI',
      'BUILD_SOURCEBRANCH',
      'BUILD_SOURCEVERSION',
      'BUILDKITE',
      'BUILDKITE_BRANCH',
      'BUILDKITE_COMMIT',
      'BUILDKITE_PIPELINE_DEFAULT_BRANCH',
      'BUILDKITE_PIPELINE_PROVIDER',
      'BUILDKITE_PULL_REQUEST',
      'BUILDKITE_PULL_REQUEST_BASE_BRANCH',
      'BUILDKITE_PULL_REQUEST_REPO',
      'BUILDKITE_REPO',
      'SOCKET_CLI_ENABLE_BITBUCKET_PR_COMMENTS',
      'SOCKET_CLI_ENABLE_BUILDKITE_GITHUB_COMMENTS',
      'CI_COMMIT_BRANCH',
      'CI_COMMIT_SHA',
      'CI_DEFAULT_BRANCH',
      'CI_MERGE_REQUEST_DIFF_BASE_SHA',
      'CI_MERGE_REQUEST_EVENT_TYPE',
      'CI_MERGE_REQUEST_IID',
      'CI_MERGE_REQUEST_PROJECT_ID',
      'CI_MERGE_REQUEST_PROJECT_URL',
      'CI_MERGE_REQUEST_SOURCE_BRANCH_NAME',
      'CI_MERGE_REQUEST_TARGET_BRANCH_NAME',
      'CI_PIPELINE_SOURCE',
      'CI_PROJECT_ID',
      'CI_PROJECT_PATH',
      'CI_PROJECT_URL',
      'CI_SERVER_URL',
      'DEFAULT_BRANCH',
      'GITHUB_BASE_REF',
      'GITHUB_BASE_SHA',
      'GITHUB_EVENT_NAME',
      'GITHUB_EVENT_PATH',
      'GITHUB_HEAD_REF',
      'GITHUB_REF',
      'GITHUB_REF_NAME',
      'GITHUB_REF_TYPE',
      'GITHUB_REPOSITORY',
      'GITHUB_SERVER_URL',
      'GITHUB_SHA',
      'SOCKET_CLI_DISABLE_OVERVIEW_COMMENT',
      'SOCKET_CLI_DISABLE_SECURITY_COMMENT',
      'SOCKET_CLI_ENABLE_GITLAB_COMMIT_STATUS',
      'SOCKET_CLI_ENABLE_GITLAB_MERGE_PIPELINE_CHECK',
      'SOCKET_CLI_ENABLE_GITLAB_MR_NOTES',
      'SYSTEM_PULLREQUEST_PULLREQUESTID',
      'SYSTEM_PULLREQUEST_PULLREQUESTNUMBER',
      'SYSTEM_PULLREQUEST_SOURCEBRANCH',
      'SYSTEM_PULLREQUEST_SOURCECOMMITID',
      'SYSTEM_PULLREQUEST_TARGETBRANCH',
      'SYSTEM_PULLREQUEST_TARGETREPOSITORYURI',
    ],
    env,
  )
}

function ciRunIdentity(
  provider: CiPullRequestContext['provider'],
  env: NodeJS.ProcessEnv,
) {
  if (
    provider === 'github' ||
    (!provider && (env['GITHUB_REPOSITORY'] || env['GITHUB_SHA']))
  ) {
    return {
      repo: env['GITHUB_REPOSITORY']?.trim(),
      branch: provider
        ? env['GITHUB_HEAD_REF']
        : getCiBranch(env) ||
          env['GITHUB_REF']?.match(/^refs\/heads\/(.+)$/u)?.[1],
      commitSha: env['GITHUB_SHA'],
    }
  }
  if (
    provider === 'gitlab' ||
    (!provider && (env['CI_PROJECT_PATH'] || env['CI_COMMIT_SHA']))
  ) {
    return {
      repo: env['CI_PROJECT_PATH'],
      branch:
        env['CI_MERGE_REQUEST_SOURCE_BRANCH_NAME'] || env['CI_COMMIT_BRANCH'],
      commitSha: env['CI_COMMIT_SHA'],
    }
  }
  if (provider === 'buildkite' || (!provider && env['BUILDKITE'] === 'true')) {
    return {
      repo: buildkiteRepositoryPath(env),
      branch: env['BUILDKITE_BRANCH'],
      commitSha: env['BUILDKITE_COMMIT'],
    }
  }
  if (
    provider === 'bitbucket' ||
    (!provider && (env['BITBUCKET_REPO_FULL_NAME'] || env['BITBUCKET_COMMIT']))
  ) {
    return {
      repo: env['BITBUCKET_REPO_FULL_NAME'],
      branch: env['BITBUCKET_BRANCH'],
      commitSha: env['BITBUCKET_COMMIT'],
    }
  }
  return {
    repo: env['BUILD_REPOSITORY_NAME'],
    branch: provider
      ? env['SYSTEM_PULLREQUEST_SOURCEBRANCH']?.replace(/^refs\/heads\//u, '')
      : env['BUILD_SOURCEBRANCH']?.match(/^refs\/heads\/(.+)$/u)?.[1],
    commitSha: env['BUILD_SOURCEVERSION'],
  }
}

export async function handleCi(
  autoManifest: boolean,
  strictBlocking = false,
  options: {
    baseCommitSha?: string | undefined
    baseScanId?: string | undefined
    baselineStrategy?: BaselineStrategy | undefined
    reportFiles?: CiReportFiles | undefined
    manualPr?: CiPullRequestContext | undefined
    forceScan?: boolean | undefined
    reportOnlyFullScan?: boolean | undefined
    cwd?: string | undefined
    manifestDiscovery?: ManifestDiscoveryOptions | undefined
    ref?: CiRef | undefined
    authorization?: IgnoreAuthorization | undefined
    disabled?: boolean | undefined
    disableBlocking?: boolean | undefined
    reach?: HandleCreateNewScanConfig['reach'] | undefined
    repo?: string | undefined
    workspace?: string | undefined
    workspaceScan?: WorkspaceScan | undefined
  } = {},
): Promise<void> {
  debugFn('notice', 'Starting CI scan')
  debugDir('inspect', { autoManifest })

  const environment = getCiEnv()
  const detected = await detectCiPullRequestContext(environment)
  if (options.manualPr && (detected.number || isPullRequest(environment))) {
    throw new InputError(
      'This job already has PR details. Remove the --pr-* flags.',
    )
  }
  const pullRequestContext = {
    ...(options.manualPr ?? detected),
    environment,
  }
  const { number: pullRequest } = pullRequestContext
  const cwd = options.cwd ?? process.cwd()
  const {
    baseCommitSha,
    baseScanId,
    baselineStrategy,
    reach = parseReachFlags({}),
    ref: explicitRef = {},
    reportFiles,
    reportOnlyFullScan = false,
    workspaceScan,
  } = options
  const socketJson = await readOrDefaultSocketJsonUp(cwd)
  const scanDefaults = socketJson.defaults?.scan?.create
  const configuredRepo = options.repo ?? scanDefaults?.repo
  const workspace = options.workspace ?? scanDefaults?.workspace
  const ref = {
    ...explicitRef,
    branch: explicitRef.branch ?? scanDefaults?.branch,
  }
  const currentBranch =
    environment['BUILDKITE_BRANCH'] ||
    environment['BITBUCKET_BRANCH'] ||
    environment['GITHUB_HEAD_REF'] ||
    environment['CI_MERGE_REQUEST_SOURCE_BRANCH_NAME'] ||
    environment['CI_COMMIT_BRANCH'] ||
    environment['GITHUB_REF']?.match(/^refs\/heads\/(.+)$/u)?.[1] ||
    (await gitBranch(cwd, environment)) ||
    (await detectDefaultBranch(cwd))
  const scanRef = await resolveBranchHead(
    cwd,
    environment,
    currentBranch,
    pullRequest,
    ref,
  )
  const configuredScanRepo =
    configuredRepo || workspaceScan
      ? workspaceRepoName(
          configuredRepo || (await getRepoName(cwd)),
          workspaceScan,
        )
      : undefined
  const identity = ciRunIdentity(pullRequestContext.provider, environment)
  const diffReportContext = {
    legalMode: reportFiles?.legalMode,
    repo: configuredScanRepo || identity.repo || null,
    branch: identity.branch || null,
    commitSha: identity.commitSha || null,
    strictBlocking,
  }
  if (ref.branch) {
    diffReportContext.branch = scanRef.branchName
  }
  if (ref.commitSha) {
    diffReportContext.commitSha = scanRef.commitHash
  }
  const hasComparisonInputs = Boolean(
    pullRequest || baseScanId || baseCommitSha,
  )
  const fullScanArtifacts = !hasComparisonInputs && !isPullRequest(environment)
  if (
    !hasComparisonInputs &&
    (reportFiles?.requiresComparison ||
      (reportFiles?.needsDiff && !fullScanArtifacts))
  ) {
    setCiExitCode('usage')
    const report = createUnsupportedDiffReport(diffReportContext)
    await writeCiReports(reportFiles, report)
    logger.log(`${JSON.stringify(report, null, 2)}\n`)
    return
  }

  const allowBranchStatus =
    reportOnlyFullScan &&
    !baseScanId &&
    !baseCommitSha &&
    (!ref.branch || scanRef.branchName === environment['CI_COMMIT_BRANCH']) &&
    (!ref.commitSha || scanRef.commitHash === environment['CI_COMMIT_SHA'])
  const orgSlugCResult = await getDefaultOrgSlug()
  if (!orgSlugCResult.ok) {
    debugFn('warn', 'Failed to get default org slug')
    debugDir('inspect', { orgSlugCResult })
    setCiExitCode('api', orgSlugCResult.code ?? 1)
    const failure = createDiffReportFailure(
      orgSlugCResult.message,
      orgSlugCResult.cause,
      diffReportContext,
    )
    await writeCiScanFailure(
      reportFiles,
      orgSlugCResult,
      fullScanArtifacts,
      diffReportContext,
    )
    logger.log(
      serializeResultJson(
        hasComparisonInputs
          ? { ...failure, ...orgSlugCResult }
          : orgSlugCResult,
      ),
    )
    await reportGitLabCommitStatusFailure(
      pullRequestContext,
      'Socket API unavailable; scan did not complete',
      workspaceScan?.name,
      allowBranchStatus,
    )
    return
  }

  const orgSlug = orgSlugCResult.data

  // Only skip when a clean checkout and an authoritative supported-file list
  // prove this PR has no dependency manifest changes. Auto-manifest generation
  // and reach checks both use source files, so they always run.
  // A previous scan may have used a different selection. Git cannot prove
  // that it contains the inputs selected for this run.
  const { manifestDiscovery } = options
  const hasDiscoveryFilters =
    manifestDiscovery && Object.keys(manifestDiscovery).length > 0
  if (
    // An explicit commit can resolve to a scan from an earlier commit.
    pullRequest &&
    !options.forceScan &&
    !baseScanId &&
    !baseCommitSha &&
    baselineStrategy !== 'repo-head' &&
    !autoManifest &&
    !reach.runReachabilityAnalysis &&
    !strictBlocking &&
    !hasDiscoveryFilters &&
    !workspaceScan
  ) {
    const supportedFilesCResult = await fetchSupportedScanFileNames({
      orgSlug,
      silence: true,
    })
    if (supportedFilesCResult.ok) {
      const additionalIgnores = reach.excludePaths.flatMap(
        excludePathToScanIgnores,
      )
      const check = await checkCiManifestChanges({
        additionalIgnores,
        baseCommitHash: pullRequestContext.baseCommitHash,
        cwd,
        supportedFiles: supportedFilesCResult.data,
      })
      if (check.decision === 'skip') {
        let canSkip = false
        try {
          const socketYmlResult = findSocketYmlSync(cwd)
          const discoveredFiles = await getPackageFilesForScan(
            ['.'],
            supportedFilesCResult.data,
            {
              additionalIgnores,
              cwd,
              config: socketYmlResult.ok
                ? socketYmlResult.data?.parsed
                : undefined,
            },
          )
          canSkip = await hasTrackedManifestInputs(cwd, discoveredFiles)
        } catch (error) {
          debugFn(
            'warn',
            'Manifest discovery failed during CI skip check',
            error,
          )
        }
        if (canSkip) {
          const skipped = createSkippedDiffReport(diffReportContext)
          await writeCiReports(reportFiles, skipped)
          logger.log(`${JSON.stringify(skipped, null, 2)}\n`)
          await withGitLabCommitStatus(pullRequestContext, async setOutcome => {
            setOutcome({ status: 'skipped' })
          })
          return
        }
      }
    }
  }

  const repoName = configuredScanRepo ?? (await getRepoName(cwd))
  const fallbackBaselineBranch =
    pullRequest &&
    !baseCommitSha &&
    !baseScanId &&
    baselineStrategy !== 'repo-head' &&
    scanDefaults?.branch
      ? await resolveScanBranchName(
          cwd,
          pullRequestContext.baseBranch ?? currentBranch,
          scanDefaults.branch,
        )
      : undefined
  await withGitLabCommitStatus(
    pullRequestContext,
    async setOutcome => {
      await runCiScan({
        autoManifest,
        scanRef,
        baseCommitSha,
        baseScanId,
        baselineStrategy,
        cwd,
        fallbackBaselineBranch,
        fullScanArtifacts,
        strictBlocking,
        setOutcome,
        orgSlug,
        pullRequestContext,
        diffReportContext,
        manifestDiscovery,
        reach,
        workspace,
        workspaceScan,
        reportFiles,
        reportOnlyFullScan,
        ignoreAuthorization: options.authorization ?? 'enforce',
        disableIgnore: options.disabled ?? false,
        repoName,
      })
    },
    {
      allowBranchStatus,
      disableBlocking: options.disableBlocking,
      workspaceName: workspaceScan?.name,
    },
  )
}

async function runCiScan({
  autoManifest,
  baseCommitSha,
  baseScanId,
  baselineStrategy,
  cwd,
  diffReportContext,
  disableIgnore,
  fallbackBaselineBranch,
  fullScanArtifacts,
  ignoreAuthorization,
  manifestDiscovery,
  orgSlug,
  pullRequestContext,
  reach,
  repoName,
  reportFiles,
  reportOnlyFullScan,
  scanRef,
  setOutcome,
  strictBlocking,
  workspace,
  workspaceScan,
}: {
  autoManifest: boolean
  scanRef: Awaited<ReturnType<typeof resolveBranchHead>>
  baseCommitSha?: string | undefined
  baseScanId?: string | undefined
  baselineStrategy?: BaselineStrategy | undefined
  cwd: string
  fallbackBaselineBranch?: string | undefined
  strictBlocking: boolean
  setOutcome: (outcome: GitLabScanOutcome) => void
  orgSlug: string
  manifestDiscovery?: ManifestDiscoveryOptions | undefined
  pullRequestContext: CiPullRequestContext & { environment: NodeJS.ProcessEnv }
  diffReportContext: DiffReportContext
  ignoreAuthorization: IgnoreAuthorization
  disableIgnore: boolean
  fullScanArtifacts: boolean
  reach: HandleCreateNewScanConfig['reach']
  reportFiles?: CiReportFiles | undefined
  reportOnlyFullScan: boolean
  repoName: string
  workspace?: string | undefined
  workspaceScan?: WorkspaceScan | undefined
}): Promise<void> {
  const { branchName, commitHash, defaultBranch, pendingHead } = scanRef
  const { environment, number: pullRequest } = pullRequestContext
  const { SOCKET_CLI_GITHUB_TOKEN } = constants.ENV

  let comparisonIncomplete = false

  async function resolvePrBaseline(
    scanType: string,
  ): Promise<CResult<string | undefined>> {
    const config = {
      orgSlug,
      repo: repoName,
      scanType,
      ...(workspace ? { workspace } : {}),
    }
    const useRepoHead = !baseCommitSha && baselineStrategy === 'repo-head'
    const baseCommit = baseCommitSha ?? pullRequestContext.baseCommitHash
    const missingProviderBase =
      !baseCommit &&
      (pullRequestContext.provider === 'buildkite' ||
        pullRequestContext.provider === 'bitbucket')
    const baselineCResult: Awaited<ReturnType<typeof selectBaselineScan>> =
      useRepoHead
        ? await selectRepoHeadBaselineScan(config)
        : missingProviderBase
          ? {
              ok: false,
              message: 'Cannot select PR scan baseline',
              cause:
                'Fetch the target branch into the origin remote-tracking refs, or pass --base-commit-sha or --base-scan-id.',
            }
          : await selectBaselineScan({
              ...config,
              // An explicit commit may have been scanned on another branch.
              branch: baseCommitSha
                ? ''
                : (pullRequestContext.baseBranch ??
                  fallbackBaselineBranch ??
                  ''),
              commitHash: baseCommit ?? '',
              ...(fallbackBaselineBranch && {
                fallbackBranch: fallbackBaselineBranch,
              }),
            })
    if (!baselineCResult.ok) {
      const canScanWithoutAzureBaseline =
        !baseCommitSha &&
        !useRepoHead &&
        pullRequestContext.provider === 'azure' &&
        baselineCResult.code === undefined &&
        (baselineCResult.message === 'Cannot select PR scan baseline' ||
          baselineCResult.message === 'No matching PR scan baseline found')
      if (!canScanWithoutAzureBaseline) {
        setCiExitCode(
          baselineCResult.code === undefined ? 'infrastructure' : 'api',
          baseCommitSha || useRepoHead ? 3 : (baselineCResult.code ?? 1),
        )
        const failure = createDiffReportFailure(
          baselineCResult.message,
          baselineCResult.cause,
          diffReportContext,
        )
        if (baselineCResult.code === undefined) {
          setOutcome({ status: 'incomplete', reportUrl: null })
        }
        const report = { ...failure, ...baselineCResult }
        await writeCiReports(reportFiles, report)
        logger.log(serializeResultJson(report))
        return baselineCResult
      }
      comparisonIncomplete = true
      // A later scan error or blocking verdict takes precedence.
      setCiExitCode('infrastructure', 3)
      logger.warn(
        `Socket could not find a reliable Azure PR base scan (${baselineCResult.cause}). Continuing with a scan-only result; the PR verdict is incomplete.`,
      )
      return { ok: true, data: undefined }
    }
    const { id } = baselineCResult.data
    debugFn(
      'notice',
      `Selected PR baseline scan ${id} (${useRepoHead ? 'repository head' : 'base commit'})`,
    )
    diffReportContext.oldScan = {
      id,
      url: reportUrl(baselineCResult.data.html_report_url),
    }
    return { ok: true, data: id }
  }

  const needsBaselineLookup =
    !baseScanId && Boolean(pullRequest || baseCommitSha)
  // Only a fallback can change the scan type during analysis.
  const deferBaseline =
    needsBaselineLookup &&
    reach.runReachabilityAnalysis &&
    reach.reachFallbackToRegularScan
  let baselineScanId = baseScanId
  if (baseScanId) {
    diffReportContext.requested = {
      ...diffReportContext.requested,
      oldId: baseScanId,
    }
  }
  if (needsBaselineLookup && !deferBaseline) {
    const baseline = await resolvePrBaseline(
      reach.runReachabilityAnalysis ? SCAN_TYPE_SOCKET_TIER1 : SCAN_TYPE_SOCKET,
    )
    if (!baseline.ok) {
      return
    }
    baselineScanId = baseline.data
  }

  debugFn(
    'notice',
    `CI scan for ${orgSlug}/${repoName} on branch ${branchName}`,
  )
  debugDir('inspect', { orgSlug, cwd, branchName, repoName })

  const commentOptions = {
    disableOverview: envAsBoolean(
      environment['SOCKET_CLI_DISABLE_OVERVIEW_COMMENT'],
    ),
    disableSecurity: envAsBoolean(
      environment['SOCKET_CLI_DISABLE_SECURITY_COMMENT'],
    ),
  }
  const [owner, repo] = (environment['GITHUB_REPOSITORY']?.trim() || '').split(
    '/',
  )
  const comparePr = pullRequest && (baselineScanId || deferBaseline)
  const bitbucket =
    comparePr && pullRequestContext.provider === 'bitbucket'
      ? await prepareBitbucketComments({
          ...commentOptions,
          authorization: ignoreAuthorization,
          commit: commitHash,
          disableIgnore,
          environment: {
            ...environment,
            ...snapshotEnv([
              'BITBUCKET_API_TOKEN',
              'BITBUCKET_APP_PASSWORD',
              'BITBUCKET_TOKEN',
              'BITBUCKET_USERNAME',
              'SOCKET_CLI_BITBUCKET_TOKEN',
            ]),
          },
          pullRequest,
          workspaceName: workspaceScan?.name,
        })
      : undefined
  const ignoreCommands =
    pullRequestContext.provider === 'bitbucket'
      ? (bitbucket?.ignoreCommands ?? [])
      : comparePr
        ? await readPrIgnoreCommands({
            authorization: ignoreAuthorization,
            context: pullRequestContext,
            disabled: disableIgnore,
          })
        : []
  const onDiffOutcome = ({
    blocking,
    incomplete,
    reportUrl,
  }: Parameters<NonNullable<HandleCreateNewScanConfig['onDiffReport']>>[1]) => {
    setOutcome(
      incomplete
        ? { status: 'incomplete', reportUrl }
        : { status: 'complete', blocking, reportUrl },
    )
  }
  const commit = await readCiCommitDetails(cwd, commitHash)
  await handleCreateNewScan({
    autoManifest,
    manifestDiscovery,
    branchName,
    commitMessage: commit?.commitMessage ?? '',
    commitHash,
    committers: commit?.committers ?? '',
    cwd,
    defaultBranch,
    interactive: false,
    orgSlug,
    integrationType:
      pullRequestContext.provider === 'buildkite' ||
      pullRequestContext.provider === 'bitbucket'
        ? undefined
        : pullRequestContext.provider,
    integrationOrgSlug: orgSlug,
    outputKind: 'json',
    strictBlocking,
    diffReportContext,
    pendingHead,
    pullRequest,
    pullRequestUrl: pullRequestContext.url,
    prIgnoreCommands: ignoreCommands,
    baselineScanId,
    onFullScanReport: ({ blocking, reportUrl }) => {
      setOutcome(
        comparisonIncomplete
          ? { status: 'incomplete', reportUrl }
          : {
              status: 'complete',
              blocking,
              reportUrl,
              reportOnly: reportOnlyFullScan,
            },
      )
    },
    resolvePrBaseline: deferBaseline ? resolvePrBaseline : undefined,
    onDiffReport: async (diffScanId, outcome, ignoreEffects, getReport) => {
      onDiffOutcome(outcome)
      if (!pullRequest || !diffScanId || outcome.incomplete) {
        return
      }
      if (pullRequestContext.provider === 'bitbucket') {
        await bitbucket?.publish(getReport)
        return
      }
      if (
        pullRequestContext.provider === 'gitlab' &&
        envAsBoolean(environment['SOCKET_CLI_ENABLE_GITLAB_MR_NOTES'])
      ) {
        // GitLab publication is opt-in because a managed Socket integration may
        // already own these notes. Use GitLab's target project ID for fork MRs.
        const projectId = environment['CI_MERGE_REQUEST_PROJECT_ID']
        const projectUrl = environment['CI_MERGE_REQUEST_PROJECT_URL']
        const serverUrl = environment['CI_SERVER_URL']
        if (!projectId || !projectUrl || !serverUrl) {
          console.error(
            'Socket could not publish GitLab merge request notes: missing target project metadata. Check CI_MERGE_REQUEST_PROJECT_ID, CI_MERGE_REQUEST_PROJECT_URL, and CI_SERVER_URL.',
          )
          await markPrIgnoreCommandsProcessed({
            commands: ignoreEffects.effectiveCommands,
            context: pullRequestContext,
          })
          return
        }
        try {
          await publishGitLabMergeRequestNotes({
            diffScanId,
            ...commentOptions,
            orgSlug,
            ignoreEffects,
            disableIgnore,
            mergeRequestIid: pullRequest,
            workspaceName: workspaceScan?.name,
            projectId,
            projectUrl,
            serverUrl,
          })
        } catch (error) {
          debugFn('warn', 'Could not publish GitLab merge request notes', error)
          console.error(
            'Socket could not publish GitLab merge request notes:',
            errorMessage(error),
          )
        }
        await markPrIgnoreCommandsProcessed({
          commands: ignoreEffects.effectiveCommands,
          context: pullRequestContext,
        })
        return
      }
      if (pullRequestContext.provider === 'buildkite') {
        if (
          environment['SOCKET_CLI_ENABLE_BUILDKITE_GITHUB_COMMENTS'] !==
            'true' ||
          (commentOptions.disableOverview && commentOptions.disableSecurity)
        ) {
          return
        }
        if (!SOCKET_CLI_GITHUB_TOKEN) {
          process.stderr.write(
            'Socket skipped the Buildkite PR comment: set SOCKET_CLI_GITHUB_TOKEN in the trusted job.\n',
          )
          return
        }
        if (constants.ENV.GITHUB_API_URL !== 'https://api.github.com') {
          process.stderr.write(
            'Socket skipped the Buildkite PR comment: the GitHub API URL must be https://api.github.com.\n',
          )
          return
        }
        try {
          const target = await buildkiteCommentTarget(
            environment,
            pullRequest,
            commitHash,
          )
          if (!target) {
            process.stderr.write(
              'Socket skipped the Buildkite PR comment: the PR and checkout must match the GitHub repo and commit in this build.\n',
            )
            return
          }
          const { fullName, owner, repo } = target
          const { data } = await getOctokit().pulls.get({
            owner,
            repo,
            pull_number: pullRequest,
            request: { redirect: 'error' },
          })
          if (
            !matchesOpenPullRequest(data, fullName, pullRequest, commitHash)
          ) {
            process.stderr.write(
              'Socket skipped the Buildkite PR comment: the GitHub PR must be open and its repo and head must match this build.\n',
            )
            return
          }
          await publishPullRequestComments({
            diffScanId,
            ...commentOptions,
            orgSlug,
            owner,
            repo,
            pullRequest,
            workspaceName: workspaceScan?.name,
            serverUrl: 'https://github.com',
            disableIgnore: true,
            buildkite: true,
          })
        } catch (error) {
          // Request errors can include headers and response data. Log only the status.
          const status =
            error &&
            typeof error === 'object' &&
            'status' in error &&
            typeof error.status === 'number' &&
            Number.isInteger(error.status)
              ? ` (HTTP ${error.status})`
              : ''
          process.stderr.write(
            `Socket could not post the Buildkite PR comment${status}. Check the checkout and GitHub PR write access.\n`,
          )
        }
        return
      }
      if (
        pullRequestContext.provider !== 'github' ||
        !owner ||
        !repo ||
        !SOCKET_CLI_GITHUB_TOKEN
      ) {
        await markPrIgnoreCommandsProcessed({
          commands: ignoreEffects.effectiveCommands,
          context: pullRequestContext,
        })
        return
      }
      try {
        await publishPullRequestComments({
          diffScanId,
          ...commentOptions,
          orgSlug,
          ignoreEffects,
          ignoreCommands,
          disableIgnore,
          owner,
          workspaceName: workspaceScan?.name,
          pullRequest,
          repo,
          serverUrl:
            environment['GITHUB_SERVER_URL']?.trim() || 'https://github.com',
        })
      } catch (error) {
        debugFn('warn', 'Could not publish pull request comments', error)
        process.stderr.write(
          'Socket could not publish the scan comments. Check the Socket API scopes and GitHub pull request write permission.\n',
        )
      }
      await markPrIgnoreCommandsProcessed({
        commands: ignoreEffects.effectiveCommands,
        context: pullRequestContext,
      })
    },
    reach,
    repoName,
    readOnly: false,
    report: true,
    reportOnlyFullScan,
    fullScanArtifacts,
    reportFiles,
    saveSubmittedFilesList: reportFiles?.saveSubmittedFilesList,
    saveManifestTar: reportFiles?.saveManifestTar,
    reportLevel: REPORT_LEVEL_ERROR,
    targets: workspaceScan?.targets ?? ['.'],
    workspace,
    workspaceScan: !!workspaceScan,
    workspaceRelativeExcludes: !!workspaceScan,
    // Don't set 'tmp' when 'pendingHead' is true.
    tmp: false,
  })
}
