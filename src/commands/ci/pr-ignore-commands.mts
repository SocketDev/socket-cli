import { isValidEcosystem } from '../../utils/ecosystem.mts'
import { getOctokit } from '../../utils/github.mts'
import { gitLabApiRequest } from '../../utils/gitlab.mts'
import { logger } from '../../utils/logger.mts'
import { getDiffFindingKey } from '../scan/hydrate-strict-diff-alerts.mts'

import type { CiPullRequestContext } from './detect-ci-pull-request-context.mts'
import type { CResult } from '../../types.mts'
import type {
  SocketArtifact,
  SocketArtifactAlert,
} from '../../utils/alert/artifact.mts'
import type { DiffScanData } from '../scan/fetch-diff-scan.mts'

export type IgnoreAuthorization = 'enforce' | 'strict' | 'off'

export type PrIgnoreCommand = {
  commentId: number
  ignoreAll: boolean
  packageName?: string | undefined
  version?: string | undefined
  author: string
}

type IgnoreComment = {
  id: number
  body: string
  author: string
  authorId: number
  authorAssociation?: string | undefined
}

export type ParsedCommand = Omit<PrIgnoreCommand, 'commentId' | 'author'>

const GITHUB_WRITE_PERMISSIONS = new Set(['admin', 'maintain', 'write'])
const GITLAB_MEMBER_PAGE_SIZE = 100
const GITLAB_MEMBER_PAGE_LIMIT = 10
const GITLAB_MIN_WRITE_ACCESS = 30

export function parsePrIgnoreCommand(
  body: string,
): ParsedCommand[] | undefined {
  const firstLine = body.split(/\r?\n/u, 1)[0]?.trim()
  if (!firstLine) {
    return undefined
  }

  if (/^@SocketSecurity ignore-all$/iu.test(firstLine)) {
    return [{ ignoreAll: true }]
  }

  const [mention, action, ...targets] = firstLine.split(/\s+/u)
  if (
    mention?.toLowerCase() !== '@socketsecurity' ||
    action?.toLowerCase() !== 'ignore' ||
    !targets.length
  ) {
    return undefined
  }
  const commands: ParsedCommand[] = []
  for (const target of targets) {
    const separator = target.lastIndexOf('@')
    if (separator <= 0 || separator === target.length - 1) {
      return undefined
    }
    commands.push({
      ignoreAll: false,
      packageName: target.slice(0, separator),
      version: target.slice(separator + 1),
    })
  }
  return commands
}

export function githubContext(context: CiPullRequestContext):
  | {
      owner: string
      repo: string
    }
  | undefined {
  const [owner, repo, ...extra] = (
    (context.environment ?? process.env)['GITHUB_REPOSITORY'] || ''
  ).split('/')
  if (
    context.provider !== 'github' ||
    !context.number ||
    !owner ||
    !repo ||
    extra.length
  ) {
    return undefined
  }
  return { owner, repo }
}

async function githubIgnoreComments(
  context: CiPullRequestContext,
): Promise<IgnoreComment[]> {
  const repository = githubContext(context)
  if (!repository) {
    return []
  }
  try {
    const octokit = getOctokit()
    const comments = await octokit.paginate(octokit.issues.listComments, {
      ...repository,
      issue_number: context.number,
      per_page: 100,
    })
    return comments.flatMap(comment => {
      const parsed = parsePrIgnoreCommand(comment.body ?? '')
      const author = comment.user?.login
      const authorId = comment.user?.id
      if (!parsed || !author || !Number.isSafeInteger(authorId) || !authorId) {
        return []
      }
      return [
        {
          id: comment.id,
          body: comment.body ?? '',
          author,
          authorId,
          authorAssociation: comment.author_association,
        },
      ]
    })
  } catch {
    logger.warn(
      'Could not read GitHub PR ignore comments; no commands were applied.',
    )
    return []
  }
}

