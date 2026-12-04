import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  enableGitLabMergePipelineCheck,
  publishGitLabCommitStatus,
  withGitLabCommitStatus,
} from './publish-gitlab-commit-status.mts'
import { UNKNOWN_ERROR } from '../../constants.mts'
import { gitLabApiRequest } from '../../utils/gitlab.mts'

vi.mock('../../utils/gitlab.mts', () => ({
  gitLabApiRequest: vi.fn(),
}))

describe('GitLab commit status publication', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(gitLabApiRequest).mockResolvedValue({ data: {} })
  })

  afterEach(() => vi.unstubAllEnvs())

  it('publishes a passing status with the report link', async () => {
    await publishGitLabCommitStatus({
      commitSha: 'commit-sha',
      description: 'No blocking findings',
      projectId: 'pipeline/project',
      reportUrl: 'https://dashboard.socket.dev/diff/123',
      sourceBranch: 'feature',
      state: 'success',
    })
    expect(gitLabApiRequest).toHaveBeenCalledWith({
      path: 'projects/pipeline%2Fproject/statuses/commit-sha',
      method: 'POST',
      body: {
        state: 'success',
        context: 'socket-security-commit-status',
        description: 'No blocking findings',
        ref: 'feature',
        target_url: 'https://dashboard.socket.dev/diff/123',
      },
    })
  })

  it('publishes findings and infrastructure failures as failed with different descriptions', async () => {
    await publishGitLabCommitStatus({
      commitSha: 'commit-sha',
      description: 'Blocking findings detected',
      projectId: '17',
      reportUrl: null,
      state: 'failed',
    })
    expect(gitLabApiRequest).toHaveBeenLastCalledWith({
      path: 'projects/17/statuses/commit-sha',
      method: 'POST',
      body: {
        state: 'failed',
        context: 'socket-security-commit-status',
        description: 'Blocking findings detected',
      },
    })

    await publishGitLabCommitStatus({
      commitSha: 'commit-sha',
      description: 'Scan did not complete (API or infrastructure error)',
      projectId: '17',
      reportUrl: null,
      state: 'failed',
    })
    expect(gitLabApiRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          description: 'Scan did not complete (API or infrastructure error)',
        }),
      }),
    )
  })

  it('preserves authorization errors for the caller to report', async () => {
    vi.mocked(gitLabApiRequest).mockRejectedValueOnce(
      new Error('GitLab could not authorize API access (HTTP 403)'),
    )
    await expect(
      publishGitLabCommitStatus({
        commitSha: 'commit-sha',
        description: 'No blocking findings',
        projectId: '17',
        reportUrl: null,
        state: 'success',
      }),
    ).rejects.toThrow('HTTP 403')
  })

  it('enables the project merge check only when explicitly invoked', async () => {
    await enableGitLabMergePipelineCheck({ projectId: 'target/project' })
    expect(gitLabApiRequest).toHaveBeenCalledWith({
      path: 'projects/target%2Fproject',
      method: 'PUT',
      body: { only_allow_merge_if_pipeline_succeeds: true },
    })
  })

  it('uses the independent typed verdict when CLI blocking is disabled', async () => {
    vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_COMMIT_STATUS', 'true')
    vi.stubEnv('CI_PROJECT_ID', 'pipeline-project')
    vi.stubEnv('CI_COMMIT_SHA', 'pipeline-sha')
    vi.stubEnv('CI_MERGE_REQUEST_PROJECT_ID', 'target-project')
    await withGitLabCommitStatus(
      {
        baseBranch: 'main',
        baseCommitHash: 'base',
        number: 42,
        provider: 'gitlab',
      },
      async setOutcome => {
        setOutcome({
          blocking: true,
          incomplete: false,
          reportUrl: 'https://dashboard.test/diff/1',
        })
      },
    )
    expect(gitLabApiRequest).toHaveBeenCalledWith({
      path: 'projects/pipeline-project/statuses/pipeline-sha',
      method: 'POST',
      body: expect.objectContaining({
        state: 'failed',
        description: 'Blocking findings detected',
        target_url: 'https://dashboard.test/diff/1',
      }),
    })
  })

  it('publishes failure when the scan path returns without a verdict', async () => {
    vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_COMMIT_STATUS', 'true')
    vi.stubEnv('CI_PROJECT_ID', 'pipeline-project')
    vi.stubEnv('CI_COMMIT_SHA', 'pipeline-sha')
    await withGitLabCommitStatus(
      {
        baseBranch: 'main',
        baseCommitHash: 'base',
        number: 42,
        provider: 'gitlab',
      },
      async () => {},
    )
    expect(gitLabApiRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          state: 'failed',
          description: 'Scan did not complete (API or infrastructure error)',
        }),
      }),
    )
  })

  it('never reports an incomplete diff as clean', async () => {
    vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_COMMIT_STATUS', 'true')
    vi.stubEnv('CI_PROJECT_ID', 'pipeline-project')
    vi.stubEnv('CI_COMMIT_SHA', 'pipeline-sha')
    await withGitLabCommitStatus(
      {
        baseBranch: 'main',
        baseCommitHash: 'base',
        number: 42,
        provider: 'gitlab',
      },
      async setOutcome => {
        setOutcome({
          blocking: false,
          incomplete: true,
          reportUrl: 'https://dashboard.test/diff/incomplete',
        })
      },
    )
    expect(gitLabApiRequest).toHaveBeenCalledWith({
      path: 'projects/pipeline-project/statuses/pipeline-sha',
      method: 'POST',
      body: expect.objectContaining({
        state: 'failed',
        description: 'Diff incomplete; some artifacts could not be evaluated',
        target_url: 'https://dashboard.test/diff/incomplete',
      }),
    })
  })

  it('changes the target project setting only with its separate opt-in', async () => {
    vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_MERGE_PIPELINE_CHECK', 'true')
    vi.stubEnv('CI_MERGE_REQUEST_PROJECT_ID', 'target-project')
    await withGitLabCommitStatus(
      {
        baseBranch: 'main',
        baseCommitHash: 'base',
        number: 42,
        provider: 'gitlab',
      },
      async () => {},
    )
    expect(gitLabApiRequest).toHaveBeenCalledTimes(1)
    expect(gitLabApiRequest).toHaveBeenCalledWith({
      path: 'projects/target-project',
      method: 'PUT',
      body: { only_allow_merge_if_pipeline_succeeds: true },
    })
  })

  it('does not publish on a branch pipeline without a merge request', async () => {
    vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_COMMIT_STATUS', 'true')
    vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_MERGE_PIPELINE_CHECK', 'true')
    await withGitLabCommitStatus(
      {
        baseBranch: undefined,
        baseCommitHash: undefined,
        number: 0,
        provider: undefined,
      },
      async () => {},
    )
    expect(gitLabApiRequest).not.toHaveBeenCalled()
  })

  it.each([
    [
      'GitLab could not authorize API access (HTTP 403)',
      'GitLab could not authorize API access (HTTP 403)',
    ],
    ['', UNKNOWN_ERROR],
  ])(
    'reports status API failure %j without throwing into scan handling',
    async (message, expected) => {
      vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_COMMIT_STATUS', 'true')
      vi.stubEnv('CI_PROJECT_ID', 'pipeline-project')
      vi.stubEnv('CI_COMMIT_SHA', 'pipeline-sha')
      vi.mocked(gitLabApiRequest).mockRejectedValueOnce(new Error(message))
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      await expect(
        withGitLabCommitStatus(
          {
            baseBranch: 'main',
            baseCommitHash: 'base',
            number: 42,
            provider: 'gitlab',
          },
          async () => {},
        ),
      ).resolves.toBeUndefined()
      expect(errorSpy).toHaveBeenCalledWith(
        'Socket could not publish GitLab commit status:',
        expected,
      )
      errorSpy.mockRestore()
    },
  )
})
