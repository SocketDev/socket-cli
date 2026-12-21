import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  enableGitLabMergePipelineCheck,
  publishGitLabCommitStatus,
  reportGitLabCommitStatusFailure,
  withGitLabCommitStatus,
} from '../../../../../src/commands/ci/publish-gitlab-commit-status.mts'
import { UNKNOWN_ERROR } from '../../../../../src/constants.mts'
import { gitLabApiRequest } from '../../../../../src/utils/gitlab.mts'

vi.mock('../../../../../src/utils/gitlab.mts', () => ({
  gitLabApiRequest: vi.fn(),
}))

describe('GitLab commit status publication', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(gitLabApiRequest).mockResolvedValue({ data: {} })
  })

  afterEach(() => vi.unstubAllEnvs())

  it('publishes the scan failure before a diff verdict is available', async () => {
    vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_COMMIT_STATUS', 'true')
    vi.stubEnv('CI_PROJECT_ID', 'pipeline-project')
    vi.stubEnv('CI_COMMIT_SHA', 'pipeline-sha')
    const context = {
      provider: 'gitlab',
      number: 17,
      baseBranch: 'main',
      baseCommitHash: 'base',
    } as const
    await reportGitLabCommitStatusFailure(context, 'Baseline unavailable')
    expect(gitLabApiRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        path: 'projects/pipeline-project/statuses/pipeline-sha',
        body: expect.objectContaining({
          state: 'failed',
          description: 'Baseline unavailable',
        }),
      }),
    )
  })

  it('publishes workspace failures and verdicts under separate status names', async () => {
    vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_COMMIT_STATUS', 'true')
    vi.stubEnv('CI_PROJECT_ID', 'pipeline-project')
    vi.stubEnv('CI_COMMIT_SHA', 'pipeline-sha')
    const context = {
      provider: 'gitlab',
      number: 17,
      baseBranch: 'main',
      baseCommitHash: 'base',
    } as const

    await reportGitLabCommitStatusFailure(
      context,
      'Baseline unavailable',
      'api',
    )
    await withGitLabCommitStatus(
      context,
      async setOutcome => {
        setOutcome({ status: 'complete', blocking: false, reportUrl: null })
      },
      { workspaceName: 'web' },
    )

    expect(gitLabApiRequest).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        body: expect.objectContaining({
          context: 'socket-security-commit-status:api',
          state: 'failed',
        }),
      }),
    )
    expect(gitLabApiRequest).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        body: expect.objectContaining({
          context: 'socket-security-commit-status:web',
          state: 'success',
        }),
      }),
    )
  })

  it('explains the required access when GitLab rejects a merge check change', async () => {
    vi.mocked(gitLabApiRequest).mockRejectedValue(
      new Error('HTTP 403 Forbidden'),
    )
    await expect(
      enableGitLabMergePipelineCheck({ projectId: 'target' }),
    ).rejects.toThrow(/HTTP 403.*Maintainer/)
  })

  it('preserves transport errors when enabling a merge check', async () => {
    const error = new Error('Connection closed')
    vi.mocked(gitLabApiRequest).mockRejectedValue(error)
    await expect(
      enableGitLabMergePipelineCheck({ projectId: 'target' }),
    ).rejects.toBe(error)
  })

  it('reports missing pipeline metadata without attempting a status update', async () => {
    vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_COMMIT_STATUS', 'true')
    vi.stubEnv('CI_PROJECT_ID', '')
    vi.stubEnv('CI_COMMIT_SHA', '')
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await reportGitLabCommitStatusFailure(
        { provider: 'gitlab', number: 17 },
        'No baseline',
      )
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining('missing CI_PROJECT_ID or CI_COMMIT_SHA'),
      )
      expect(gitLabApiRequest).not.toHaveBeenCalled()
    } finally {
      log.mockRestore()
    }
  })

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

  it('reports findings as non-blocking when CLI blocking is disabled', async () => {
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
          status: 'complete',
          blocking: true,
          reportUrl: 'https://dashboard.test/diff/1',
        })
      },
      { disableBlocking: true },
    )
    expect(gitLabApiRequest).toHaveBeenCalledExactlyOnceWith({
      path: 'projects/pipeline-project/statuses/pipeline-sha',
      method: 'POST',
      body: expect.objectContaining({
        state: 'success',
        description: 'Policy findings detected; this scan is non-blocking',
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
          status: 'incomplete',
          reportUrl: 'https://dashboard.test/diff/incomplete',
        })
      },
      { disableBlocking: true },
    )
    expect(gitLabApiRequest).toHaveBeenCalledExactlyOnceWith({
      path: 'projects/pipeline-project/statuses/pipeline-sha',
      method: 'POST',
      body: expect.objectContaining({
        state: 'failed',
        description: 'Diff incomplete; some artifacts could not be evaluated',
        target_url: 'https://dashboard.test/diff/incomplete',
      }),
    })
  })

  it.each([
    [true, 'success', 'Policy findings detected; this scan is non-blocking'],
    [false, 'failed', 'Blocking findings detected'],
  ])(
    'publishes a full scan with blocking findings as %s (%s)',
    async (reportOnly, state, description) => {
      vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_COMMIT_STATUS', 'true')
      vi.stubEnv('CI_PROJECT_ID', 'pipeline-project')
      vi.stubEnv('CI_COMMIT_SHA', 'pipeline-sha')

      await withGitLabCommitStatus(
        { number: 42, provider: 'gitlab' },
        async setOutcome => {
          setOutcome({
            status: 'complete',
            blocking: true,
            reportOnly,
            reportUrl: 'https://dashboard.test/sbom/1',
          })
        },
      )

      expect(gitLabApiRequest).toHaveBeenCalledExactlyOnceWith({
        path: 'projects/pipeline-project/statuses/pipeline-sha',
        method: 'POST',
        body: expect.objectContaining({
          state,
          description,
          target_url: 'https://dashboard.test/sbom/1',
        }),
      })
    },
  )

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

  it('still reports the verdict when the project refuses the merge check setting', async () => {
    vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_COMMIT_STATUS', 'true')
    vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_MERGE_PIPELINE_CHECK', 'true')
    vi.stubEnv('CI_MERGE_REQUEST_PROJECT_ID', 'target')
    vi.stubEnv('CI_PROJECT_ID', 'pipeline')
    vi.stubEnv('CI_COMMIT_SHA', 'sha')
    vi.mocked(gitLabApiRequest).mockRejectedValueOnce(new Error('HTTP 403'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await withGitLabCommitStatus(
        {
          provider: 'gitlab',
          number: 2,
          baseBranch: 'main',
          baseCommitHash: 'base',
        },
        async setOutcome => {
          setOutcome({ status: 'complete', blocking: false, reportUrl: null })
        },
      )
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('requires Maintainer access'),
        expect.stringContaining('403'),
      )
      expect(gitLabApiRequest).toHaveBeenLastCalledWith(
        expect.objectContaining({
          path: 'projects/pipeline/statuses/sha',
          body: expect.objectContaining({ state: 'success' }),
        }),
      )
    } finally {
      error.mockRestore()
    }
  })

  it.each([
    ['a branch without the report-only opt-in', 'main', false],
    ['a tag with the report-only opt-in', undefined, true],
  ] as const)(
    'does not publish on %s',
    async (_name, branch, allowBranchStatus) => {
      vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_COMMIT_STATUS', 'true')
      vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_MERGE_PIPELINE_CHECK', 'true')
      vi.stubEnv('CI_COMMIT_BRANCH', branch)
      vi.stubEnv('CI_PROJECT_ID', 'pipeline-project')
      vi.stubEnv('CI_COMMIT_SHA', 'pipeline-sha')
      await withGitLabCommitStatus(
        { number: 0, provider: undefined },
        async () => {},
        { allowBranchStatus },
      )
      expect(gitLabApiRequest).not.toHaveBeenCalled()
    },
  )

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

  it('identifies the missing GitLab metadata for each enabled operation', async () => {
    vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_COMMIT_STATUS', 'true')
    vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_MERGE_PIPELINE_CHECK', 'true')
    for (const key of [
      'CI_PROJECT_ID',
      'CI_COMMIT_SHA',
      'CI_MERGE_REQUEST_PROJECT_ID',
    ]) {
      vi.stubEnv(key, undefined)
    }
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await withGitLabCommitStatus(
        {
          provider: 'gitlab',
          number: 17,
          baseBranch: 'main',
          baseCommitHash: 'base',
        },
        async () => {},
      )
      for (const key of [
        'CI_PROJECT_ID',
        'CI_COMMIT_SHA',
        'CI_MERGE_REQUEST_PROJECT_ID',
      ]) {
        expect(error).toHaveBeenCalledWith(
          expect.stringContaining('missing ' + key),
        )
      }
      expect(gitLabApiRequest).not.toHaveBeenCalled()
    } finally {
      error.mockRestore()
    }
  })

  it('preserves the original scan failure when GitLab status reporting is unavailable', async () => {
    vi.stubEnv('SOCKET_CLI_ENABLE_GITLAB_COMMIT_STATUS', 'true')
    vi.stubEnv('CI_PROJECT_ID', 'project')
    vi.stubEnv('CI_COMMIT_SHA', 'sha')
    vi.mocked(gitLabApiRequest).mockRejectedValueOnce(
      new Error('GitLab offline'),
    )
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await reportGitLabCommitStatusFailure(
        {
          provider: 'gitlab',
          number: 17,
          baseBranch: 'main',
          baseCommitHash: 'base',
        },
        'scan failed',
      )
      expect(error).toHaveBeenCalledWith(
        'Socket could not publish GitLab commit status:',
        'GitLab offline',
      )
    } finally {
      error.mockRestore()
    }
  })
})