async function gitLabIgnoreComments(
  context: CiPullRequestContext,
): Promise<IgnoreComment[]> {
  const projectId = (context.environment ?? process.env)[
    'CI_MERGE_REQUEST_PROJECT_ID'
  ]
  if (context.provider !== 'gitlab' || !context.number || !projectId) {
    return []
  }
  const comments: IgnoreComment[] = []
  let page = '1'
  try {
    for (let count = 0; page && count < 100; count++) {
      // eslint-disable-next-line no-await-in-loop
      const result = await gitLabApiRequest<
        Array<{
          id: number
          body?: string
          author?: { id?: number; username?: string }
        }>
      >({
        path: `projects/${encodeURIComponent(projectId)}/merge_requests/${context.number}/notes?per_page=100&page=${page}`,
        readOnly: true,
      })
      for (const note of result.data) {
        const author = note.author?.username
        const authorId = note.author?.id
        if (
          parsePrIgnoreCommand(note.body ?? '') &&
          author &&
          Number.isSafeInteger(authorId) &&
          authorId
        ) {
          comments.push({
            id: note.id,
            body: note.body ?? '',
            author,
            authorId,
          })
        }
      }
      if (!result.nextPage) {
        return comments
      }
      page = result.nextPage
    }
    if (page) {
      logger.warn(
        'GitLab returned more than 100 pages of MR notes; ignore commands were skipped.',
      )
    }
  } catch {
    logger.warn(
      'Could not read GitLab MR ignore comments; no commands were applied.',
    )
  }
  return []
}

async function githubPermission(
  context: CiPullRequestContext,
  author: string,
): Promise<boolean | undefined> {
  const repository = githubContext(context)
  if (!repository) {
    return false
  }
  try {
    const result = await getOctokit().repos.getCollaboratorPermissionLevel({
      ...repository,
      username: author,
    })
    return GITHUB_WRITE_PERMISSIONS.has(
      String(result.data.permission).toLowerCase(),
    )
  } catch (error) {
    const status = (error as { status?: number } | undefined)?.status
    if (status === 404) {
      return false
    }
    logger.warn(
      `Could not verify GitHub repository permission for ${author}${status === 401 || status === 403 ? ` (HTTP ${status})` : ''}.`,
    )
    return undefined
  }
}

export async function authorizeGithubIgnore(
  context: CiPullRequestContext,
  authorization: IgnoreAuthorization,
  author: string,
  association: string | undefined,
): Promise<boolean> {
  if (authorization === 'off') {
    return true
  }
  const permission = await githubPermission(context, author)
  return (
    permission === true ||
    (permission === undefined &&
      authorization === 'enforce' &&
      association === 'OWNER')
  )
}

async function gitLabMemberAccess(
  context: CiPullRequestContext,
): Promise<Map<number, number> | undefined> {
  const projectId = (context.environment ?? process.env)[
    'CI_MERGE_REQUEST_PROJECT_ID'
  ]
  if (context.provider !== 'gitlab' || !projectId) {
    return undefined
  }
  const access = new Map<number, number>()
  try {
    for (let page = 1; page <= GITLAB_MEMBER_PAGE_LIMIT; page++) {
      // eslint-disable-next-line no-await-in-loop
      const result = await gitLabApiRequest<
        Array<{ id?: number; access_level?: number }>
      >({
        path: `projects/${encodeURIComponent(projectId)}/members/all?per_page=${GITLAB_MEMBER_PAGE_SIZE}&page=${page}`,
        readOnly: true,
      })
      for (const member of result.data) {
        if (Number.isSafeInteger(member.id) && member.id) {
          access.set(member.id, member.access_level ?? 0)
        }
      }
      if (result.data.length < GITLAB_MEMBER_PAGE_SIZE) {
        return access
      }
    }
    logger.warn(
      'GitLab project member list exceeded the verification limit; ignore commands were rejected.',
    )
  } catch {
    logger.warn(
      'Could not verify GitLab project members; ignore commands were rejected.',
    )
  }
  return undefined
}

