import { getScanCommentMarkers } from './comment-markers.mts'
import { filterGithubFindings } from './filter-github-findings.mts'
import { filterPrAlertComment } from './pr-ignore-commands.mts'
import { queryApiSafeJson } from '../../utils/api.mts'
import { upsertPullRequestComment } from '../../utils/github.mts'

import type { PrIgnoreCommand, PrIgnoreEffects } from './pr-ignore-commands.mts'

export const {
  overview: PR_OVERVIEW_COMMENT_MARKER,
  security: PR_SECURITY_COMMENT_MARKER,
} = getScanCommentMarkers()

export async function fetchRenderedPullRequestComments({
  diffScanId,
  includeIgnoreCommands = true,
  orgSlug,
  platform,
  pullRequestUrl,
}: {
  diffScanId: string
  orgSlug: string
  platform: 'github' | 'gitlab'
  pullRequestUrl: string
  includeIgnoreCommands?: boolean | undefined
}): Promise<{ overview: string; alerts: string }> {
  const query = new URLSearchParams({
    platform,
    pull_request_url: pullRequestUrl,
    bot_commands: String(includeIgnoreCommands),
  })
  // SDK 4.3.0 does not expose this operation yet.
  const result = await queryApiSafeJson<{
    diff_scan?: { comments: { overview: string; alerts: string } }
  }>(
    `orgs/${encodeURIComponent(orgSlug)}/diff-scans/${encodeURIComponent(diffScanId)}/comments?${query}`,
    'pull request comments',
  )
  if (!result.ok) {
    throw new Error(result.cause || result.message)
  }
  const comments = result.data.diff_scan?.comments
  if (!comments) {
    throw new Error('Socket did not return rendered pull request comments')
  }
  return comments
}

export async function publishPullRequestComments({
  buildkite = false,
  diffScanId,
  disableIgnore = false,
  disableOverview,
  disableSecurity,
  ignoreCommands = [],
  ignoreEffects,
  orgSlug,
  owner,
  pullRequest,
  repo,
  serverUrl,
  workspaceName,
}: {
  diffScanId: string
  buildkite?: boolean
  disableIgnore?: boolean | undefined
  disableOverview: boolean
  disableSecurity: boolean
  orgSlug: string
  ignoreCommands?: PrIgnoreCommand[] | undefined
  ignoreEffects?: PrIgnoreEffects | undefined
  owner: string
  pullRequest: number
  repo: string
  serverUrl: string
  workspaceName?: string | undefined
}): Promise<void> {
  if (disableOverview && disableSecurity) {
    return
  }
  const markers = getScanCommentMarkers(workspaceName)
  const pullRequestUrl = new URL(
    `/${owner}/${repo}/pull/${pullRequest}`,
    serverUrl,
  )
  const comments = await fetchRenderedPullRequestComments({
    diffScanId,
    orgSlug,
    platform: 'github',
    pullRequestUrl: pullRequestUrl.href,
    includeIgnoreCommands: !disableIgnore,
  })
  if (buildkite) {
    const body = [
      disableOverview ? '' : comments.overview,
      disableSecurity ? '' : comments.alerts,
    ]
      .filter(text => text.trim())
      .join('\n\n')
    if (!body && disableSecurity) {
      return
    }
    await upsertPullRequestComment({
      marker: markers.buildkite,
      owner,
      repo,
      pullRequest,
      body:
        markers.buildkite +
        '\n' +
        (body || 'No findings to show for this scan.'),
      ...(!body && { updateOnly: true }),
    })
    return
  }
  let alerts = comments.alerts
  if (!disableIgnore) {
    alerts = alerts.includes('<!-- start-socket-alert-')
      ? filterPrAlertComment(alerts, ignoreEffects)
      : filterGithubFindings(alerts, ignoreCommands)
  }

  if (!disableOverview && comments.overview.trim()) {
    await upsertPullRequestComment({
      body: `${markers.overview}\n${comments.overview}`,
      marker: markers.overview,
      owner,
      pullRequest,
      repo,
    })
  }

  if (!disableSecurity) {
    const hasAlerts = Boolean(alerts.trim())
    await upsertPullRequestComment({
      body: hasAlerts
        ? `${markers.security}\n${alerts}`
        : `${markers.security}\nNo security findings to show for this scan.`,
      ...(!hasAlerts ? { updateOnly: true } : {}),
      marker: markers.security,
      owner,
      pullRequest,
      repo,
    })
  }
}
