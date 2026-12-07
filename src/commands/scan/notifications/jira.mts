import { createHash } from 'node:crypto'

import { apiFetch } from '../../../utils/api.mts'
import { logger } from '../../../utils/logger.mts'

import type { NotificationFinding, NotificationReport } from './report.mts'

type JiraConfig = {
  url: string
  email: string
  api_token: string
  project: string
  baseUrl: string
}

type AdfNode = Record<string, unknown>

const REQUEST_TIMEOUT_MS = 10_000

export function isJiraEnabled(): boolean {
  return process.env['SOCKET_JIRA_ENABLED']?.toLowerCase() === 'true'
}

function parseConfig(): JiraConfig | undefined {
  const raw = process.env['SOCKET_JIRA_CONFIG_JSON']
  if (!raw) {
    return undefined
  }

  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }

  const config = value as Record<string, unknown>
  const { url, email, api_token: apiToken, project } = config
  if (
    typeof url !== 'string' ||
    !url.trim() ||
    typeof email !== 'string' ||
    !email.trim() ||
    typeof apiToken !== 'string' ||
    !apiToken.trim() ||
    typeof project !== 'string' ||
    !/^[A-Za-z][A-Za-z0-9_-]*$/u.test(project)
  ) {
    return undefined
  }

  try {
    const jiraUrl = new URL(url)
    if (
      jiraUrl.protocol !== 'https:' ||
      jiraUrl.username ||
      jiraUrl.password ||
      jiraUrl.search ||
      jiraUrl.hash
    ) {
      return undefined
    }
    jiraUrl.pathname = `${jiraUrl.pathname.replace(/\/+$/u, '')}/rest/api/3`
    return {
      url: jiraUrl.href.replace(/\/$/u, ''),
      baseUrl: jiraUrl.href.replace(/\/$/u, ''),
      email: email.trim(),
      api_token: apiToken,
      project,
    }
  } catch {
    return undefined
  }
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
      ? url.href
      : undefined
  } catch {
    return undefined
  }
}

function makeCell(text: string): AdfNode {
  return {
    type: 'tableCell',
    content: [
      {
        type: 'paragraph',
        content: text ? [{ type: 'text', text }] : [],
      },
    ],
  }
}

function makeLinkCell(text: string, href: string): AdfNode {
  return {
    type: 'tableCell',
    content: [
      {
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text,
            marks: [{ type: 'link', attrs: { href } }],
          },
        ],
      },
    ],
  }
}

function sourceText(finding: NotificationFinding): string {
  return (
    finding.introducedBy
      ?.map(([source]) => source)
      .filter(Boolean)
      .join('\n') ?? ''
  )
}

function manifestText(finding: NotificationFinding): string {
  return (
    finding.manifests ||
    finding.introducedBy
      ?.map(([, manifests]) => manifests)
      .filter(Boolean)
      .join('\n') ||
    ''
  )
}

function packageText(finding: NotificationFinding): string {
  return (
    finding.purl ||
    `${finding.ecosystem}/${finding.packageName}@${finding.version}`
  )
}

function adfTable(findings: NotificationFinding[]): AdfNode {
  const rows = [
    {
      type: 'tableRow',
      content: [
        makeCell('Alert'),
        makeCell('Package'),
        makeCell('Introduced by'),
        makeCell('Manifest File'),
        makeCell('CI'),
      ],
    },
    ...findings.map(finding => {
      const packageName = packageText(finding)
      const packageUrl = safeLink(finding.url)
      const advisory = finding.advisoryId ? ` (${finding.advisoryId})` : ''
      return {
        type: 'tableRow',
        content: [
          makeCell(`${finding.alertType}${advisory}`),
          packageUrl
            ? makeLinkCell(packageName, packageUrl)
            : makeCell(packageName),
          makeCell(sourceText(finding)),
          makeCell(manifestText(finding)),
          makeCell(finding.action === 'error' ? '🚫' : '⚠️'),
        ],
      }
    }),
  ]
  return { type: 'table', content: rows }
}

function createSummary(report: NotificationReport): string {
  const parts = ['Security Issues found in Socket Security results']
  if (report.pullRequest !== undefined && report.pullRequest !== 0) {
    parts.push(`for PR ${report.pullRequest}`)
  }
  if (report.commitSha) {
    parts.push(`- ${report.commitSha.slice(0, 8)}`)
  }
  return parts.join(' ')
}

function createDescription(report: NotificationReport): AdfNode {
  const scanUrl = safeLink(report.scanUrl)
  return {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Security issues were found in this scan:' },
        ],
      },
      ...(scanUrl
        ? [
            {
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: 'View Socket Security scan results',
                  marks: [{ type: 'link', attrs: { href: scanUrl } }],
                },
              ],
            },
          ]
        : []),
      adfTable(report.findings),
    ],
  }
}