export async function readPrIgnoreCommands({
  authorization,
  context,
  disabled,
}: {
  authorization: IgnoreAuthorization
  context: CiPullRequestContext
  disabled: boolean
}): Promise<PrIgnoreCommand[]> {
  if (disabled || !context.number) {
    return []
  }
  const comments =
    context.provider === 'github'
      ? await githubIgnoreComments(context)
      : context.provider === 'gitlab'
        ? await gitLabIgnoreComments(context)
        : []
  if (!comments.length) {
    return []
  }

  const access =
    context.provider === 'gitlab' && authorization !== 'off'
      ? await gitLabMemberAccess(context)
      : undefined
  const commands: PrIgnoreCommand[] = []
  for (const comment of comments) {
    let authorized = authorization === 'off'
    if (authorization !== 'off' && context.provider === 'github') {
      // eslint-disable-next-line no-await-in-loop
      authorized = await authorizeGithubIgnore(
        context,
        authorization,
        comment.author,
        comment.authorAssociation,
      )
    } else if (authorization !== 'off' && access) {
      authorized =
        (access.get(comment.authorId) ?? 0) >= GITLAB_MIN_WRITE_ACCESS
    }
    if (!authorized) {
      logger.warn(
        `Skipping @SocketSecurity ignore command from ${comment.author}; write access could not be verified.`,
      )
      continue
    }
    const parsed = parsePrIgnoreCommand(comment.body)
    for (const command of parsed ?? []) {
      commands.push({
        commentId: comment.id,
        author: comment.author,
        ...command,
      })
    }
  }
  return commands
}

function parsePackageReference(reference: string): {
  type?: string
  name: string
} {
  const separator = reference.indexOf('/')
  if (separator > 0) {
    const type = reference.slice(0, separator)
    if (isValidEcosystem(type)) {
      return { type, name: reference.slice(separator + 1) }
    }
  }
  return { name: reference }
}

export function ignoreMatchesReference(
  reference: string,
  version: string | undefined,
  command: ParsedCommand,
): boolean {
  if (command.ignoreAll) {
    return true
  }
  const target = parsePackageReference(reference)
  const selector = parsePackageReference(command.packageName ?? '')
  return (
    target.name === selector.name &&
    (!selector.type || selector.type === target.type) &&
    (command.version === '*' || version === command.version)
  )
}

type DiffArtifacts = DiffScanData['diff_scan']['artifacts']
type DiffArtifact = DiffArtifacts['added'][number]
type DiffAlert = NonNullable<DiffArtifact['alerts']>[number]

type PackageReference = {
  name: string
  type: string | undefined
  version: string | undefined
}

export type PrIgnoreEffects = {
  effectiveCommands: PrIgnoreCommand[]
  removedPackages: PackageReference[]
  retainedPackages: Array<PackageReference & { blocking: boolean }>
  downgradedPackages: PackageReference[]
}

type PackageArtifact = Pick<
  DiffArtifact,
  'type' | 'namespace' | 'name' | 'version'
>

function artifactReference(artifact: PackageArtifact): PackageReference {
  const namespace = artifact.namespace?.replace(/^\/+|\/+$/gu, '')
  const name = namespace
    ? `${namespace}/${artifact.name ?? ''}`
    : (artifact.name ?? '')
  return { name, type: artifact.type, version: artifact.version }
}

function matchingPrIgnoreCommands(
  pkg: PackageReference,
  commands: PrIgnoreCommand[],
): PrIgnoreCommand[] {
  const coordinate = pkg.type ? `${pkg.type}/${pkg.name}` : pkg.name
  return commands.filter(command =>
    ignoreMatchesReference(coordinate, pkg.version, command),
  )
}

export function getActionAfterPrIgnore(alert: {
  actionAfterPullRequestIgnore?: string | undefined
}): 'error' | 'warn' | undefined {
  const action = alert.actionAfterPullRequestIgnore
  return action === 'error' || action === 'warn' ? action : undefined
}

function exportFindingKey(
  artifact: PackageArtifact,
  alert: DiffAlert | SocketArtifactAlert,
): string {
  const { name, type, version } = artifactReference(artifact)
  return JSON.stringify([type, name, version, getDiffFindingKey(alert)])
}

