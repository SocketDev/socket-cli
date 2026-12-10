import { afterEach, describe, expect, it, vi } from 'vitest'

import { dispatchScanNotifications } from '../../../../../../src/commands/scan/notifications/dispatch.mts'
import {
  isJiraEnabled,
  sendJiraTaskNotification,
} from '../../../../../../src/commands/scan/notifications/jira.mts'
import { apiFetch } from '../../../../../../src/utils/api.mts'
import { logger } from '../../../../../../src/utils/logger.mts'

import type { NotificationReport } from '../../../../../../src/commands/scan/notifications/report.mts'

vi.mock('../../../../../../src/utils/api.mts', () => ({ apiFetch: vi.fn() }))

function jiraResponse(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function queueJiraResponses(...responses: Response[]): void {
  for (const response of responses) {
    vi.mocked(apiFetch).mockResolvedValueOnce(response)
  }
}

const report: NotificationReport = {
  kind: 'diff',
  diffScanId: 'diff-42',
  scanId: 'scan-42',
  repository: 'example/service',
  branch: 'feature/fix',
  pullRequest: 42,
  commitSha: '1234567890abcdef',
  scanUrl: 'https://socket.dev/dashboard/org/example/diff/base/scan-42',
  decision: 'fail',
  summary: '1 finding (1 blocking, 0 warning)',
  findings: [
    {
      packageName: 'left-pad',
      ecosystem: 'npm',
      version: '1.0.0',
      alertType: 'cve',
      severity: 'high',
      action: 'error',
      advisoryId: 'GHSA-1234',
      purl: 'pkg:npm/left-pad@1.0.0',
      url: 'https://socket.dev/npm/package/left-pad/overview/1.0.0',
      introducedBy: [['direct', 'package.json']],
      manifests: 'package.json',
    },
  ],
}

function configureJira(): void {
  vi.stubEnv('SOCKET_JIRA_ENABLED', 'true')
  vi.stubEnv(
    'SOCKET_JIRA_CONFIG_JSON',
    JSON.stringify({
      url: 'https://example.atlassian.net',
      email: 'bot@example.com',
      api_token: 'jira-secret-token',
      project: 'SEC',
    }),
  )
  vi.stubEnv('SOCKET_SLACK_CONFIG_JSON', '')
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('Jira scan notifications', () => {
  it.each(['', '{', '[]', '{"url":"https://example.invalid"}'])(
    'does not send requests with incomplete Jira configuration %s',
    async raw => {
      configureJira()
      vi.stubEnv('SOCKET_JIRA_CONFIG_JSON', raw)

      await sendJiraTaskNotification(report)

      expect(apiFetch).not.toHaveBeenCalled()
    },
  )

  it.each([
    { label: 'invalid JSON', response: () => new Response('{') },
    { label: 'no issue list', response: () => jiraResponse(200, {}) },
  ])(
    'does not create a duplicate task when lookup returns $label',
    async ({ response }) => {
      configureJira()
      queueJiraResponses(response())

      await sendJiraTaskNotification(report)

      expect(apiFetch).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining('/search/jql'),
        expect.objectContaining({ method: 'GET' }),
      )
    },
  )

  it.each(['jira.example', 'http://jira.example', 'https://user@jira.example'])(
    'rejects unsafe or invalid Jira URLs (%s)',
    async url => {
      configureJira()
      vi.stubEnv(
        'SOCKET_JIRA_CONFIG_JSON',
        JSON.stringify({
          url,
          email: 'bot@example.com',
          api_token: 'secret',
          project: 'SEC',
        }),
      )
      await sendJiraTaskNotification(report)
      expect(apiFetch).not.toHaveBeenCalled()
    },
  )

  it('keeps manifest evidence when the finding has an invalid link', async () => {
    configureJira()
    queueJiraResponses(
      jiraResponse(200, { issues: [] }),
      jiraResponse(201, { key: 'SEC-42' }),
    )
    await sendJiraTaskNotification({
      ...report,
      findings: [
        {
          ...report.findings[0]!,
          url: 'broken url',
          manifests: '',
          introducedBy: [['direct', 'other/package.json']],
        },
      ],
    })
    const fields = JSON.parse(
      String(vi.mocked(apiFetch).mock.calls[1]![1].body),
    ).fields
    const table = JSON.stringify(fields.description.content.at(-1))
    expect(table).toContain('other/package.json')
    expect(table).not.toContain('broken url')
  })

  it('reports a created task even when Jira sends no issue key', async () => {
    configureJira()
    const info = vi.spyOn(logger, 'info')
    try {
      queueJiraResponses(
        jiraResponse(200, { issues: [] }),
        new Response(null, { status: 201 }),
      )
      await sendJiraTaskNotification(report)
      expect(info).toHaveBeenCalledWith('Jira task created.')
    } finally {
      info.mockRestore()
    }
  })

  it('warns when the connection fails during task creation', async () => {
    configureJira()
    const warn = vi.spyOn(logger, 'warn')
    try {
      queueJiraResponses(jiraResponse(200, { issues: [] }))
      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('connection closed'))
      await sendJiraTaskNotification(report)
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('Jira task delivery failed'),
      )
    } finally {
      warn.mockRestore()
    }
  })

  it('leaves a failed creation nonblocking', async () => {
    configureJira()
    queueJiraResponses(jiraResponse(200, { issues: [] }), jiraResponse(503))

    await expect(sendJiraTaskNotification(report)).resolves.toBeUndefined()
    expect(apiFetch).toHaveBeenCalledTimes(2)
  })

  it('creates one authenticated Task with the Python CLI summary and ADF alert table', async () => {
    configureJira()
    queueJiraResponses(
      jiraResponse(200, { issues: [] }),
      jiraResponse(201, { key: 'SEC-42' }),
    )

    await sendJiraTaskNotification(report)

    expect(apiFetch).toHaveBeenCalledTimes(2)
    const [searchUrl, searchOptions] = vi.mocked(apiFetch).mock.calls[0]!
    const parsedSearchUrl = new URL(searchUrl)
    expect(parsedSearchUrl.pathname).toBe('/rest/api/3/search/jql')
    expect(parsedSearchUrl.searchParams.get('jql')).toContain('project = "SEC"')
    expect(searchOptions.rejectRedirects).toBe(true)
    expect(searchOptions.timeout).toBeGreaterThan(0)
    expect(
      (searchOptions.headers as Record<string, string>)['authorization'],
    ).toBe(
      `Basic ${Buffer.from('bot@example.com:jira-secret-token').toString('base64')}`,
    )

    const [issueUrl, issueOptions] = vi.mocked(apiFetch).mock.calls[1]!
    expect(new URL(issueUrl).pathname).toBe('/rest/api/3/issue')
    expect(issueUrl).not.toContain('jira-secret-token')
    const fields = JSON.parse(String(issueOptions.body)).fields
    expect(fields).toMatchObject({
      project: { key: 'SEC' },
      issuetype: { name: 'Task' },
      summary:
        'Security Issues found in Socket Security results for PR 42 - 12345678',
      labels: [expect.stringMatching(/^socket-cli-[a-f0-9]{32}$/u)],
    })
    expect(fields.description.content[1].content[0]).toMatchObject({
      text: 'View Socket Security scan results',
      marks: [
        {
          type: 'link',
          attrs: {
            href: 'https://socket.dev/dashboard/org/example/diff/base/scan-42',
          },
        },
      ],
    })
    expect(fields.description.content[2].content).toHaveLength(2)
    expect(JSON.stringify(fields.description.content[2].content[1])).toContain(
      'GHSA-1234',
    )
  })

  it('updates the existing task on a rerun instead of creating a duplicate', async () => {
    configureJira()
    queueJiraResponses(
      jiraResponse(200, { issues: [{ key: 'SEC-42' }] }),
      jiraResponse(204),
    )

    await sendJiraTaskNotification(report)

    expect(apiFetch).toHaveBeenCalledTimes(2)
    const [url, options] = vi.mocked(apiFetch).mock.calls[1]!
    expect(new URL(url).pathname).toBe('/rest/api/3/issue/SEC-42')
    expect(options.method).toBe('PUT')
    const request = JSON.parse(String(options.body))
    expect(request.fields).not.toHaveProperty('issuetype')
    expect(request.fields).not.toHaveProperty('labels')
    expect(request.update.labels).toEqual([
      { add: expect.stringMatching(/^socket-cli-[a-f0-9]{32}$/u) },
    ])
  })

  it('uses a stable branch key when a commit SHA is unavailable', async () => {
    configureJira()
    vi.stubEnv('GITHUB_SHA', '')
    vi.stubEnv('CI_COMMIT_SHA', '')
    vi.stubEnv('BUILDKITE_COMMIT', '')
    vi.stubEnv('BITBUCKET_COMMIT', '')
    vi.stubEnv('CIRCLE_SHA1', '')
    vi.stubEnv('TRAVIS_COMMIT', '')
    queueJiraResponses(
      jiraResponse(200, { issues: [] }),
      jiraResponse(201, { key: 'SEC-42' }),
      jiraResponse(200, { issues: [] }),
      jiraResponse(201, { key: 'SEC-43' }),
    )
    const reportWithoutSha = { ...report, commitSha: undefined }

    await sendJiraTaskNotification({ ...reportWithoutSha, scanId: 'scan-1' })
    await sendJiraTaskNotification({ ...reportWithoutSha, scanId: 'scan-2' })

    const firstCreate = vi.mocked(apiFetch).mock.calls[1]![1]
    const secondCreate = vi.mocked(apiFetch).mock.calls[3]![1]
    const firstLabel = JSON.parse(String(firstCreate.body)).fields.labels[0]
    const secondLabel = JSON.parse(String(secondCreate.body)).fields.labels[0]
    expect(secondLabel).toBe(firstLabel)
  })

  it('omits empty ADF text nodes and newline-only paragraphs', async () => {
    configureJira()
    queueJiraResponses(
      jiraResponse(200, { issues: [] }),
      jiraResponse(201, { key: 'SEC-42' }),
    )
    const emptyFinding = {
      ...report.findings[0]!,
      introducedBy: [],
      manifests: '',
    }

    await sendJiraTaskNotification({
      ...report,
      scanUrl: undefined,
      findings: [emptyFinding],
    })

    const requestBody = JSON.parse(
      String(vi.mocked(apiFetch).mock.calls[1]![1].body),
    )
    const textNodes: Array<{ text: string }> = []
    const visit = (value: unknown): void => {
      if (!value || typeof value !== 'object') {
        return
      }
      if ('type' in value && value.type === 'text' && 'text' in value) {
        textNodes.push(value as { text: string })
      }
      if (Array.isArray(value)) {
        value.forEach(visit)
      } else {
        Object.values(value).forEach(visit)
      }
    }
    visit(requestBody.fields.description)
    expect(textNodes.every(node => node.text.trim().length > 0)).toBe(true)
    expect(textNodes.some(node => node.text === '\n')).toBe(false)
  })

  it('skips task creation if lookup fails and keeps secrets out of warnings', async () => {
    configureJira()
    vi.mocked(apiFetch).mockResolvedValueOnce(jiraResponse(503))

    await expect(sendJiraTaskNotification(report)).resolves.toBeUndefined()

    expect(apiFetch).toHaveBeenCalledOnce()
    expect(String(vi.mocked(apiFetch).mock.calls[0]?.[0])).not.toContain(
      'jira-secret-token',
    )
  })

  it('does not make a Jira request when there are no findings', async () => {
    configureJira()
    await sendJiraTaskNotification({ ...report, findings: [] })

    expect(apiFetch).not.toHaveBeenCalled()
  })

  it('dispatches Jira with Jira enabled even when Slack is not configured', async () => {
    configureJira()
    queueJiraResponses(
      jiraResponse(200, { issues: [] }),
      jiraResponse(201, { key: 'SEC-42' }),
    )

    expect(isJiraEnabled()).toBe(true)
    await dispatchScanNotifications(report)

    expect(apiFetch).toHaveBeenCalledTimes(2)
  })
})
