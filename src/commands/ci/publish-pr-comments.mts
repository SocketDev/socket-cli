import { queryApiSafeJson } from '../../utils/api.mts'
import { upsertPullRequestComment } from '../../utils/github.mts'

export const PR_OVERVIEW_COMMENT_MARKER =
  '<!-- socket-overview-comment-actions -->'
export const PR_SECURITY_COMMENT_MARKER =
  '<!-- socket-security-comment-actions -->'

export async function publishPullRequestComments({
  diffScanId,
  disableOverview,
  disableSecurity,
  orgSlug,
  owner,
  pullRequest,
  repo,
  serverUrl,
}: {
  diffScanId: string
  disableOverview: boolean
  disableSecurity: boolean
  orgSlug: string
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
  const query = new URLSearchParams({
    platform: 'github',
    pull_request_url: pullRequestUrl.href,
    bot_commands: 'false',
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

  if (!disableOverview && comments.overview.trim()) {
    await upsertPullRequestComment({
      body: `${PR_OVERVIEW_COMMENT_MARKER}\n${comments.overview}`,
      marker: PR_OVERVIEW_COMMENT_MARKER,
      owner,
      pullRequest,
      repo,
    })
  }

  if (!disableSecurity && comments.alerts.trim()) {
    await upsertPullRequestComment({
      body: `${PR_SECURITY_COMMENT_MARKER}\n${comments.alerts}`,
      marker: PR_SECURITY_COMMENT_MARKER,
      owner,
      pullRequest,
      repo,
    })
  }
}