function createLabel(config: JiraConfig, report: NotificationReport): string {
  const commitSha =
    report.commitSha?.trim() ||
    process.env['GITHUB_SHA']?.trim() ||
    process.env['CI_COMMIT_SHA']?.trim() ||
    process.env['BUILDKITE_COMMIT']?.trim() ||
    process.env['BITBUCKET_COMMIT']?.trim() ||
    process.env['CIRCLE_SHA1']?.trim() ||
    process.env['TRAVIS_COMMIT']?.trim()
  const key = JSON.stringify({
    project: config.project,
    repository: report.repository ?? '',
    branch: report.branch ?? '',
    pullRequest: report.pullRequest ?? '',
    // When CI cannot provide a SHA, keep a stable key for that repository,
    // branch, and PR. Scan IDs change every run and would create duplicates.
    commitSha:
      commitSha ||
      `missing-commit:${report.branch ?? ''}:${report.pullRequest ?? ''}`,
  })
  return `socket-cli-${createHash('sha256').update(key).digest('hex').slice(0, 32)}`
}

function authorization(config: JiraConfig): string {
  const value = Buffer.from(`${config.email}:${config.api_token}`).toString(
    'base64',
  )
  return `Basic ${value}`
}

function jiraHeaders(config: JiraConfig): Record<string, string> {
  return {
    accept: 'application/json',
    authorization: authorization(config),
    'content-type': 'application/json',
  }
}

async function findExistingIssue(
  config: JiraConfig,
  label: string,
): Promise<{ ok: true; key?: string } | { ok: false }> {
  const searchUrl = new URL(`${config.baseUrl}/search/jql`)
  searchUrl.searchParams.set(
    'jql',
    `project = "${config.project}" AND labels = "${label}"`,
  )
  searchUrl.searchParams.set('fields', 'key')
  searchUrl.searchParams.set('maxResults', '2')

  const response = await apiFetch(searchUrl.href, {
    method: 'GET',
    headers: jiraHeaders(config),
    rejectRedirects: true,
    timeout: REQUEST_TIMEOUT_MS,
  })
  if (!response.ok) {
    logger.warn(
      `Jira task lookup failed with HTTP ${response.status}; scan policy is unchanged.`,
    )
    return { ok: false }
  }

  let body: unknown
  try {
    body = await response.json()
  } catch {
    logger.warn(
      'Jira task lookup returned invalid JSON; scan policy is unchanged.',
    )
    return { ok: false }
  }
  const issues =
    body && typeof body === 'object'
      ? (body as { issues?: unknown }).issues
      : undefined
  if (!Array.isArray(issues)) {
    logger.warn(
      'Jira task lookup returned no issue list; scan policy is unchanged.',
    )
    return { ok: false }
  }
  const key = (issues[0] as { key?: unknown } | undefined)?.key
  return { ok: true, ...(typeof key === 'string' && key ? { key } : {}) }
}

/** Create one Jira Task per scan report; a stable label updates an existing task on reruns. */
export async function sendJiraTaskNotification(
  report: NotificationReport,
): Promise<void> {
  if (!report.findings.length) {
    return
  }
  const config = parseConfig()
  if (!config) {
    logger.warn(
      'Jira notifications are enabled but SOCKET_JIRA_CONFIG_JSON is invalid or missing required settings; skipping delivery.',
    )
    return
  }

  const label = createLabel(config, report)
  const headers = jiraHeaders(config)
  const description = createDescription(report)
  const summary = createSummary(report)
  let lookup: Awaited<ReturnType<typeof findExistingIssue>>
  try {
    lookup = await findExistingIssue(config, label)
  } catch {
    logger.warn('Jira task lookup failed; scan policy is unchanged.')
    return
  }
  if (!lookup.ok) {
    return
  }
  const issueKey = lookup.key
  const baseFields = {
    summary,
    description,
  }
  const fields = issueKey
    ? baseFields
    : {
        project: { key: config.project },
        issuetype: { name: 'Task' },
        ...baseFields,
        labels: [label],
      }
  const issueUrl = issueKey
    ? `${config.baseUrl}/issue/${encodeURIComponent(issueKey)}`
    : `${config.baseUrl}/issue`

  try {
    const response = await apiFetch(issueUrl, {
      method: issueKey ? 'PUT' : 'POST',
      headers,
      body: JSON.stringify(
        issueKey
          ? { fields, update: { labels: [{ add: label }] } }
          : { fields },
      ),
      rejectRedirects: true,
      timeout: REQUEST_TIMEOUT_MS,
    })
    if (!response.ok) {
      logger.warn(
        `Jira task ${issueKey ? 'update' : 'creation'} failed with HTTP ${response.status}; scan policy is unchanged.`,
      )
      return
    }
    if (issueKey) {
      logger.info(`Jira task updated: ${issueKey}`)
      return
    }
    let createdKey: unknown
    try {
      const createdBody: unknown = await response.json()
      createdKey =
        createdBody && typeof createdBody === 'object'
          ? (createdBody as { key?: unknown }).key
          : undefined
    } catch {
      createdKey = undefined
    }
    logger.info(
      typeof createdKey === 'string'
        ? `Jira task created: ${createdKey}`
        : 'Jira task created.',
    )
  } catch {
    logger.warn('Jira task delivery failed; scan policy is unchanged.')
  }
}
