import { logger } from '../../../utils/logger.mts'
import { isJiraEnabled, sendJiraTaskNotification } from './jira.mts'
import type { NotificationReport } from './report.mts'
import { sendSlackBotNotifications } from './slack-bot.mts'
import {
  getSlackNotificationConfig,
  isSlackWebhookConfigured,
  sendSlackWebhookNotifications,
} from './slack-webhook.mts'

type NotificationProvider = {
  name: string
  isEnabled: () => boolean
  send: (report: NotificationReport) => Promise<void>
}

/** Deliver reports to each independently configured notification provider. */
export async function dispatchScanNotifications(
  report: NotificationReport,
): Promise<void> {
  const config = getSlackNotificationConfig() ?? null
  const notificationProviders: NotificationProvider[] = [
    {
      name: 'Jira',
      isEnabled: isJiraEnabled,
      send: sendJiraTaskNotification,
    },
    {
      name: 'Slack webhook',
      isEnabled: isSlackWebhookConfigured,
      send: report => sendSlackWebhookNotifications(report, config),
    },
    {
      name: 'Slack bot',
      // biome-ignore lint/complexity/useLiteralKeys: process.env uses an index signature.
      isEnabled: () => Boolean(process.env['SOCKET_SLACK_BOT_TOKEN']),
      send: report => sendSlackBotNotifications(report, config),
    },
  ]

  for (const provider of notificationProviders) {
    if (!provider.isEnabled()) {
      continue
    }
    try {
      // eslint-disable-next-line no-await-in-loop -- Providers are dispatched independently in order.
      await provider.send(report)
    } catch {
      logger.warn(
        `${provider.name} notification delivery failed; scan policy is unchanged.`,
      )
    }
  }
}
