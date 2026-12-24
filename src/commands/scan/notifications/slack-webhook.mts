import { summarize, summarizeReachability } from './report.mts'
import { apiFetch } from '../../../utils/api.mts'
import { logger } from '../../../utils/logger.mts'

import type { NotificationFinding, NotificationReport } from './report.mts'

type Destination = { name: string; url: string }
export type DestinationFilter = {
  repos?: string[]
  alert_types?: string[]
  severities?: string[]
  reachability_alerts_only?: boolean
}
export type SlackBlock =
  | { type: 'section'; text: { type: 'mrkdwn'; text: string } }
  | { type: 'context'; elements: [{ type: 'mrkdwn'; text: string }] }

const MAX_FINDINGS = 40
const MAX_TEXT_LENGTH = 2800
const REQUEST_TIMEOUT_MS = 10_000

export function getSlackNotificationConfig(
  raw = process.env['SOCKET_SLACK_CONFIG_JSON'],
): Record<string, unknown> | undefined {
  if (!raw) {
    return undefined
  }
  try {
    const config: unknown = JSON.parse(raw)
    if (config && typeof config === 'object' && !Array.isArray(config)) {
      return config as Record<string, unknown>
    }
    logger.warn(
      'Slack notification configuration must be a JSON object; skipping delivery.',
    )
  } catch {
    logger.warn(
      'Slack notification configuration is invalid JSON; skipping delivery.',
    )
  }
  return undefined
}

export function isSlackWebhookConfigured(): boolean {
  return Boolean(process.env['SOCKET_SLACK_CONFIG_JSON'])
}

export function isSlackNotificationConfigured(): boolean {
  return Boolean(
    process.env['SOCKET_SLACK_CONFIG_JSON'] ||
      process.env['SOCKET_SLACK_BOT_TOKEN'],
  )
}

function destinations(input: unknown): Destination[] {
  const items = Array.isArray(input) ? input : [input]
  return items.flatMap((item, index) => {
    if (typeof item === 'string') {
      return [{ name: index ? `webhook_${index}` : 'default', url: item }]
    }
    if (!item || typeof item !== 'object') {
      return []
    }
    const candidate = item as { name?: unknown; url?: unknown }
    return typeof candidate.url === 'string'
      ? [
          {
            name:
              typeof candidate.name === 'string'
                ? candidate.name
                : `webhook_${index}`,
            url: candidate.url,
          },
        ]
      : []
  })
}

export function safeSlackFilter(value: unknown): DestinationFilter | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  const source = value as Record<string, unknown>
  const result: DestinationFilter = {}
  for (const key of ['repos', 'alert_types', 'severities'] as const) {
    const candidate = source[key]
    if (candidate === undefined) {
      continue
    }
    if (
      !Array.isArray(candidate) ||
      candidate.some(item => typeof item !== 'string')
    ) {
      return undefined
    }
    result[key] = candidate as string[]
  }
  if (source['reachability_alerts_only'] !== undefined) {
    if (typeof source['reachability_alerts_only'] !== 'boolean') {
      return undefined
    }
    result.reachability_alerts_only = source['reachability_alerts_only']
  }
  return result
}

function escapeMrkdwn(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

function safeLink(value: string | undefined): string | undefined {
  if (!value) {
    return undefined
  }
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) &&
      !url.username &&
      !url.password
      ? url.href.replaceAll('|', '%7C')
      : undefined
  } catch {
    return undefined
  }
}

function matches(
  finding: NotificationFinding,
  report: NotificationReport,
  filter: DestinationFilter,
): boolean {
  if (
    filter.repos?.length &&
    (!report.repository || !filter.repos.includes(report.repository))
  ) {
    return false
  }
  if (
    filter.reachability_alerts_only &&
    report.reachabilityEnabled &&
    finding.reachability !== 'reachable'
  ) {
    return false
  }
  if (filter.alert_types?.length) {
    return filter.alert_types.includes(finding.alertType)
  }
  if (
    filter.severities?.length &&
    !filter.severities.includes(finding.severity)
  ) {
    return false
  }
  return true
}

export function getAllowedSlackActions(): Set<string> {
  const levels = (process.env['SOCKET_SLACK_LEVELS'] ?? 'block,warn')
    .split(',')
    .map(value => value.trim().toLowerCase())
    .filter(Boolean)
  return new Set(
    levels.flatMap(level =>
      level === 'block' ? ['error', 'block'] : level === 'warn' ? ['warn'] : [],
    ),
  )
}

export function filterSlackFindings(
  report: NotificationReport,
  filter: DestinationFilter,
  allowedActions = getAllowedSlackActions(),
): NotificationFinding[] {
  return report.findings.filter(
    finding =>
      allowedActions.has(finding.action.toLowerCase()) &&
      matches(finding, report, filter),
  )
}

export function filterSlackReachabilityFindings(
  report: NotificationReport,
  filter: DestinationFilter,
): NotificationFinding[] {
  return (report.reachabilityFindings ?? []).filter(finding =>
    matches(finding, report, filter),
  )
}

