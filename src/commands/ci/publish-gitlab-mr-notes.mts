import { getScanCommentMarkers } from './comment-markers.mts'
import { fetchRenderedPullRequestComments } from './publish-pr-comments.mts'
import { getGitLabServerUrl, gitLabApiRequest } from '../../utils/gitlab.mts'
import { filterPrAlertComment } from './pr-ignore-commands.mts'

import type { PrIgnoreEffects } from './pr-ignore-commands.mts'

export const {
  overview: GITLAB_OVERVIEW_NOTE_MARKER,
  security: GITLAB_SECURITY_NOTE_MARKER,
} = getScanCommentMarkers()

type GitLabNote = { id: number; body: string; author: { id: number } }
type GitLabUser = { id: number }

async function findNotes(path: string): Promise<GitLabNote[]> {
  const notes: GitLabNote[] = []
  let page = '1'
  do {
    const query = new URLSearchParams({ per_page: '100', page })
    // Pagination uses the response header from the current page.
    // eslint-disable-next-line no-await-in-loop
    const result = await gitLabApiRequest<GitLabNote[]>({
      path: `${path}?${query}`,
    })
    notes.push(...result.data)
    page = result.nextPage || ''
  } while (page)
  return notes
}

export async function publishGitLabMergeRequestNotes({
  diffScanId,
  disableIgnore = false,
  disableOverview,
  disableSecurity,
  ignoreEffects,
  mergeRequestIid,
  orgSlug,
  projectId,
  projectUrl,
  serverUrl,
  workspaceName,
}: {
  diffScanId: string
  disableIgnore?: boolean | undefined
  disableOverview: boolean
  disableSecurity: boolean
  orgSlug: string
  ignoreEffects?: PrIgnoreEffects | undefined
  mergeRequestIid: number
  projectId: string
  projectUrl: string
  serverUrl: string
  workspaceName?: string | undefined
}): Promise<void> {
  if (disableOverview && disableSecurity) {
    return
  }
  const markers = getScanCommentMarkers(workspaceName)
  const gitLabServerUrl = getGitLabServerUrl()
  const configuredServerUrl = new URL(serverUrl)
  if (configuredServerUrl.origin !== gitLabServerUrl.origin) {
    throw new Error(
      'GitLab merge request URL must use the same origin as CI_SERVER_URL',
    )
  }
  const targetProjectUrl = new URL(projectUrl)
  if (
    targetProjectUrl.origin !== gitLabServerUrl.origin ||
    targetProjectUrl.username ||
    targetProjectUrl.password ||
    targetProjectUrl.search ||
    targetProjectUrl.hash
  ) {
    throw new Error(
      'GitLab merge request URL must use the same origin as CI_SERVER_URL',
    )
  }
  const mergeRequestUrl = new URL(
    `-/merge_requests/${mergeRequestIid}`,
    `${targetProjectUrl.href.replace(/\/$/u, '')}/`,
  )
  const { data: actor } = await gitLabApiRequest<GitLabUser>({ path: 'user' })
  const comments = await fetchRenderedPullRequestComments({
    diffScanId,
    orgSlug,
    platform: 'gitlab',
    pullRequestUrl: mergeRequestUrl.href,
    includeIgnoreCommands: !disableIgnore,
  })
  const notesPath = `projects/${encodeURIComponent(projectId)}/merge_requests/${mergeRequestIid}/notes`
  const notes = await findNotes(notesPath)
  async function upsertNote(marker: string, content: string): Promise<void> {
    const existing = notes.find(
      note => note.author?.id === actor.id && note.body.startsWith(marker),
    )
    if (!content.trim() && !existing) {
      return
    }
    const body = content.trim() ? `${marker}\n${content}` : marker
    if (existing?.body === body) {
      return
    }
    await gitLabApiRequest({
      path: existing ? `${notesPath}/${existing.id}` : notesPath,
      method: existing ? 'PUT' : 'POST',
      body: { body },
    })
  }

  const alerts = filterPrAlertComment(
    comments.alerts,
    disableIgnore ? undefined : ignoreEffects,
  )
  await Promise.all([
    disableOverview || upsertNote(markers.overview, comments.overview),
    disableSecurity ||
    !(
      alerts.trim() ||
      (!disableIgnore && (ignoreEffects?.removedPackages.length ?? 0) > 0) ||
      notes.some(
        note =>
          note.author?.id === actor.id &&
          note.body.startsWith(markers.security),
      )
    )
      ? Promise.resolve()
      : upsertNote(markers.security, alerts),
  ])
}
