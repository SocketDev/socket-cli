import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  GITLAB_OVERVIEW_NOTE_MARKER,
  GITLAB_SECURITY_NOTE_MARKER,
  publishGitLabMergeRequestNotes,
} from '../../../../../src/commands/ci/publish-gitlab-mr-notes.mts'
import { fetchRenderedPullRequestComments } from '../../../../../src/commands/ci/publish-pr-comments.mts'
import { apiFetch } from '../../../../../src/utils/api.mts'

vi.mock('../../../../../src/utils/api.mts', () => ({
  apiFetch: vi.fn(),
}))

vi.mock('../../../../../src/commands/ci/publish-pr-comments.mts', () => ({
  fetchRenderedPullRequestComments: vi.fn(),
}))

const options = {
  diffScanId: 'diff-id',
  disableOverview: false,
  disableSecurity: false,
  orgSlug: 'example',
  mergeRequestIid: 42,
  projectId: 'target/42',
  projectUrl: 'https://gitlab.example.test/target/project',
  serverUrl: 'https://gitlab.example.test',
}

function response(data: unknown, nextPage?: string): Response {
  return {
    ok: true,
    status: 200,
    headers: new Headers(nextPage ? { 'x-next-page': nextPage } : {}),
    json: async () => data,
    text: async () => '',
  } as Response
}

