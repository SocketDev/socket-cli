import { afterEach, describe, expect, it, vi } from 'vitest'

import { sendSlackBotNotifications } from '../../../../../../src/commands/scan/notifications/slack-bot.mts'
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

describe('Slack bot notifications', () => {
  it.each([
    { token: '', config: { bot_configs: [{ channels: ['C123456'] }] } },
    { token: 'xoxb-fixture', config: null },
    { token: 'xoxb-fixture', config: { bot_configs: 'invalid' } },
  ])(
    'does not post without a bot token and valid destinations',
    async ({ config, token }) => {
      vi.stubEnv('SOCKET_SLACK_BOT_TOKEN', token)
      vi.stubEnv('SOCKET_SLACK_CONFIG_JSON', '')
      const post = vi.fn()
      vi.mocked(apiFetch).mockImplementation(post)

      await sendSlackBotNotifications(report, config)

      expect(post).not.toHaveBeenCalled()
    },
  )

  it('skips malformed destinations and keeps posting after a network error', async () => {
    vi.stubEnv('SOCKET_SLACK_BOT_TOKEN', 'xoxb-fixture')
    const post = vi
      .fn()
      .mockRejectedValueOnce(new Error('network offline'))
      .mockResolvedValueOnce(Response.json({ ok: true }))
    vi.mocked(apiFetch).mockImplementation(post)

    await sendSlackBotNotifications(report, {
      bot_configs: [
        null,
        { channels: [42] },
        { channels: [] },
        { channels: ['C100'], repos: 'example' },
        { channels: ['C200'], repos: ['another-repository'] },
        { channels: ['', 'C300', 'C400'] },
      ],
    })

    expect(
      post.mock.calls.map(([, options]) => JSON.parse(options.body).channel),
    ).toEqual(['C300', 'C400'])
  })

  it('posts filtered findings to configured channels with fixed API auth', async () => {
    const token = 'xoxb-fake-token'
    vi.stubEnv('SOCKET_SLACK_BOT_TOKEN', token)
    vi.stubEnv(
      'SOCKET_SLACK_CONFIG_JSON',
      JSON.stringify({
        bot_configs: [
          {
            name: 'security',
            channels: ['C123456'],
            alert_types: ['cve'],
            reachability_alerts_only: true,
          },
        ],
      }),
    )
    const post = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    })
    vi.mocked(apiFetch).mockImplementation(post)

    await sendSlackBotNotifications(report)

    expect(post).toHaveBeenCalledOnce()
    const [url, options] = post.mock.calls[0] as [
      string,
      NonNullable<Parameters<typeof apiFetch>[1]>,
    ]
    expect(url).toBe('https://slack.com/api/chat.postMessage')
    expect(options?.rejectRedirects).toBe(true)
    expect(options?.headers).toMatchObject({ authorization: `Bearer ${token}` })
    const payload = JSON.parse(String(options?.body))
    expect(payload.channel).toBe('C123456')
    expect(JSON.stringify(payload)).toContain('GHSA-1234')
    expect(JSON.stringify(payload)).not.toContain('safe-lib')
    expect(JSON.stringify(payload)).not.toContain(token)
    expect(JSON.stringify(payload)).toContain('Reachability: reachable')
    expect(JSON.stringify(payload)).toContain('src/index.js:7')
  })

  it('checks the Slack JSON ok flag even when HTTP status is successful', async () => {
    vi.stubEnv('SOCKET_SLACK_BOT_TOKEN', 'xoxb-fake-token')
    vi.stubEnv(
      'SOCKET_SLACK_CONFIG_JSON',
      JSON.stringify({ bot_configs: [{ channels: ['C123456'] }] }),
    )
    const post = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: false, error: 'channel_not_found' }),
    })
    vi.mocked(apiFetch).mockImplementation(post)

    await expect(sendSlackBotNotifications(report)).resolves.toBeUndefined()
    expect(post).toHaveBeenCalledOnce()
  })

  it('sends reachability facts even when there are no matching diff alerts', async () => {
    vi.stubEnv('SOCKET_SLACK_BOT_TOKEN', 'xoxb-fake-token')
    vi.stubEnv(
      'SOCKET_SLACK_CONFIG_JSON',
      JSON.stringify({
        bot_configs: [{ channels: ['C123456'], severities: ['critical'] }],
      }),
    )
    const post = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    })
    vi.mocked(apiFetch).mockImplementation(post)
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

    await sendSlackBotNotifications(factsOnlyReport)

    expect(post).toHaveBeenCalledOnce()
    const body = JSON.parse(String(post.mock.calls[0]?.[1]?.body))
    expect(JSON.stringify(body)).toContain('GHSA-REACH')
    expect(JSON.stringify(body)).not.toContain('CVE-2025-0001')
    expect(JSON.stringify(body)).toContain('1 reachable')
  })

  it('reports HTTP rate limits and returns without retrying or throwing', async () => {
    vi.stubEnv('SOCKET_SLACK_BOT_TOKEN', 'xoxb-fake-token')
    vi.stubEnv(
      'SOCKET_SLACK_CONFIG_JSON',
      JSON.stringify({ bot_configs: [{ channels: ['C123456'] }] }),
    )
    const post = vi.fn().mockResolvedValue({ ok: false, status: 429 })
    vi.mocked(apiFetch).mockImplementation(post)

    await expect(sendSlackBotNotifications(report)).resolves.toBeUndefined()
    expect(post).toHaveBeenCalledOnce()
  })

  it('does not send when the token has the wrong credential type', async () => {
    vi.stubEnv('SOCKET_SLACK_BOT_TOKEN', 'xoxp-user-token')
    vi.stubEnv(
      'SOCKET_SLACK_CONFIG_JSON',
      JSON.stringify({ bot_configs: [{ channels: ['C123456'] }] }),
    )
    const post = vi.fn()
    vi.mocked(apiFetch).mockImplementation(post)

    await sendSlackBotNotifications(report)
    expect(post).not.toHaveBeenCalled()
  })
})
