import {
  getGitLabCommitStatusContext,
  isGitLabCommitStatusEnabled,
  isGitLabMergePipelineCheckEnabled,
} from './gitlab-commit-status-context.mts'
import { errorMessage } from '../../utils/errors.mts'
import { gitLabApiRequest } from '../../utils/gitlab.mts'

import type { CiPullRequestContext } from './detect-ci-pull-request-context.mts'

type GitLabStatus = {
  description: string
  reportUrl: string | null
  state: 'failed' | 'skipped' | 'success'
}

export type GitLabScanOutcome =
  | { status: 'skipped' }
  | { status: 'incomplete'; reportUrl: string | null }
  | {
      status: 'complete'
      blocking: boolean
      reportOnly?: boolean | undefined
      reportUrl: string | null
    }

function statusForOutcome(
  outcome: GitLabScanOutcome | undefined,
  disableBlocking: boolean,
): GitLabStatus {
  if (!outcome) {
    return {
      description: 'Scan did not complete (API or infrastructure error)',
      reportUrl: null,
      state: 'failed',
    }
  }

  if (outcome.status === 'skipped') {
    return {
      description: 'Scan skipped because dependency manifests did not change',
      reportUrl: null,
      state: 'skipped',
    }
  }

  const { reportUrl } = outcome
  if (outcome.status === 'incomplete') {
    return {
      description: 'Diff incomplete; some artifacts could not be evaluated',
      reportUrl,
      state: 'failed',
    }
  }

  if (!outcome.blocking) {
    return { description: 'No blocking findings', reportUrl, state: 'success' }
  }

  if (outcome.reportOnly || disableBlocking) {
    return {
      description: 'Policy findings detected; this scan is non-blocking',
      reportUrl,
      state: 'success',
    }
  }

  return {
    description: 'Blocking findings detected',
    reportUrl,
    state: 'failed',
  }
}

export async function publishGitLabCommitStatus({
  commitSha,
  description,
  projectId,
  reportUrl,
  sourceBranch,
  state,
  workspaceName,
}: {
  commitSha: string
  description: string
  projectId: string
  reportUrl: string | null
  sourceBranch?: string | undefined
  state: GitLabStatus['state']
  workspaceName?: string | undefined
}): Promise<void> {
  await gitLabApiRequest({
    path: `projects/${encodeURIComponent(projectId)}/statuses/${encodeURIComponent(commitSha)}`,
    method: 'POST',
    body: {
      state,
      context: workspaceName
        ? `socket-security-commit-status:${workspaceName}`
        : 'socket-security-commit-status',
      description,
      ...(sourceBranch ? { ref: sourceBranch } : {}),
      ...(reportUrl ? { target_url: reportUrl } : {}),
    },
  })
}

export async function enableGitLabMergePipelineCheck({
  projectId,
}: {
  projectId: string
}): Promise<void> {
  try {
    await gitLabApiRequest({
      path: `projects/${encodeURIComponent(projectId)}`,
      method: 'PUT',
      body: { only_allow_merge_if_pipeline_succeeds: true },
    })
  } catch (error) {
    const message = errorMessage(error)
    const status = /HTTP \d{3}/u.exec(message)?.[0]
    if (status) {
      throw new Error(
        `GitLab could not enable the merge pipeline check (${status}). Use a valid project access token with api scope and Maintainer access to the target project.`,
      )
    }
    throw error
  }
}

export async function withGitLabCommitStatus(
  context: CiPullRequestContext,
  run: (setOutcome: (outcome: GitLabScanOutcome) => void) => Promise<void>,
  {
    allowBranchStatus = false,
    disableBlocking = false,
    workspaceName,
  }: {
    allowBranchStatus?: boolean | undefined
    disableBlocking?: boolean | undefined
    workspaceName?: string | undefined
  } = {},
): Promise<void> {
  const { environment = process.env } = context
  const statusEnabled = isGitLabCommitStatusEnabled(
    context,
    environment,
    allowBranchStatus,
  )
  const mergeCheckEnabled = isGitLabMergePipelineCheckEnabled(
    context,
    environment,
  )
  const target = getGitLabCommitStatusContext(
    context,
    environment,
    allowBranchStatus,
  )
  let outcome: GitLabScanOutcome | undefined

  try {
    await run(result => {
      outcome = result
    })
  } finally {
    if (statusEnabled && !target?.projectId) {
      console.error(
        'Socket could not publish GitLab commit status: missing CI_PROJECT_ID.',
      )
    }
    if (statusEnabled && !target?.commitSha) {
      console.error(
        'Socket could not publish GitLab commit status: missing CI_COMMIT_SHA.',
      )
    }
    if (mergeCheckEnabled && !target?.targetProjectId) {
      console.error(
        'Socket could not enable the GitLab merge pipeline check: missing CI_MERGE_REQUEST_PROJECT_ID.',
      )
    }
    if (mergeCheckEnabled && target?.targetProjectId) {
      try {
        await enableGitLabMergePipelineCheck({
          projectId: target.targetProjectId,
        })
      } catch (error) {
        console.error(
          'Socket could not enable the GitLab merge pipeline check. This setting requires Maintainer access:',
          errorMessage(error),
        )
      }
    }
    if (statusEnabled && target?.projectId && target.commitSha) {
      const status = statusForOutcome(outcome, disableBlocking)
      try {
        await publishGitLabCommitStatus({
          commitSha: target.commitSha,
          description: status.description,
          projectId: target.projectId,
          reportUrl: status.reportUrl,
          ...(target.sourceBranch ? { sourceBranch: target.sourceBranch } : {}),
          state: status.state,
          workspaceName,
        })
      } catch (error) {
        console.error(
          'Socket could not publish GitLab commit status:',
          errorMessage(error),
        )
      }
    }
  }
}

export async function reportGitLabCommitStatusFailure(
  context: CiPullRequestContext,
  description: string,
  workspaceName?: string,
  allowBranchStatus = false,
): Promise<void> {
  const { environment = process.env } = context
  if (!isGitLabCommitStatusEnabled(context, environment, allowBranchStatus)) {
    return
  }
  const target = getGitLabCommitStatusContext(
    context,
    environment,
    allowBranchStatus,
  )
  if (!target?.projectId || !target.commitSha) {
    console.error(
      'Socket could not publish GitLab commit status: missing CI_PROJECT_ID or CI_COMMIT_SHA.',
    )
    return
  }
  try {
    await publishGitLabCommitStatus({
      commitSha: target.commitSha,
      description,
      projectId: target.projectId,
      reportUrl: null,
      ...(target.sourceBranch ? { sourceBranch: target.sourceBranch } : {}),
      state: 'failed',
      workspaceName,
    })
  } catch (error) {
    console.error(
      'Socket could not publish GitLab commit status:',
      errorMessage(error),
    )
  }
}