export function formatSlackMessage(
  report: NotificationReport,
  findings: NotificationFinding[],
): { text: string; blocks: SlackBlock[] } {
  const title =
    report.decision === 'fail'
      ? 'Socket security issues were found'
      : 'Socket scan completed'
  const factsOnly = new Set(report.reachabilityFindings)
  const summary = [
    summarize(findings.filter(item => !factsOnly.has(item))),
    summarizeReachability(findings.filter(item => factsOnly.has(item))),
  ]
    .filter(Boolean)
    .join(' · ')
  const blocks: SlackBlock[] = [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*${title}*${report.repository ? ` in ${escapeMrkdwn(report.repository)}` : ''}${report.branch ? ` (${escapeMrkdwn(report.branch)})` : ''}`.slice(
          0,
          MAX_TEXT_LENGTH,
        ),
      },
    },
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `${escapeMrkdwn(summary).slice(0, 2000)}${safeLink(report.scanUrl) ? ` · <${safeLink(report.scanUrl)}|View scan>` : ''}`.slice(
          0,
          MAX_TEXT_LENGTH,
        ),
      },
    },
  ]
  for (const finding of findings.slice(0, MAX_FINDINGS)) {
    const name = escapeMrkdwn(
      finding.purl?.replace(/^pkg:/u, '').replaceAll('%40', '@') ||
        `${finding.ecosystem}/${finding.packageName}@${finding.version}`,
    )
    const advisory = finding.advisoryId
      ? ` · ${escapeMrkdwn(finding.advisoryId)}`
      : ''
    const url = safeLink(finding.url)
    const link = url ? `<${url}|${name}>` : name
    const source = finding.introducedBy?.length
      ? ` · Introduced by ${escapeMrkdwn(finding.introducedBy.map(([source]) => source).join(', '))}`
      : ''
    const manifests = finding.manifests
      ? ` · Manifest ${escapeMrkdwn(finding.manifests)}`
      : ''
    const reachability = finding.reachability
      ? ` · Reachability: ${escapeMrkdwn(finding.reachability)}`
      : ''
    const trace =
      finding.reachability === 'reachable' && finding.reachabilityTrace
        ? `\n\`${escapeMrkdwn(finding.reachabilityTrace).slice(0, 500)}\``
        : ''
    const line = `• *${escapeMrkdwn(finding.severity)}* ${link} · ${escapeMrkdwn(finding.alertType)}${advisory} · ${escapeMrkdwn(finding.action)}${reachability}${source}${manifests}${trace}`
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: line.slice(0, MAX_TEXT_LENGTH) },
    })
  }
  if (findings.length > MAX_FINDINGS) {
    blocks.push({
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: `${findings.length - MAX_FINDINGS} more findings omitted`,
        },
      ],
    })
  }
  return {
    text: `${title}: ${escapeMrkdwn(summary).slice(0, 500)}`,
    blocks: blocks.slice(0, 50),
  }
}

/** Send the completed scan report to explicitly configured Slack incoming webhooks. */
export async function sendSlackWebhookNotifications(
  report: NotificationReport,
  config:
    | Record<string, unknown>
    | null
    | undefined = getSlackNotificationConfig(),
  allowedActions = getAllowedSlackActions(),
): Promise<void> {
  if (!config?.['url']) {
    return
  }
  const rawUrlConfigs = config['url_configs']
  if (
    rawUrlConfigs !== undefined &&
    (!rawUrlConfigs ||
      typeof rawUrlConfigs !== 'object' ||
      Array.isArray(rawUrlConfigs))
  ) {
    logger.warn(
      'Slack notification url_configs must be an object; skipping delivery.',
    )
    return
  }
  const urlConfigs = (rawUrlConfigs ?? {}) as Record<string, unknown>
  const configured = destinations(config['url'])
  if (!configured.length) {
    logger.warn(
      'Slack notification configuration does not contain a webhook URL; skipping delivery.',
    )
    return
  }
  for (const destination of configured) {
    const rawFilter = urlConfigs[destination.name]
    if (rawUrlConfigs && rawFilter === undefined) {
      logger.warn(
        `Slack webhook destination "${destination.name}" has no url_configs entry; skipping it.`,
      )
      continue
    }
    const filter = rawFilter === undefined ? {} : safeSlackFilter(rawFilter)
    if (!filter) {
      logger.warn(
        `Slack webhook destination "${destination.name}" has an invalid filter; skipping it.`,
      )
      continue
    }
    let target: URL
    try {
      target = new URL(destination.url)
      if (target.protocol !== 'https:' || target.username || target.password) {
        throw new Error('invalid URL')
      }
    } catch {
      logger.warn(
        `Slack webhook destination "${destination.name}" is not a valid HTTPS URL; skipping it.`,
      )
      continue
    }
    const findings = [
      ...filterSlackFindings(report, filter, allowedActions),
      ...filterSlackReachabilityFindings(report, filter),
    ]
    if (!findings.length) {
      continue
    }
    try {
      // Deliver destinations in order so each webhook failure is reported independently.
      // eslint-disable-next-line no-await-in-loop
      const response = await apiFetch(target.href, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(formatSlackMessage(report, findings)),
        rejectRedirects: true,
        timeout: REQUEST_TIMEOUT_MS,
      })
      if (!response.ok) {
        logger.warn(
          `Slack webhook delivery to "${destination.name}" failed with HTTP ${response.status}; scan policy is unchanged.`,
        )
      }
    } catch {
      logger.warn(
        `Slack webhook delivery to "${destination.name}" failed; scan policy is unchanged.`,
      )
    }
  }
}