export function createPrExportAlertSelector(
  { added, unchanged, updated }: DiffArtifacts,
  commands: PrIgnoreCommand[],
): (artifact: SocketArtifact) => SocketArtifactAlert[] {
  const diffActions = new Map<string, 'error' | 'warn'>()
  if (commands.length) {
    const artifacts: DiffArtifact[] = [
      ...added,
      ...updated,
      ...(unchanged ?? []),
    ]
    for (const artifact of artifacts) {
      for (const alert of [
        ...(artifact.alerts ?? []),
        ...(artifact.existingAlerts ?? []),
      ]) {
        const action = getActionAfterPrIgnore(alert)
        if (action) {
          const key = exportFindingKey(artifact, alert)
          if (action === 'error' || !diffActions.has(key)) {
            diffActions.set(key, action)
          }
        }
      }
    }
  }
  return artifact => {
    const alerts = artifact.alerts ?? []
    if (
      !commands.length ||
      !alerts.length ||
      !matchingPrIgnoreCommands(artifactReference(artifact), commands).length
    ) {
      return alerts
    }
    return alerts.flatMap(alert => {
      const action =
        diffActions.get(exportFindingKey(artifact, alert)) ??
        getActionAfterPrIgnore(alert)
      return action
        ? [action === alert.action ? alert : { ...alert, action }]
        : []
    })
  }
}

export function applyPrIgnoreCommands(
  data: CResult<DiffScanData>,
  commands: PrIgnoreCommand[],
): { result: CResult<DiffScanData>; effects: PrIgnoreEffects } {
  const effects: PrIgnoreEffects = {
    effectiveCommands: [],
    removedPackages: [],
    retainedPackages: [],
    downgradedPackages: [],
  }
  if (!commands.length || !data.ok) {
    return { result: data, effects }
  }
  const diffScan = data.data.diff_scan
  const artifacts = diffScan?.artifacts
  if (!artifacts) {
    return { result: data, effects }
  }

  const effectiveCommentIds = new Set<number>()
  const filterArtifacts = <T extends DiffArtifact>(bucket: T[]): T[] =>
    Array.isArray(bucket)
      ? bucket.map(artifact => {
          const current = [
            ...(artifact.alerts ?? []),
            ...(artifact.existingAlerts ?? []),
          ]
          if (!current.length) {
            return artifact
          }
          const pkg = artifactReference(artifact)
          const matching = matchingPrIgnoreCommands(pkg, commands)
          if (!matching.length) {
            effects.retainedPackages.push({
              ...pkg,
              blocking: current.some(alert => alert.action === 'error'),
            })
            return artifact
          }

          let removed = false
          let downgraded = false
          const resolveAlerts = (alert: DiffAlert): DiffAlert[] => {
            const action = getActionAfterPrIgnore(alert)
            if (
              action !== alert.action &&
              (alert.action === 'error' || alert.action === 'warn')
            ) {
              for (const command of matching) {
                effectiveCommentIds.add(command.commentId)
              }
            }
            if (action === undefined) {
              removed = true
              return []
            }
            downgraded ||= action === 'warn' && alert.action === 'error'
            return [action === alert.action ? alert : { ...alert, action }]
          }
          const alerts = artifact.alerts?.flatMap(resolveAlerts)
          const existingAlerts = artifact.existingAlerts?.flatMap(resolveAlerts)
          const retained = [...(alerts ?? []), ...(existingAlerts ?? [])]
          if (removed) {
            effects.removedPackages.push(pkg)
          }
          if (retained.length) {
            effects.retainedPackages.push({
              ...pkg,
              blocking: retained.some(alert => alert.action === 'error'),
            })
          }
          if (downgraded && retained.every(alert => alert.action === 'warn')) {
            effects.downgradedPackages.push(pkg)
          }
          return {
            ...artifact,
            ...(alerts ? { alerts } : {}),
            ...(existingAlerts ? { existingAlerts } : {}),
          }
        })
      : bucket
  const filtered = {
    ...artifacts,
    added: filterArtifacts(artifacts.added),
    updated: filterArtifacts(artifacts.updated),
    ...(Array.isArray(artifacts.unchanged)
      ? { unchanged: filterArtifacts(artifacts.unchanged) }
      : {}),
  }
  effects.effectiveCommands = commands.filter(command => {
    if (!effectiveCommentIds.has(command.commentId)) {
      return false
    }
    effectiveCommentIds.delete(command.commentId)
    return true
  })
  return {
    result: {
      ...data,
      data: {
        ...data.data,
        diff_scan: { ...diffScan, artifacts: filtered },
      },
    },
    effects,
  }
}

