import { detectCiPullRequestContext } from './detect-ci-pull-request-context.mts'
import { getDefaultOrgSlug } from './fetch-default-org-slug.mts'
import {
  reportGitLabCommitStatusFailure,
  withGitLabCommitStatus,
} from './publish-gitlab-commit-status.mts'
import { publishGitLabMergeRequestNotes } from './publish-gitlab-mr-notes.mts'
import { publishPullRequestComments } from './publish-pr-comments.mts'
import { selectBaselineScan } from './select-baseline-scan.mts'
import {
  checkCiManifestChanges,
  hasTrackedManifestInputs,
} from './skip-unchanged-manifests.mts'
import constants from '../../constants.mts'
import { setCiExitCode } from '../../utils/ci-exit-code.mts'
import { findSocketYmlSync } from '../../utils/config.mts'
import { debugDir, debugFn } from '../../utils/debug.mts'
import { envAsBoolean } from '../../utils/env.mts'
import { errorMessage } from '../../utils/errors.mts'
import {
  detectDefaultBranch,
  getRepoName,
  gitBranch,
} from '../../utils/git.mts'
import { logger } from '../../utils/logger.mts'
import { getPackageFilesForScan } from '../../utils/path-resolve.mts'
import { serializeResultJson } from '../../utils/serialize-result-json.mts'
import { fetchSupportedScanFileNames } from '../scan/fetch-supported-scan-file-names.mts'
import { handleCreateNewScan } from '../scan/handle-create-new-scan.mts'

export async function handleCi(autoManifest: boolean): Promise<void> {
  const pullRequestContext = await detectCiPullRequestContext()
  debugFn('notice', 'Starting CI scan')
  debugDir('inspect', { autoManifest })

  const orgSlugCResult = await getDefaultOrgSlug()
  if (!orgSlugCResult.ok) {
    debugFn('warn', 'Failed to get default org slug')
    debugDir('inspect', { orgSlugCResult })
    setCiExitCode('api', orgSlugCResult.code ?? 1)
    // Always assume json mode.
    logger.log(serializeResultJson(orgSlugCResult))
    await reportGitLabCommitStatusFailure(
      pullRequestContext,
      'Socket API unavailable; scan did not complete',
    )
    return
  }

  const orgSlug = orgSlugCResult.data
  const cwd = process.cwd()

  // Only skip when a clean checkout and an authoritative supported-file list
  // prove this PR has no dependency manifest changes. Auto-manifest generation
  // can derive dependencies from source/build inputs, so it always scans.
  if (pullRequestContext.number && !autoManifest) {
    const supportedFilesCResult = await fetchSupportedScanFileNames({
      orgSlug,
      silence: true,
    })
    if (supportedFilesCResult.ok) {
      const check = await checkCiManifestChanges({
        baseCommitHash: pullRequestContext.baseCommitHash,
        cwd,
        supportedFiles: supportedFilesCResult.data,
      })
      if (check.decision === 'skip') {
        try {
          const socketYmlResult = findSocketYmlSync(cwd)
          const discoveredFiles = await getPackageFilesForScan(
            ['.'],
            supportedFilesCResult.data,
            {
              cwd,
              config: socketYmlResult.ok
                ? socketYmlResult.data?.parsed
                : undefined,
            },
          )
          if (await hasTrackedManifestInputs(cwd, discoveredFiles)) {
            logger.log(
              `${JSON.stringify(
                {
                  ok: true,
                  skipped: true,
                  reason: 'no-manifest-changes',
                },
                null,
                2,
              )}\n`,
            )
            return
          }
        } catch (error) {
          debugFn(
            'warn',
            'Manifest discovery failed during CI skip check',
            error,
          )
        }
      }
    }
  }

  const branchName = (await gitBranch(cwd)) || (await detectDefaultBranch(cwd))
  const repoName = await getRepoName(cwd)
  await withGitLabCommitStatus(pullRequestContext, async onDiffOutcome => {
    await runCiScan({
      autoManifest,
      branchName,
      cwd,
      onDiffOutcome,
      orgSlug,
      pullRequestContext,
      repoName,
    })
  })
}

async function runCiScan({
  autoManifest,
  branchName,
  cwd,
  onDiffOutcome,
  orgSlug,
  pullRequestContext,
  repoName,
}: {
  autoManifest: boolean
  branchName: string
  cwd: string
  onDiffOutcome: (outcome: {
    blocking: boolean
    incomplete: boolean
    reportUrl: string | null
  }) => void
  orgSlug: string
  pullRequestContext: Awaited<ReturnType<typeof detectCiPullRequestContext>>
  repoName: string
}): Promise<void> {
  const { number: pullRequest } = pullRequestContext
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
    onDiffReport: async (diffScanId, outcome) => {
      onDiffOutcome(outcome)
      if (
        pullRequestContext.provider === 'gitlab' &&
        envAsBoolean(process.env['SOCKET_CLI_ENABLE_GITLAB_MR_NOTES'])
      ) {
        // GitLab publication is opt-in because a managed Socket integration may
        // already own these notes. Use GitLab's target project ID for fork MRs.
        const projectId = process.env['CI_MERGE_REQUEST_PROJECT_ID']
        const projectUrl = process.env['CI_MERGE_REQUEST_PROJECT_URL']
        const serverUrl = process.env['CI_SERVER_URL']
        if (!projectId || !projectUrl || !serverUrl) {
          console.error(
            'Socket could not publish GitLab merge request notes: missing target project metadata. Check CI_MERGE_REQUEST_PROJECT_ID, CI_MERGE_REQUEST_PROJECT_URL, and CI_SERVER_URL.',
          )
          return
        }
        try {
          await publishGitLabMergeRequestNotes({
            diffScanId,
            disableOverview: envAsBoolean(
              process.env['SOCKET_CLI_DISABLE_OVERVIEW_COMMENT'],
            ),
            disableSecurity: envAsBoolean(
              process.env['SOCKET_CLI_DISABLE_SECURITY_COMMENT'],
            ),
            orgSlug,
            mergeRequestIid: pullRequest,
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
        return
      }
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
