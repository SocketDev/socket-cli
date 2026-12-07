import { apiFetch } from '../../../utils/api.mts'

vi.mock('../../../utils/api.mts', () => ({ apiFetch: vi.fn() }))
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  isSlackWebhookConfigured,
  sendSlackWebhookNotifications,
} from './slack-webhook.mts'

import type { NotificationReport } from './report.mts'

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
