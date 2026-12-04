import { afterEach, describe, expect, it, vi } from 'vitest'

import type { NotificationReport } from './report.mts'

const {
  sendJiraTaskNotification,
  sendSlackWebhookNotifications,
  sendSlackBotNotifications,
} = vi.hoisted(() => ({
  sendJiraTaskNotification: vi.fn(),
  sendSlackWebhookNotifications: vi.fn(),
  sendSlackBotNotifications: vi.fn(),
}))

vi.mock('./jira.mts', () => ({
  isJiraEnabled: () => true,
  sendJiraTaskNotification,
}))
vi.mock('./slack-webhook.mts', () => ({
  getSlackNotificationConfig: () => ({}),
  isSlackWebhookConfigured: () => true,
  sendSlackWebhookNotifications,
}))
vi.mock('./slack-bot.mts', () => ({ sendSlackBotNotifications }))
vi.mock('../../../utils/logger.mts', () => ({
  logger: { warn: vi.fn() },
}))

import { dispatchScanNotifications } from './dispatch.mts'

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
    sendJiraTaskNotification.mockRejectedValueOnce(
      new Error('Jira unavailable'),
    )
    sendSlackWebhookNotifications.mockRejectedValueOnce(
      new Error('Slack webhook unavailable'),
    )

    await expect(dispatchScanNotifications(report)).resolves.toBeUndefined()

    expect(sendJiraTaskNotification).toHaveBeenCalledWith(report)
    expect(sendSlackWebhookNotifications).toHaveBeenCalledWith(report, {})
    expect(sendSlackBotNotifications).toHaveBeenCalledWith(report, {})
  })
})
