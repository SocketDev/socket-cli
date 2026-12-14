import { logger } from '../../../utils/logger.mts'
import { isJiraEnabled, sendJiraTaskNotification } from './jira.mts'
import type { NotificationReport } from './report.mts'
import { sendSlackBotNotifications } from './slack-bot.mts'
import {
  getAllowedSlackActions,
  getSlackNotificationConfig,
  sendSlackWebhookNotifications,
} from './slack-webhook.mts'

type NotificationProvider = {
  name: string
  enabled: boolean
  send: (report: NotificationReport) => Promise<void>
}

/** Deliver reports to each independently configured notification provider. */
export async function dispatchScanNotifications(
  report: NotificationReport,
): Promise<void> {
  const raw = process.env['SOCKET_SLACK_CONFIG_JSON']
  const token = process.env['SOCKET_SLACK_BOT_TOKEN']
  const config = getSlackNotificationConfig(raw) ?? null
  const configured = Boolean(raw)
  const allowedActions = getAllowedSlackActions()
  const notificationProviders: NotificationProvider[] = [
    {
      name: 'Jira',
      enabled: isJiraEnabled(),
      send: sendJiraTaskNotification,
    },
    {
      name: 'Slack webhook',
      enabled: configured,
      send: report =>
        sendSlackWebhookNotifications(report, config, allowedActions),
    },
    {
      name: 'Slack bot',
      enabled: Boolean(token),
      send: report =>
        sendSlackBotNotifications(report, config, {
          token,
          configured,
          allowedActions,
        }),
    },
  ]

  for (const provider of notificationProviders) {
    if (!provider.enabled) {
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