function commentMarkerMatchesPackage(
  marker: string,
  pkg: PackageReference,
): boolean {
  const coordinate = marker.startsWith('package:') ? marker.slice(8) : marker
  const separator = coordinate.lastIndexOf('@')
  if (separator <= 0 || coordinate.slice(separator + 1) !== pkg.version) {
    return false
  }
  const reference = parsePackageReference(coordinate.slice(0, separator))
  return (
    reference.name === pkg.name &&
    (!reference.type || reference.type === pkg.type)
  )
}

export function filterPrAlertComment(
  body: string,
  effects: PrIgnoreEffects | undefined,
): string {
  if (
    !effects ||
    (!effects.removedPackages.length && !effects.downgradedPackages.length)
  ) {
    return body
  }
  const lines = body.split(/\r?\n/u)
  const output: string[] = []
  let ignoredSection = false
  let downgradedSection = false
  for (const line of lines) {
    const marker = line.trim()
    if (marker.startsWith('<!-- start-socket-alert-')) {
      const packageVersion = marker.slice('<!-- start-socket-alert-'.length, -4)
      // Rendered comments identify rows by package. Keep ambiguous rows when
      // this package still has a policy-protected finding.
      ignoredSection =
        effects.removedPackages.some(pkg =>
          commentMarkerMatchesPackage(packageVersion, pkg),
        ) &&
        !effects.retainedPackages.some(pkg =>
          commentMarkerMatchesPackage(packageVersion, pkg),
        )
      downgradedSection =
        effects.downgradedPackages.some(pkg =>
          commentMarkerMatchesPackage(packageVersion, pkg),
        ) &&
        !effects.retainedPackages.some(
          pkg =>
            pkg.blocking && commentMarkerMatchesPackage(packageVersion, pkg),
        )
      if (!ignoredSection) {
        output.push(line)
      }
      continue
    }
    if (marker.startsWith('<!-- end-socket-alert-')) {
      if (!ignoredSection) {
        output.push(line)
      }
      ignoredSection = false
      downgradedSection = false
      continue
    }
    if (!ignoredSection) {
      output.push(
        downgradedSection && marker === '<td><strong>Block</strong></td>'
          ? line.replace('Block', 'Warn')
          : line,
      )
    }
  }
  return output.join('\n').trim()
}

export async function markPrIgnoreCommandsProcessed({
  commands,
  context,
}: {
  commands: Array<Pick<PrIgnoreCommand, 'commentId'>>
  context: CiPullRequestContext
}): Promise<void> {
  if (!commands.length) {
    return
  }
  if (context.provider === 'github') {
    const repository = githubContext(context)
    if (!repository) {
      return
    }
    for (const command of commands) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const existing = await getOctokit().reactions.listForIssueComment({
          ...repository,
          comment_id: command.commentId,
          per_page: 100,
        })
        if (existing.data.some(reaction => reaction.content === '+1')) {
          continue
        }
        // eslint-disable-next-line no-await-in-loop
        await getOctokit().reactions.createForIssueComment({
          ...repository,
          comment_id: command.commentId,
          content: '+1',
        })
      } catch {
        logger.warn(
          `Could not mark GitHub ignore comment ${command.commentId} as handled.`,
        )
      }
    }
    return
  }
  if (context.provider !== 'gitlab') {
    return
  }
  const projectId = (context.environment ?? process.env)[
    'CI_MERGE_REQUEST_PROJECT_ID'
  ]
  if (!projectId) {
    return
  }
  for (const command of commands) {
    const path = `projects/${encodeURIComponent(projectId)}/merge_requests/${context.number}/notes/${command.commentId}/award_emoji`
    try {
      // eslint-disable-next-line no-await-in-loop
      const existing = await gitLabApiRequest<Array<{ name: string }>>({
        path,
        readOnly: true,
      })
      if (existing.data.some(reaction => reaction.name === 'thumbsup')) {
        continue
      }
      // eslint-disable-next-line no-await-in-loop
      await gitLabApiRequest({
        path,
        method: 'POST',
        body: { name: 'thumbsup' },
      })
    } catch {
      logger.warn(
        `Could not mark GitLab ignore note ${command.commentId} as handled.`,
      )
    }
  }
}