describe('publishGitLabMergeRequestNotes', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubEnv('CI_SERVER_URL', options.serverUrl)
    vi.stubEnv('CI_API_V4_URL', `${options.serverUrl}/api/v4`)
    vi.stubEnv('SOCKET_CLI_GITLAB_TOKEN', 'glpat-example')
    vi.stubEnv('GITLAB_TOKEN', '')
    vi.stubEnv('CI_JOB_TOKEN', '')
    vi.mocked(fetchRenderedPullRequestComments).mockResolvedValue({
      overview: 'Overview',
      alerts: 'Findings',
    })
    vi.mocked(apiFetch)
      .mockResolvedValueOnce(response({ id: 5 }))
      .mockResolvedValueOnce(response([]))
      .mockResolvedValueOnce(response([]))
      .mockResolvedValueOnce(response([]))
      .mockResolvedValueOnce(response([]))
  })

  it.each([
    { serverUrl: 'https://other.example' },
    { projectUrl: 'https://gitlab.example.test/project?source=elsewhere' },
  ])(
    'rejects inconsistent project or server URLs before any API call',
    async override => {
      await expect(
        publishGitLabMergeRequestNotes({ ...options, ...override }),
      ).rejects.toThrow('same origin')
      expect(apiFetch).not.toHaveBeenCalled()
    },
  )

  it('leaves matching notes alone when their content already matches', async () => {
    vi.mocked(apiFetch)
      .mockReset()
      .mockResolvedValueOnce(response({ id: 5 }))
      .mockResolvedValueOnce(
        response([
          {
            id: 1,
            author: { id: 5 },
            body: GITLAB_OVERVIEW_NOTE_MARKER + '\nOverview',
          },
          {
            id: 2,
            author: { id: 5 },
            body: GITLAB_SECURITY_NOTE_MARKER + '\nFindings',
          },
        ]),
      )
    await publishGitLabMergeRequestNotes(options)
    expect(apiFetch).toHaveBeenCalledTimes(2)
  })

  it('fetches GitLab rendered comments and creates two notes in the target project', async () => {
    await publishGitLabMergeRequestNotes(options)
    expect(fetchRenderedPullRequestComments).toHaveBeenCalledWith({
      diffScanId: 'diff-id',
      orgSlug: 'example',
      platform: 'gitlab',
      includeIgnoreCommands: true,
      pullRequestUrl:
        'https://gitlab.example.test/target/project/-/merge_requests/42',
    })
    expect(apiFetch).toHaveBeenCalledTimes(4)
    const firstListUrl = new URL(vi.mocked(apiFetch).mock.calls[1]![0])
    expect(firstListUrl.pathname).toBe(
      '/api/v4/projects/target%2F42/merge_requests/42/notes',
    )
    expect(vi.mocked(apiFetch).mock.calls[0]![1]?.headers).toMatchObject({
      'PRIVATE-TOKEN': 'glpat-example',
    })
    expect(vi.mocked(apiFetch).mock.calls[0]![1]).toMatchObject({
      rejectRedirects: true,
    })
    expect(vi.mocked(apiFetch).mock.calls[2]![1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({
        body: `${GITLAB_OVERVIEW_NOTE_MARKER}\nOverview`,
      }),
    })
    expect(vi.mocked(apiFetch).mock.calls[3]![1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({
        body: `${GITLAB_SECURITY_NOTE_MARKER}\nFindings`,
      }),
    })
  })

  it('updates matching notes and clears notes when rendered output is empty', async () => {
    vi.mocked(fetchRenderedPullRequestComments).mockResolvedValue({
      overview: '',
      alerts: '',
    })
    vi.mocked(apiFetch)
      .mockReset()
      .mockResolvedValueOnce(response({ id: 5 }))
      .mockResolvedValueOnce(
        response([
          {
            id: 7,
            body: `${GITLAB_OVERVIEW_NOTE_MARKER}\nOld`,
            author: { id: 5 },
          },
          {
            id: 8,
            body: `${GITLAB_SECURITY_NOTE_MARKER}\nOld`,
            author: { id: 5 },
          },
        ]),
      )
      .mockResolvedValueOnce(response(undefined))
      .mockResolvedValueOnce(response(undefined))
    await publishGitLabMergeRequestNotes(options)
    expect(new URL(vi.mocked(apiFetch).mock.calls[2]![0]).pathname).toMatch(
      /notes\/7$/u,
    )
    expect(vi.mocked(apiFetch).mock.calls[2]![1]).toMatchObject({
      method: 'PUT',
      body: JSON.stringify({ body: GITLAB_OVERVIEW_NOTE_MARKER }),
    })
    expect(new URL(vi.mocked(apiFetch).mock.calls[3]![0]).pathname).toMatch(
      /notes\/8$/u,
    )
    expect(vi.mocked(apiFetch).mock.calls[3]![1]).toMatchObject({
      method: 'PUT',
      body: JSON.stringify({ body: GITLAB_SECURITY_NOTE_MARKER }),
    })
  })

  it('clears only the security note for the selected workspace', async () => {
    vi.mocked(fetchRenderedPullRequestComments).mockResolvedValue({
      overview: '',
      alerts: '',
    })
    const marker = '<!-- socket-security-comment-actions workspace=617069 -->'
    vi.mocked(apiFetch)
      .mockReset()
      .mockResolvedValueOnce(response({ id: 5 }))
      .mockResolvedValueOnce(
        response([
          { id: 3, body: GITLAB_SECURITY_NOTE_MARKER, author: { id: 5 } },
          { id: 4, body: marker + '\nOld', author: { id: 5 } },
        ]),
      )
      .mockResolvedValueOnce(response(undefined))
    await publishGitLabMergeRequestNotes({ ...options, workspaceName: 'api' })
    expect(apiFetch).toHaveBeenCalledTimes(3)
    const [url, init] = vi.mocked(apiFetch).mock.calls[2]!
    expect(new URL(url).pathname).toMatch(/notes\/4$/u)
    expect(init).toMatchObject({
      method: 'PUT',
      body: JSON.stringify({ body: marker }),
    })
  })

  it('does not create empty notes when no previous notes exist', async () => {
    vi.mocked(fetchRenderedPullRequestComments).mockResolvedValue({
      overview: '',
      alerts: '',
    })
    await publishGitLabMergeRequestNotes(options)
    expect(
      vi
        .mocked(apiFetch)
        .mock.calls.every(([, init]) => init?.method === 'GET'),
    ).toBe(true)
  })

  it('rejects CI job tokens because GitLab does not allow them to write merge request notes', async () => {
    vi.stubEnv('SOCKET_CLI_GITLAB_TOKEN', '')
    vi.stubEnv('CI_JOB_TOKEN', 'job-token')
    await expect(publishGitLabMergeRequestNotes(options)).rejects.toThrow(
      'CI_JOB_TOKEN cannot write merge request notes',
    )
    expect(apiFetch).not.toHaveBeenCalled()
  })

  it('suppresses either note independently and skips all work when both are disabled', async () => {
    await publishGitLabMergeRequestNotes({ ...options, disableOverview: true })
    expect(apiFetch).toHaveBeenCalledTimes(3)
    vi.mocked(apiFetch).mockClear()
    vi.mocked(fetchRenderedPullRequestComments).mockClear()
    await publishGitLabMergeRequestNotes({
      ...options,
      disableOverview: true,
      disableSecurity: true,
    })
    expect(apiFetch).not.toHaveBeenCalled()
    expect(fetchRenderedPullRequestComments).not.toHaveBeenCalled()
  })

  it.each([
    ['CI_SERVER_URL', 'http://gitlab.example.test', 'must use HTTPS'],
    [
      'CI_SERVER_URL',
      'https://user@gitlab.example.test',
      'must not contain credentials',
    ],
    ['CI_API_V4_URL', 'http://gitlab.example.test/api/v4', 'must use HTTPS'],
    [
      'CI_API_V4_URL',
      'https://gitlab.example.test/api/v4?project=2',
      'must not contain credentials',
    ],
  ])(
    'rejects unsafe %s value %s before sending credentials',
    async (key, url, reason) => {
      vi.stubEnv(key, url)
      await expect(publishGitLabMergeRequestNotes(options)).rejects.toThrow(
        reason,
      )
      expect(apiFetch).not.toHaveBeenCalled()
    },
  )

  it('rejects an API origin that differs from the GitLab server', async () => {
    vi.stubEnv('CI_API_V4_URL', 'https://other.example/api/v4')
    await expect(publishGitLabMergeRequestNotes(options)).rejects.toThrow(
      'GitLab API URL must use the same origin as CI_SERVER_URL',
    )
  })

  it('reports permission errors with actionable guidance without including response bodies', async () => {
    const forbidden = response({ message: 'sensitive server detail' })
    Object.assign(forbidden, { ok: false, status: 403 })
    vi.mocked(apiFetch).mockReset().mockResolvedValueOnce(forbidden)
    const error = await publishGitLabMergeRequestNotes(options).then(
      () => undefined,
      reason => reason as Error,
    )
    expect(error?.message).toContain(
      'Use a project access token with api scope and Developer access',
    )
    expect(error?.message).not.toContain('sensitive server detail')
  })

  it('does not update a matching marker authored by a different GitLab user', async () => {
    vi.mocked(apiFetch)
      .mockReset()
      .mockResolvedValueOnce(response({ id: 5 }))
      .mockResolvedValueOnce(
        response([
          {
            id: 7,
            body: `${GITLAB_OVERVIEW_NOTE_MARKER}\nOld`,
            author: { id: 2 },
          },
        ]),
      )
      .mockResolvedValueOnce(response([]))
      .mockResolvedValueOnce(response([]))
    await publishGitLabMergeRequestNotes({ ...options, disableSecurity: true })
    expect(vi.mocked(apiFetch).mock.calls[2]![1]).toMatchObject({
      method: 'POST',
    })
  })

  it('follows notes pagination before creating a note', async () => {
    vi.mocked(apiFetch)
      .mockReset()
      .mockResolvedValueOnce(response({ id: 5 }))
      .mockResolvedValueOnce(response([], '2'))
      .mockResolvedValueOnce(response([]))
      .mockResolvedValueOnce(response([]))
    await publishGitLabMergeRequestNotes({ ...options, disableSecurity: true })
    expect(
      new URL(vi.mocked(apiFetch).mock.calls[2]![0]).searchParams.get('page'),
    ).toBe('2')
    expect(vi.mocked(apiFetch).mock.calls[3]![1]).toMatchObject({
      method: 'POST',
    })
  })
})
