import {
  filterSlackFindings,
  filterSlackReachabilityFindings,
  formatSlackMessage,
  getAllowedSlackActions,
  getSlackNotificationConfig,
  safeSlackFilter,
} from './slack-webhook.mts'
import { apiFetch } from '../../../utils/api.mts'
import { logger } from '../../../utils/logger.mts'

import type { NotificationReport } from './report.mts'

const SLACK_POST_MESSAGE_URL = 'https://slack.com/api/chat.postMessage'
const REQUEST_TIMEOUT_MS = 10_000

type BotDestination = {
  name: string
  channels: string[]
  filter: ReturnType<typeof safeSlackFilter>
}

function botDestinations(config: Record<string, unknown>): BotDestination[] {
  const input = config['bot_configs']
  if (!Array.isArray(input)) {
    if (input !== undefined) {
      logger.warn('Slack bot_configs must be an array; skipping bot delivery.')
    }
    return []
  }
  return input.flatMap((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      logger.warn(
        `Slack bot configuration ${index + 1} is invalid; skipping it.`,
      )
      return []
    }
    const source = item as Record<string, unknown>
    const name =
      typeof source['name'] === 'string' ? source['name'] : `bot_${index}`
    const channels = source['channels']
    if (
      !Array.isArray(channels) ||
      channels.some(channel => typeof channel !== 'string')
    ) {
      logger.warn(
        `Slack bot configuration "${name}" has invalid channels; skipping it.`,
      )
      return []
    }
    if (channels.length === 0) {
      logger.warn(
        `Slack bot configuration "${name}" has no channels; skipping it.`,
      )
      return []
    }
    const filter = safeSlackFilter(source)
    if (!filter) {
      logger.warn(
        `Slack bot configuration "${name}" has an invalid filter; skipping it.`,
      )
      return []
    }
    return [{ name, channels, filter }]
  })
}

/** Post selected scan findings to channels configured for a Slack bot. */
export async function sendSlackBotNotifications(
  report: NotificationReport,
  config:
    | Record<string, unknown>
    | null
    | undefined = getSlackNotificationConfig(),
  settings = {
    token: process.env['SOCKET_SLACK_BOT_TOKEN'],
    configured: Boolean(process.env['SOCKET_SLACK_CONFIG_JSON']),
    allowedActions: getAllowedSlackActions(),
  },
): Promise<void> {
  const { allowedActions, configured, token } = settings
  if (!token) {
    return
  }
  if (!token.startsWith('xoxb-')) {
    logger.warn(
      'SOCKET_SLACK_BOT_TOKEN must be a bot OAuth token beginning with xoxb-.',
    )
    return
  }
  if (!config) {
    if (!configured) {
      logger.warn('Slack bot delivery requires SOCKET_SLACK_CONFIG_JSON.')
    }
    return
  }
  const destinations = botDestinations(config)
  if (!destinations.length) {
    logger.warn(
      'No valid Slack bot destinations are configured; skipping delivery.',
    )
    return
  }
  for (const destination of destinations) {
    const findings = [
      ...filterSlackFindings(report, destination.filter ?? {}, allowedActions),
      ...filterSlackReachabilityFindings(report, destination.filter ?? {}),
    ]
    if (!findings.length) {
      continue
    }
    const message = formatSlackMessage(report, findings)
    for (const channel of destination.channels) {
      if (!channel.trim() || channel.length > 80 || /[\r\n]/u.test(channel)) {
        logger.warn(
          `Slack bot destination "${destination.name}" contains an invalid channel; skipping it.`,
        )
        continue
      }
      try {
        // Slack's fixed endpoint and manual redirect policy prevent sending the bot token elsewhere.
        // eslint-disable-next-line no-await-in-loop
        const response = await apiFetch(SLACK_POST_MESSAGE_URL, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json; charset=utf-8',
          },
          body: JSON.stringify({ channel, ...message }),
          rejectRedirects: true,
          timeout: REQUEST_TIMEOUT_MS,
        })
        if (!response.ok) {
          logger.warn(
            `Slack bot delivery to "${destination.name}" failed with HTTP ${response.status}; scan policy is unchanged.`,
          )
          continue
        }
        // The body is one small Slack API acknowledgement, needed to check its `ok` field.
        // eslint-disable-next-line no-await-in-loop
        const responseData: unknown = await response.json()
        if (
          !responseData ||
          typeof responseData !== 'object' ||
          (responseData as { ok?: unknown }).ok !== true
        ) {
          logger.warn(
            `Slack bot delivery to "${destination.name}" was rejected by Slack; scan policy is unchanged.`,
          )
        }
      } catch {
        logger.warn(
          `Slack bot delivery to "${destination.name}" failed; scan policy is unchanged.`,
        )
      }
    }
  }
}
