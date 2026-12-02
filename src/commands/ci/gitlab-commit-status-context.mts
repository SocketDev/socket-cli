import { envAsBoolean } from '../../utils/env.mts'

import type { CiPullRequestContext } from './detect-ci-pull-request-context.mts'

export type GitLabCommitStatusContext = {
  projectId: string | undefined
  targetProjectId: string | undefined
  commitSha: string | undefined
  sourceBranch: string | undefined
}

export function isGitLabCommitStatusEnabled(
  context: CiPullRequestContext,
  environment: Record<string, string | undefined>,
): boolean {
  return (
    context.provider === 'gitlab' &&
    context.number > 0 &&
    envAsBoolean(environment['SOCKET_CLI_ENABLE_GITLAB_COMMIT_STATUS'])
  )
}

export function isGitLabMergePipelineCheckEnabled(
  context: CiPullRequestContext,
  environment: Record<string, string | undefined>,
): boolean {
  return (
    context.provider === 'gitlab' &&
    context.number > 0 &&
    envAsBoolean(environment['SOCKET_CLI_ENABLE_GITLAB_MERGE_PIPELINE_CHECK'])
  )
}

export function getGitLabCommitStatusContext(
  context: CiPullRequestContext,
  environment: Record<string, string | undefined>,
): GitLabCommitStatusContext | undefined {
  if (context.provider !== 'gitlab' || context.number <= 0) {
    return undefined
  }
  const mergeTrain =
    environment['CI_MERGE_REQUEST_EVENT_TYPE'] === 'merge_train'
  return {
    commitSha: environment['CI_COMMIT_SHA'],
    projectId: environment['CI_PROJECT_ID'],
    targetProjectId: environment['CI_MERGE_REQUEST_PROJECT_ID'],
    sourceBranch:
      mergeTrain ||
      environment['CI_MERGE_REQUEST_EVENT_TYPE'] === 'merged_result'
        ? undefined
        : environment['CI_MERGE_REQUEST_SOURCE_BRANCH_NAME'],
  }
}
