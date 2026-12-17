import { getScanCommentMarkers } from './comment-markers.mts'
import { filterGithubFindings } from './filter-github-findings.mts'
import {
  authorizeGithubIgnore,
  githubContext,
  markPrIgnoreCommandsProcessed,
  parsePrIgnoreCommand,
} from './pr-ignore-commands.mts'
import constants from '../../constants.mts'
import { setCiExitCode } from '../../utils/ci-exit-code.mts'
import { envAsBoolean } from '../../utils/env.mts'
import { readJson } from '../../utils/fs.mts'
import { getOctokit } from '../../utils/github.mts'
import { logger } from '../../utils/logger.mts'
import { isRecord } from '../../utils/objects.mts'

import type { CiPullRequestContext } from './detect-ci-pull-request-context.mts'
import type { IgnoreAuthorization } from './pr-ignore-commands.mts'

function positiveId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function githubIgnoreEvent(
  event: unknown,
  repository: string | undefined,
) {
  if (!isRecord(event) || event['action'] !== 'created' || !repository) {
    return undefined
  }
  const { comment, issue, repository: repo, sender } = event
  if (
    !isRecord(issue) ||
    !isRecord(issue['pull_request']) ||
    !positiveId(issue['number']) ||
    !isRecord(repo) ||
    repo['full_name'] !== repository ||
    !isRecord(sender) ||
    !positiveId(sender['id']) ||
    !isRecord(comment) ||
    !positiveId(comment['id']) ||
    typeof comment['body'] !== 'string'
  ) {
    return undefined
  }
  const commands = parsePrIgnoreCommand(comment['body'])
  if (!commands) {
    return undefined
  }
  return {
    number: issue['number'],
    id: comment['id'],
    authorId: sender['id'],
    body: comment['body'],
    commands,
  }
}

export async function handleGithubComment(
  environment: NodeJS.ProcessEnv,
  authorization: IgnoreAuthorization,
  workspaceName?: string,
): Promise<void> {
  if (envAsBoolean(environment['SOCKET_CLI_DISABLE_SECURITY_COMMENT'])) {
    return
  }
  const path = environment['GITHUB_EVENT_PATH']
  const payload = path && (await readJson(path, { throws: false }))
  if (!payload) {
    setCiExitCode('infrastructure')
    logger.fail('Could not read the GitHub comment. Check GITHUB_EVENT_PATH.')
    return
  }
  const event = githubIgnoreEvent(payload, environment['GITHUB_REPOSITORY'])
  if (!event) {
    return
  }
  const context: CiPullRequestContext = {
    provider: 'github',
    number: event.number,
    environment,
    baseBranch: undefined,
    baseCommitHash: undefined,
  }
  const repository = githubContext(context)
  const token = constants.ENV.SOCKET_CLI_GITHUB_TOKEN
  if (!repository || !token) {
    setCiExitCode('usage')
    logger.fail(
      'Set GITHUB_REPOSITORY and a GitHub token with pull request write access in SOCKET_CLI_GITHUB_TOKEN.',
    )
    return
  }
  try {
    const github = getOctokit()
    const comments = await github.paginate(github.issues.listComments, {
      ...repository,
      issue_number: event.number,
      per_page: 100,
    })
    const reply = comments.find(comment => comment.id === event.id)
    if (reply?.user?.id !== event.authorId || reply.body !== event.body) {
      return
    }
    const marker = getScanCommentMarkers(workspaceName).security
    const candidates = comments.filter(
      comment => comment.body?.split('\n', 1)[0]?.trimEnd() === marker,
    )
    if (!candidates.length) {
      return
    }
    const author = reply.user.login
    const authorized = await authorizeGithubIgnore(
      context,
      authorization,
      author,
      reply.author_association,
    )
    if (!authorized) {
      logger.warn('Skipped the ignore command. Could not verify write access.')
      return
    }

    let findings = candidates.find(
      comment => comment.user?.login === 'github-actions[bot]',
    )
    if (!findings && !token.startsWith('ghs_')) {
      const { data: user } = await github.users.getAuthenticated()
      findings = candidates.find(comment => comment.user?.id === user.id)
    }
    if (!findings?.body?.includes('\n')) {
      return
    }
    const alerts = findings.body.slice(findings.body.indexOf('\n') + 1)
    if (alerts.includes('<!-- start-socket-alert-')) {
      logger.warn(
        'Run socket ci on the PR first. This old comment does not say which alerts can be ignored.',
      )
      return
    }
    const updated = filterGithubFindings(alerts, event.commands)
    if (updated === alerts) {
      return
    }
    const target = { ...repository, comment_id: findings.id }
    const latest = await github.issues.getComment(target)
    if (latest.data.body !== findings.body) {
      logger.warn('The findings changed. Post the ignore command again.')
      return
    }
    // The workflow queues writes per PR. Only strong ETags work with If-Match.
    const { etag } = latest.headers
    const headers = etag?.startsWith('"') ? { 'if-match': etag } : {}
    await github.issues.updateComment({
      ...target,
      headers,
      body: `${marker}\n${updated}`,
    })
    await markPrIgnoreCommandsProcessed({
      commands: [{ commentId: event.id }],
      context,
    })
  } catch (error) {
    setCiExitCode('api')
    if (isRecord(error) && error['status'] === 412) {
      logger.fail('The findings changed. Post the ignore command again.')
      return
    }
    logger.fail(
      'Could not update the findings comment. Check that the GitHub token can read and write PR comments.',
    )
  }
}
