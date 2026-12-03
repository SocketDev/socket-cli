import { describe, expect, it } from 'vitest'

import {
  getGitLabCommitStatusContext,
  isGitLabCommitStatusEnabled,
  isGitLabMergePipelineCheckEnabled,
} from '../../../../../src/commands/ci/gitlab-commit-status-context.mts'

const gitLabMr = {
  baseBranch: 'main',
  baseCommitHash: 'base',
  number: 17,
  provider: 'gitlab' as const,
}

describe('GitLab commit status context', () => {
  it('uses the pipeline project and commit for fork merge requests', () => {
    expect(
      getGitLabCommitStatusContext(gitLabMr, {
        CI_PROJECT_ID: 'pipeline-project-id',
        CI_MERGE_REQUEST_PROJECT_ID: 'target-project-id',
        CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: 'feature',
        CI_MERGE_REQUEST_SOURCE_BRANCH_SHA: 'source-sha',
        CI_COMMIT_SHA: 'merge-result-sha',
      }),
    ).toEqual({
      projectId: 'pipeline-project-id',
      targetProjectId: 'target-project-id',
      commitSha: 'merge-result-sha',
      sourceBranch: 'feature',
    })
  })

  it('uses the merge train commit and omits the source ref', () => {
    expect(
      getGitLabCommitStatusContext(gitLabMr, {
        CI_PROJECT_ID: 'target-project-id',
        CI_MERGE_REQUEST_PROJECT_ID: 'target-project-id',
        CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: 'feature',
        CI_MERGE_REQUEST_SOURCE_BRANCH_SHA: 'source-sha',
        CI_COMMIT_SHA: 'train-sha',
        CI_MERGE_REQUEST_EVENT_TYPE: 'merge_train',
      }),
    ).toEqual({
      projectId: 'target-project-id',
      targetProjectId: 'target-project-id',
      commitSha: 'train-sha',
      sourceBranch: undefined,
    })
  })

  it('keeps the merge-result pipeline commit and omits the source ref', () => {
    expect(
      getGitLabCommitStatusContext(gitLabMr, {
        CI_PROJECT_ID: 'target-project-id',
        CI_MERGE_REQUEST_PROJECT_ID: 'target-project-id',
        CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: 'feature',
        CI_MERGE_REQUEST_SOURCE_BRANCH_SHA: 'source-sha',
        CI_COMMIT_SHA: 'merged-result-sha',
        CI_MERGE_REQUEST_EVENT_TYPE: 'merged_result',
      }),
    ).toEqual({
      projectId: 'target-project-id',
      targetProjectId: 'target-project-id',
      commitSha: 'merged-result-sha',
      sourceBranch: undefined,
    })
  })

  it('returns no status target outside a merge request', () => {
    expect(
      getGitLabCommitStatusContext(
        { ...gitLabMr, number: 0, provider: undefined },
        { CI_COMMIT_SHA: 'sha' },
      ),
    ).toBeUndefined()
  })

  it('requires separate opt-ins for commit status and project settings', () => {
    const environment = {
      SOCKET_CLI_ENABLE_GITLAB_COMMIT_STATUS: 'true',
      SOCKET_CLI_ENABLE_GITLAB_MERGE_PIPELINE_CHECK: '',
    }
    expect(isGitLabCommitStatusEnabled(gitLabMr, environment)).toBe(true)
    expect(isGitLabMergePipelineCheckEnabled(gitLabMr, environment)).toBe(false)
    expect(
      isGitLabMergePipelineCheckEnabled(gitLabMr, {
        ...environment,
        SOCKET_CLI_ENABLE_GITLAB_MERGE_PIPELINE_CHECK: 'true',
      }),
    ).toBe(true)
  })

  it('does not enable either integration for a missing merge request', () => {
    const noMr = { ...gitLabMr, number: 0 }
    const enabled = {
      SOCKET_CLI_ENABLE_GITLAB_COMMIT_STATUS: 'true',
      SOCKET_CLI_ENABLE_GITLAB_MERGE_PIPELINE_CHECK: 'true',
    }
    expect(isGitLabCommitStatusEnabled(noMr, enabled)).toBe(false)
    expect(isGitLabMergePipelineCheckEnabled(noMr, enabled)).toBe(false)
  })
})
