import { isJiraEnabled, sendJiraTaskNotification } from './jira.mts'
import { sendSlackBotNotifications } from './slack-bot.mts'
import {
  getSlackNotificationConfig,
  isSlackNotificationConfigured,
  sendSlackWebhookNotifications,
} from './slack-webhook.mts'
import { logger } from '../../../utils/logger.mts'

import type { NotificationReport } from './report.mts'

type NotificationProvider = {
  name: string
  isEnabled: () => boolean
  send: (report: NotificationReport) => Promise<void>
}

const notificationProviders: NotificationProvider[] = [
  {
    name: 'Jira',
    isEnabled: isJiraEnabled,
    send: sendJiraTaskNotification,
  },
  {
    name: 'Slack',
    isEnabled: isSlackNotificationConfigured,
    send: async report => {
      const config = getSlackNotificationConfig() ?? null
      await sendSlackWebhookNotifications(report, config)
      await sendSlackBotNotifications(report, config)
    },
  },
]

/** Deliver reports to each independently configured notification provider. */
export async function dispatchScanNotifications(
  report: NotificationReport,
): Promise<void> {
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
