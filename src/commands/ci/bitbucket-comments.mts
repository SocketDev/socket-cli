import { getScanCommentMarkers } from './comment-markers.mts'
import { checkoutMatches } from './detect-ci-pull-request-context.mts'
import { parsePrIgnoreCommand } from './pr-ignore-commands.mts'
import { apiFetch } from '../../utils/api.mts'

import type {
  IgnoreAuthorization,
  PrIgnoreCommand,
} from './pr-ignore-commands.mts'
import type { PythonDiffJson } from '../scan/python-diff-json.mts'

type Comment = {
  id: number
  user?: { uuid?: string }
  content?: { raw?: string }
  deleted?: boolean
  parent?: unknown
  inline?: unknown
}

type PullRequest = {
  id: number
  state: string
  source?: { repository?: { full_name?: string }; commit?: { hash?: string } }
  destination?: { repository?: { full_name?: string } }
}

function authorizationHeader() {
  const token =
    process.env['SOCKET_CLI_BITBUCKET_TOKEN'] || process.env['BITBUCKET_TOKEN']
  if (token) {
    return 'Bearer ' + token
  }
  const user = process.env['BITBUCKET_USERNAME']
  const password =
    process.env['BITBUCKET_API_TOKEN'] || process.env['BITBUCKET_APP_PASSWORD']
  if (user && password) {
    return 'Basic ' + Buffer.from(user + ':' + password).toString('base64')
  }
  throw new Error('Missing Bitbucket credentials')
}

const api = 'https://api.bitbucket.org/2.0/'
const commitPattern = /^[a-f0-9]{12,40}$/u
const alertLimit = 20

async function request<T>(
  path: string,
  method = 'GET',
  raw?: string,
): Promise<T> {
  const response = await apiFetch(api + path, {
    method,
    headers: {
      accept: 'application/json',
      authorization: authorizationHeader(),
      ...(raw !== undefined && { 'content-type': 'application/json' }),
    },
    rejectRedirects: true,
    timeout: 15_000,
    ...(raw !== undefined && { body: JSON.stringify({ content: { raw } }) }),
  })
  if (!response.ok) {
    throw new Error('Bitbucket request failed')
  }
  return (await response.json()) as T
}

async function list<T>(path: string): Promise<T[]> {
  const values: T[] = []
  const seen = new Set<string>()
  let query = '?pagelen=100'
  for (let page = 0; page < 100; page++) {
    seen.add(query)
    // Only reuse the query string from Bitbucket. Never forward credentials to a next URL.
    // eslint-disable-next-line no-await-in-loop
    const result = await request<{ values: T[]; next?: string }>(path + query)
    if (!Array.isArray(result.values)) {
      throw new Error('Missing Bitbucket results')
    }
    values.push(...result.values)
    if (!result.next) {
      return values
    }
    const next = new URL(result.next)
    if (
      next.origin + next.pathname !== api + path ||
      !next.search ||
      seen.has(next.search)
    ) {
      throw new Error('Invalid Bitbucket page')
    }
    query = next.search
  }
  throw new Error('Too many Bitbucket pages')
}

async function readCommands(
  path: string,
  repo: string,
  authorization: IgnoreAuthorization,
): Promise<PrIgnoreCommand[]> {
  const comments = await list<Comment>(path)
  const commands = comments.flatMap(comment => {
    const author = comment.user?.uuid
    const raw = comment.content?.raw
    if (
      comment.deleted ||
      typeof author !== 'string' ||
      !author.trim() ||
      typeof raw !== 'string' ||
      !Number.isSafeInteger(comment.id) ||
      comment.id <= 0
    ) {
      return []
    }
    return (parsePrIgnoreCommand(raw) ?? []).map(command => ({
      ...command,
      author,
      commentId: comment.id,
    }))
  })
  if (!commands.length || authorization === 'off') {
    return commands
  }
  const [workspace, slug] = repo.split('/')
  const members = await list<{ user?: { uuid?: string }; permission: string }>(
    `workspaces/${workspace}/permissions/repositories/${slug}`,
  )
  const writers = new Set(
    members
      .filter(
        member =>
          member.permission === 'admin' || member.permission === 'write',
      )
      .map(member => member.user?.uuid),
  )
  return commands.filter(command => writers.has(command.author))
}

function reportLink(url: string | null) {
  if (!url || !/^https:\/\/socket\.dev\/[^\s<>]+$/u.test(url)) {
    return ''
  }
  return '\n\n[View the scan](<' + url + '>)'
}

