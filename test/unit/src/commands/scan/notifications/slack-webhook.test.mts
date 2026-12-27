import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  formatSlackMessage,
  isSlackNotificationConfigured,
  isSlackWebhookConfigured,
  safeSlackFilter,
  sendSlackWebhookNotifications,
} from '../../../../../../src/commands/scan/notifications/slack-webhook.mts'
import { apiFetch } from '../../../../../../src/utils/api.mts'

import type { NotificationReport } from '../../../../../../src/commands/scan/notifications/report.mts'

vi.mock('../../../../../../src/utils/api.mts', () => ({ apiFetch: vi.fn() }))

const report: NotificationReport = {
  kind: 'diff',
  repository: 'example',
  branch: 'feature',
  reachabilityEnabled: true,
  decision: 'fail',
  summary: '2 findings (1 blocking, 1 warning)',
  findings: [
    {
      packageName: 'left-pad',
      ecosystem: 'npm',
      version: '1.0.0',
      alertType: 'cve',
      severity: 'high',
      action: 'error',
      advisoryId: 'GHSA-1234',
      reachability: 'reachable',
      reachabilityTrace: 'src/index.js:7',
    },
    {
      packageName: 'safe-lib',
      ecosystem: 'npm',
      version: '2.0.0',
      alertType: 'license',
      severity: 'low',
      action: 'warn',
      reachability: 'unreachable',
    },
  ],
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('Slack webhook notifications', () => {
  it.each(['{', '[]'])('skips invalid configuration %s', async raw => {
    vi.stubEnv('SOCKET_SLACK_CONFIG_JSON', raw)
    const post = vi.fn()
    vi.mocked(apiFetch).mockImplementation(post)

    expect(isSlackNotificationConfigured()).toBe(true)
    await sendSlackWebhookNotifications(report)
    expect(post).not.toHaveBeenCalled()
  })

  it.each([
    {
      url: 'https://hooks.example.invalid/unused',
      url_configs: { 'https://hooks.example.invalid/unused': null },
    },
    { url: [null, {}] },
    { url: 'https://hooks.example.invalid/unused', url_configs: [] },
  ])(
    'skips webhook configs with no usable destination or filter map',
    async config => {
      const post = vi.fn()
      vi.mocked(apiFetch).mockImplementation(post)

      await sendSlackWebhookNotifications(report, config)

      expect(post).not.toHaveBeenCalled()
    },
  )

  it('shows a finding as text when the package URL is malformed', () => {
    const finding = { ...report.findings[0]!, url: 'broken url' }
    const payload = JSON.stringify(formatSlackMessage(report, [finding]))
    expect(payload).toContain('left-pad')
    expect(payload).not.toContain('broken url')
  })

  it('delivers only to destinations with valid filters and HTTPS URLs', async () => {
    const post = vi.fn().mockResolvedValue(new Response(null, { status: 200 }))
    vi.mocked(apiFetch).mockImplementation(post)
    const valid = 'https://hooks.example.invalid/valid'

    await sendSlackWebhookNotifications(report, {
      url: [
        null,
        { name: 'missing', url: 'https://hooks.example.invalid/missing' },
        { name: 'invalid-filter', url: 'https://hooks.example.invalid/filter' },
        { name: 'http', url: 'http://hooks.example.invalid/insecure' },
        { name: 'other-repo', url: 'https://hooks.example.invalid/other' },
        { name: 'good', url: valid },
      ],
      url_configs: {
        'invalid-filter': { reachability_alerts_only: 'true' },
        http: {},
        'other-repo': { repos: ['other'] },
        good: {},
      },
    })

    expect(post).toHaveBeenCalledExactlyOnceWith(
      valid,
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('shows the decoded Go version without PURL qualifiers', () => {
    const finding = {
      ...report.findings[0]!,
      purl: 'pkg:golang/example.org/team/widget@v1.2.3%2Bincompatible?artifact_id=tar-gz',
    }
    const message = JSON.stringify(formatSlackMessage(report, [finding]))
    expect(message).toContain(
      'golang/example.org/team/widget@v1.2.3+incompatible',
    )
    expect(message).not.toContain('artifact_id')
  })

  it('escapes finding text, rejects unsafe links, and caps the visible findings', () => {
    const finding = {
      ...report.findings[0]!,
      purl: 'npm/%40org/widget@2.0.0',
      introducedBy: [['npm/@org/<app>@1.0.0', 'package.json']] as Array<
        [string, string]
      >,
      url: 'https://socket.dev/package/example|details',
    }
    const message = formatSlackMessage(
      { ...report, scanUrl: 'javascript:invalid' },
      Array.from({ length: 41 }, () => finding),
    )
    const content = JSON.stringify(message)
    expect(message.blocks).toHaveLength(43)
    expect(content).toContain('1 more findings omitted')
    expect(content).toContain('example%7Cdetails')
    expect(content).toContain('npm/@org/widget@2.0.0')
    expect(content).toContain('npm/@org/&lt;app&gt;@1.0.0')
    expect(content).not.toContain('@package.json')
    expect(content).not.toContain('javascript:')
  })

  it('is disabled without an explicit webhook configuration', async () => {
    const fetch = vi.fn()
    vi.mocked(apiFetch).mockImplementation(fetch)
    expect(isSlackWebhookConfigured()).toBe(false)
    await sendSlackWebhookNotifications(report)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('sends filtered findings without following redirects or leaking webhook URLs', async () => {
    const secretUrl = 'https://hooks.example.invalid/secret-token'
    vi.stubEnv(
      'SOCKET_SLACK_CONFIG_JSON',
      JSON.stringify({
        url: [{ name: 'security', url: secretUrl }],
        url_configs: {
          security: {
            repos: ['example'],
            alert_types: ['cve'],
            reachability_alerts_only: true,
          },
        },
      }),
    )
    const fetch = vi.fn().mockResolvedValue({ ok: false, status: 302 })
    vi.mocked(apiFetch).mockImplementation(fetch)

    await sendSlackWebhookNotifications(report)

    expect(fetch).toHaveBeenCalledOnce()
    const [url, options] = fetch.mock.calls[0] as [
      string,
      NonNullable<Parameters<typeof apiFetch>[1]>,
    ]
    expect(url).toBe(secretUrl)
    expect(options.rejectRedirects).toBe(true)
    expect(
      JSON.parse(String(options.body))
        .blocks.map((block: { text?: { text?: string } }) => block.text?.text)
        .join('\n'),
    ).toContain('GHSA-1234')
    expect(JSON.stringify(options.body)).not.toContain('safe-lib')
    expect(JSON.stringify(options.body)).toContain('Reachability: reachable')
    expect(JSON.stringify(options.body)).toContain('src/index.js:7')
  })

  it('does not post when severity filters exclude every finding', async () => {
    vi.stubEnv(
      'SOCKET_SLACK_CONFIG_JSON',
      JSON.stringify({
        url: 'https://hooks.example.invalid/secret-token',
        url_configs: { default: { severities: ['critical'] } },
      }),
    )
    const fetch = vi.fn()
    vi.mocked(apiFetch).mockImplementation(fetch)

    await sendSlackWebhookNotifications(report)

    expect(fetch).not.toHaveBeenCalled()
  })

  it('sends reachability facts when there are no matching diff alerts', async () => {
    vi.stubEnv(
      'SOCKET_SLACK_CONFIG_JSON',
      JSON.stringify({
        url: 'https://hooks.example.invalid/secret-token',
        url_configs: { default: { severities: ['critical'] } },
      }),
    )
    const fetch = vi.fn().mockResolvedValue({ ok: true, status: 200 })
    vi.mocked(apiFetch).mockImplementation(fetch)
    const factsOnlyReport: NotificationReport = {
      ...report,
      findings: [],
      summary: '0 findings (0 blocking, 0 warning)',
      reachabilitySummary:
        '2 reachability findings (1 reachable, 0 potentially reachable, 1 unreachable, 0 unclassified)',
      reachabilityFindings: [
        {
          packageName: 'shared-package',
          ecosystem: 'npm',
          version: '1.0.0',
          alertType: 'vulnerability',
          severity: 'critical',
          action: 'reachability',
          advisoryId: 'GHSA-REACH',
          reachability: 'reachable',
        },
        {
          packageName: 'shared-package',
          ecosystem: 'npm',
          version: '1.0.0',
          alertType: 'vulnerability',
          severity: 'low',
          action: 'reachability',
          advisoryId: 'CVE-2025-0001',
          reachability: 'unreachable',
        },
      ],
    }

    await sendSlackWebhookNotifications(factsOnlyReport)

    expect(fetch).toHaveBeenCalledOnce()
    const body = JSON.stringify(fetch.mock.calls[0]?.[1]?.body)
    expect(body).toContain('GHSA-REACH')
    expect(body).not.toContain('CVE-2025-0001')
    expect(body).toContain('1 reachable')
  })

  it('skips malformed filters instead of interrupting scan output', async () => {
    vi.stubEnv(
      'SOCKET_SLACK_CONFIG_JSON',
      JSON.stringify({
        url: [
          { name: 'security', url: 'https://hooks.example.invalid/secret' },
        ],
        url_configs: { security: { alert_types: 'cve' } },
      }),
    )
    const fetch = vi.fn()
    vi.mocked(apiFetch).mockImplementation(fetch)

    await expect(sendSlackWebhookNotifications(report)).resolves.toBeUndefined()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('handles network timeouts without changing scan policy or printing the URL', async () => {
    vi.stubEnv(
      'SOCKET_SLACK_CONFIG_JSON',
      JSON.stringify({ url: 'https://hooks.example.invalid/secret-token' }),
    )
    const fetch = vi.fn().mockRejectedValue(new Error('timed out'))
    vi.mocked(apiFetch).mockImplementation(fetch)

    await expect(sendSlackWebhookNotifications(report)).resolves.toBeUndefined()
    expect(fetch).toHaveBeenCalledOnce()
  })
})

it.each([undefined, [], 'text'])('rejects a non-object filter %j', value => {
  expect(safeSlackFilter(value)).toBeUndefined()
})
