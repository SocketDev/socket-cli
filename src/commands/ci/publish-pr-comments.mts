import { queryApiSafeJson } from '../../utils/api.mts'
import { upsertPullRequestComment } from '../../utils/github.mts'
import { filterPrAlertComment } from './pr-ignore-commands.mts'

import type { PrIgnoreCommand } from './pr-ignore-commands.mts'

export const PR_OVERVIEW_COMMENT_MARKER =
  '<!-- socket-overview-comment-actions -->'
export const PR_SECURITY_COMMENT_MARKER =
  '<!-- socket-security-comment-actions -->'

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
  diffScanId,
  disableIgnore = false,
  disableOverview,
  disableSecurity,
  ignoreCommands = [],
  orgSlug,
  owner,
  pullRequest,
  repo,
  serverUrl,
}: {
  diffScanId: string
  disableIgnore?: boolean | undefined
  disableOverview: boolean
  disableSecurity: boolean
  orgSlug: string
  ignoreCommands?: PrIgnoreCommand[] | undefined
  owner: string
  pullRequest: number
  repo: string
  serverUrl: string
}): Promise<void> {
  if (disableOverview && disableSecurity) {
    return
  }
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
  const alerts = filterPrAlertComment(
    comments.alerts,
    disableIgnore ? [] : ignoreCommands,
  )

  if (!disableOverview && comments.overview.trim()) {
    await upsertPullRequestComment({
      body: `${PR_OVERVIEW_COMMENT_MARKER}\n${comments.overview}`,
      marker: PR_OVERVIEW_COMMENT_MARKER,
      owner,
      pullRequest,
      repo,
    })
  }

  if (
    !disableSecurity &&
    (alerts.trim() || (!disableIgnore && ignoreCommands.length > 0))
  ) {
    await upsertPullRequestComment({
      body: `${PR_SECURITY_COMMENT_MARKER}${alerts ? `\n${alerts}` : ''}`,
      marker: PR_SECURITY_COMMENT_MARKER,
      owner,
      pullRequest,
      repo,
    })
  }
}