function render(report: PythonDiffJson) {
  const link = reportLink(report.diff_url)
  const alerts = report.new_alerts
  // List blockers first so a long list of warnings cannot hide the cause of a failed scan.
  const blockers: typeof alerts = []
  const warnings: typeof alerts = []
  let blocks = 0
  for (const alert of alerts) {
    if (alert.error) {
      blocks++
    }
    const group = alert.error ? blockers : warnings
    if (group.length < alertLimit) {
      group.push(alert)
    }
  }
  const rows = [...blockers, ...warnings].slice(0, alertLimit).map(alert => {
    const pkg = alert.purl ?? alert.pkg_name ?? 'unknown'
    const label = (pkg + ' - ' + alert.type)
      .replace(/[`\r\n]/gu, ' ')
      .slice(0, 200)
    return '- ' + (alert.error ? 'Block' : 'Warn') + ' `' + label + '`'
  })
  if (alerts.length > rows.length) {
    rows.push(`And ${alerts.length - rows.length} more.`)
  }
  return {
    overview: `### Socket dependency changes\n\nDirect packages added ${report.new_packages.length}, updated ${report.updated_packages.length}, removed ${report.removed_packages.length}, replaced ${report.replaced_packages.length}.${link}`,
    security: rows.length
      ? `### Socket alerts\n\n${blocks} block, ${alerts.length - blocks} warn\n\n` +
        rows.join('\n') +
        link
      : '',
  }
}

export async function prepareBitbucketComments({
  authorization,
  commit,
  disableIgnore,
  disableOverview,
  disableSecurity,
  environment,
  pullRequest,
  workspaceName,
}: {
  authorization: IgnoreAuthorization
  commit: string
  disableIgnore: boolean
  disableOverview: boolean
  disableSecurity: boolean
  environment: NodeJS.ProcessEnv
  pullRequest: number
  workspaceName?: string | undefined
}) {
  const hideComments = disableOverview && disableSecurity
  if (
    environment['SOCKET_CLI_ENABLE_BITBUCKET_PR_COMMENTS'] !== 'true' ||
    (disableIgnore && hideComments)
  ) {
    return undefined
  }
  const pipelineCommit = environment['BITBUCKET_COMMIT'] ?? ''
  const repo = environment['BITBUCKET_REPO_FULL_NAME'] ?? ''
  const prPath = `repositories/${repo}/pullrequests/${pullRequest}`
  const path = prPath + '/comments'
  let verifiedHead: string | undefined
  async function matchesPr() {
    const pr = await request<PullRequest>(prPath)
    const hash = pr.source?.commit?.hash
    if (
      pr.id !== pullRequest ||
      pr.state !== 'OPEN' ||
      pr.source?.repository?.full_name !== repo ||
      pr.destination?.repository?.full_name !== repo ||
      typeof hash !== 'string' ||
      !commitPattern.test(hash)
    ) {
      return false
    }
    // Bitbucket may abbreviate the PR head and the pipeline commit independently.
    // Pin the full ID so a push during the scan cannot redirect the result.
    let head = hash
    if (hash.length < 40) {
      const result = await request<{ hash: string }>(
        `repositories/${repo}/commit/${hash}?fields=hash`,
      )
      head = result.hash
    }
    if (
      typeof head !== 'string' ||
      !/^[a-f0-9]{40}$/u.test(head) ||
      !head.startsWith(hash) ||
      !head.startsWith(pipelineCommit) ||
      !head.startsWith(commit)
    ) {
      return false
    }
    verifiedHead ??= head
    return verifiedHead === head
  }
  try {
    if (
      !/^[\w-]+\/[\w.-]+$/u.test(repo) ||
      repo.endsWith('/.') ||
      repo.endsWith('/..') ||
      !Number.isSafeInteger(pullRequest) ||
      pullRequest < 1 ||
      String(pullRequest) !== environment['BITBUCKET_PR_ID'] ||
      !commitPattern.test(commit) ||
      !commitPattern.test(pipelineCommit) ||
      !(
        commit.startsWith(pipelineCommit) || pipelineCommit.startsWith(commit)
      ) ||
      !(await checkoutMatches('bitbucket.org', repo)) ||
      !(await matchesPr())
    ) {
      process.stderr.write(
        'Socket skipped Bitbucket comments. Check the repo and open PR head.\n',
      )
      return undefined
    }
  } catch {
    process.stderr.write(
      'Socket could not check the Bitbucket PR. Check the token and read access.\n',
    )
    return undefined
  }

  let ignoreCommands: PrIgnoreCommand[] = []
  if (!disableIgnore) {
    try {
      ignoreCommands = await readCommands(path, repo, authorization)
    } catch {
      process.stderr.write(
        'Socket could not check Bitbucket ignore commands. None were applied.\n',
      )
    }
  }

  return {
    ignoreCommands,
    async publish(getReport: () => PythonDiffJson) {
      if (hideComments) {
        return
      }
      try {
        const { uuid } = await request<{ uuid: string }>('user')
        if (typeof uuid !== 'string' || !uuid.trim()) {
          throw new Error('Missing Bitbucket user ID')
        }
        const comments = await list<Comment>(path)
        // A new push may have landed while the scan ran.
        if (!(await matchesPr())) {
          return
        }
        const markers = getScanCommentMarkers(workspaceName)
        const report = render(getReport())
        async function upsert(marker: string, text: string) {
          const existing = comments.find(
            comment =>
              !comment.deleted &&
              !comment.parent &&
              !comment.inline &&
              Number.isSafeInteger(comment.id) &&
              comment.id > 0 &&
              comment.user?.uuid === uuid &&
              typeof comment.content?.raw === 'string' &&
              comment.content.raw.startsWith(marker + '\n'),
          )
          if (!existing && !text) {
            return
          }
          const raw =
            marker +
            '\n' +
            (text || 'No security findings to show for this scan.')
          if (existing?.content?.raw !== raw) {
            await request(
              existing ? path + '/' + existing.id : path,
              existing ? 'PUT' : 'POST',
              raw,
            )
          }
        }
        await Promise.all([
          disableOverview || upsert(markers.overview, report.overview),
          disableSecurity || upsert(markers.security, report.security),
        ])
      } catch {
        process.stderr.write(
          'Socket could not post Bitbucket comments. Check the token, user read access and PR write access.\n',
        )
      }
    },
  }
}
