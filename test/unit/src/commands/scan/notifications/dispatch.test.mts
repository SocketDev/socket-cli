import { afterEach, describe, expect, it, vi } from 'vitest'

import { dispatchScanNotifications } from '../../../../../../src/commands/scan/notifications/dispatch.mts'

import type { NotificationReport } from '../../../../../../src/commands/scan/notifications/report.mts'

const {
  sendJiraTaskNotification,
  sendSlackBotNotifications,
  sendSlackWebhookNotifications,
} = vi.hoisted(() => ({
  sendJiraTaskNotification: vi.fn(),
  sendSlackWebhookNotifications: vi.fn(),
  sendSlackBotNotifications: vi.fn(),
}))

vi.mock('../../../../../../src/commands/scan/notifications/jira.mts', () => ({
  isJiraEnabled: () => true,
  sendJiraTaskNotification,
}))
vi.mock(
  '../../../../../../src/commands/scan/notifications/slack-webhook.mts',
  () => ({
    getSlackNotificationConfig: () => ({}),
    getAllowedSlackActions: () => new Set(['warn']),
    sendSlackWebhookNotifications,
  }),
)
vi.mock(
  '../../../../../../src/commands/scan/notifications/slack-bot.mts',
  () => ({ sendSlackBotNotifications }),
)
vi.mock('../../../../../../src/utils/logger.mts', () => ({
  logger: { warn: vi.fn() },
}))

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
  reachabilityEnabled: true,
  reachabilitySummary: '1 reachable',
  findings: [],
  reachabilityFindings: [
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
      reachability: 'reachable',
    },
  ],
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

describe('scan notification dispatch', () => {
  it('sends the same report to Jira and both Slack transports despite a provider failure', async () => {
    vi.stubEnv('SOCKET_SLACK_BOT_TOKEN', 'xoxb-test-token')
    vi.stubEnv('SOCKET_SLACK_CONFIG_JSON', '{}')
    sendJiraTaskNotification.mockImplementationOnce(async () => {
      vi.stubEnv('SOCKET_SLACK_BOT_TOKEN', undefined)
      throw new Error('Jira unavailable')
    })
    sendSlackWebhookNotifications.mockRejectedValueOnce(
      new Error('Slack webhook unavailable'),
    )

    await expect(dispatchScanNotifications(report)).resolves.toBeUndefined()

    expect(sendJiraTaskNotification).toHaveBeenCalledWith(report)
    expect(sendSlackWebhookNotifications).toHaveBeenCalledWith(
      report,
      {},
      new Set(['warn']),
    )
    expect(sendSlackBotNotifications).toHaveBeenCalledWith(
      report,
      {},
      {
        token: 'xoxb-test-token',
        configured: true,
        allowedActions: new Set(['warn']),
      },
    )
  })
})
