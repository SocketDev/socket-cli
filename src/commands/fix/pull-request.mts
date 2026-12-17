import { createHash } from 'node:crypto'

import { RequestError } from '@octokit/request-error'

import {
  getSocketFixBranchName,
  getSocketFixBranchPattern,
  getSocketFixPullRequestBody,
  getSocketFixPullRequestTitle,
} from './git.mts'
import {
  GQL_PAGE_SENTINEL,
  GQL_PR_STATE_CLOSED,
  GQL_PR_STATE_MERGED,
  GQL_PR_STATE_OPEN,
  UNKNOWN_VALUE,
  default as constants,
} from '../../constants.mts'
import { debugDir, debugFn } from '../../utils/debug.mts'
import { formatErrorWithDetail } from '../../utils/errors.mts'
import { gitDeleteRemoteBranch } from '../../utils/git.mts'
import {
  type GhsaDetails,
  type Pr,
  cacheFetch,
  getOctokit,
  getOctokitGraphql,
  writeCache,
} from '../../utils/github.mts'
import { isNonEmptyString } from '../../utils/strings.mts'

import type { JsonContent } from '../../utils/fs.mts'
import type { OctokitResponse } from '@octokit/types'

export type OpenSocketFixPrOptions = {
  baseBranch?: string | undefined
  cwd?: string | undefined
  ghsaDetails?: Map<string, GhsaDetails> | undefined
}

export type OpenPrResult =
  | { ok: true; pr: OctokitResponse<Pr> }
  | { ok: false; reason: 'already_exists'; error: RequestError }
  | {
      ok: false
      reason: 'validation_error'
      error: RequestError
      details: string
    }
  | { ok: false; reason: 'permission_denied'; error: RequestError }
  | { ok: false; reason: 'network_error'; error: RequestError }
  | { ok: false; reason: 'unknown'; error: Error }

export async function openSocketFixPr(
  owner: string,
  repo: string,
  branch: string,
  ghsaIds: string[],
  options?: OpenSocketFixPrOptions | undefined,
): Promise<OpenPrResult> {
  const { baseBranch = 'main', ghsaDetails } = {
    __proto__: null,
    ...options,
  } as OpenSocketFixPrOptions

  const octokit = getOctokit()

  try {
    const octokitPullsCreateParams = {
      owner,
      repo,
      title: getSocketFixPullRequestTitle(ghsaIds),
      head: branch,
      base: baseBranch,
      body: getSocketFixPullRequestBody(ghsaIds, ghsaDetails),
    }
    debugDir('inspect', { octokitPullsCreateParams })
    const pr = await octokit.pulls.create(octokitPullsCreateParams)
    return { ok: true, pr }
  } catch (e) {
    // Handle RequestError from Octokit.
    if (e instanceof RequestError) {
      const errors = (e.response?.data as any)?.['errors']
      const errorMessages = Array.isArray(errors)
        ? errors.map(
            d => d.message?.trim() ?? `${d.resource}.${d.field} (${d.code})`,
          )
        : []

      // Check for "PR already exists" error.
      if (
        errorMessages.some(msg =>
          msg.toLowerCase().includes('pull request already exists'),
        )
      ) {
        debugFn('error', 'Failed to open pull request: already exists')
        return { ok: false, reason: 'already_exists', error: e }
      }

      // Check for validation errors (e.g., no commits between branches).
      if (errors && errors.length > 0) {
        const details = errorMessages.map(d => `- ${d}`).join('\n')
        debugFn('error', `Failed to open pull request:\n${details}`)
        return { ok: false, reason: 'validation_error', error: e, details }
      }

      // Check HTTP status codes.
      if (e.status === 403 || e.status === 401) {
        debugFn('error', 'Failed to open pull request: permission denied')
        return { ok: false, reason: 'permission_denied', error: e }
      }

      if (e.status && e.status >= 500) {
        debugFn('error', 'Failed to open pull request: network error')
        return { ok: false, reason: 'network_error', error: e }
      }
    }

    // Unknown error.
    debugFn('error', `Failed to open pull request: ${e}`)
    return { ok: false, reason: 'unknown', error: e as Error }
  }
}

export type GQL_MERGE_STATE_STATUS =
  | 'BEHIND'
  | 'BLOCKED'
  | 'CLEAN'
  | 'DIRTY'
  | 'DRAFT'
  | 'HAS_HOOKS'
  | 'UNKNOWN'
  | 'UNSTABLE'

export type GQL_PR_STATE = 'OPEN' | 'CLOSED' | 'MERGED'

export type PrMatch = {
  author: string
  baseRefName: string
  headRefName: string
  mergeStateStatus: GQL_MERGE_STATE_STATUS
  number: number
  state: GQL_PR_STATE
  title: string
}

export async function cleanupSocketFixPrs(
  owner: string,
  repo: string,
  ghsaId: string,
): Promise<PrMatch[]> {
  const contextualMatches = await getSocketFixPrsWithContext(owner, repo, {
    ghsaId,
  })

  if (!contextualMatches.length) {
    return []
  }

  const cachesToSave = new Map<string, JsonContent>()
  const octokit = getOctokit()

  const settledMatches = await Promise.allSettled(
    contextualMatches.map(async ({ context, match }) => {
      // Update stale PRs.
      // https://docs.github.com/en/graphql/reference/enums#mergestatestatus
      if (match.mergeStateStatus === 'BEHIND') {
        const { number: prNum } = match
        const prRef = `PR #${prNum}`
        try {
          // Merge the base branch into the head branch to update the PR.
          await octokit.repos.merge({
            owner,
            repo,
            // The PR branch (destination).
            base: match.headRefName,
            // The target branch (source).
            head: match.baseRefName,
          })
          debugFn('notice', `pr: updating stale ${prRef}`)
          // Update cache entry - only GraphQL is used now.
          context.entry.mergeStateStatus = 'CLEAN'
          // Mark cache to be saved.
          cachesToSave.set(context.cacheKey, context.data)
        } catch (e) {
          debugFn(
            'error',
            formatErrorWithDetail(`pr: failed to update ${prRef}`, e),
          )
          debugDir('error', e)
        }
      }

      // Clean up merged PR branches.
      if (match.state === GQL_PR_STATE_MERGED) {
        const { number: prNum } = match
        const prRef = `PR #${prNum}`
        try {
          const success = await gitDeleteRemoteBranch(match.headRefName)
          if (success) {
            debugFn(
              'notice',
              `pr: deleted merged branch ${match.headRefName} for ${prRef}`,
            )
          } else {
            debugFn(
              'warn',
              `pr: failed to delete branch ${match.headRefName} for ${prRef}`,
            )
          }
        } catch (e) {
          // Don't treat this as a hard error - branch might already be deleted.
          debugFn(
            'warn',
            formatErrorWithDetail(
              `pr: failed to delete branch ${match.headRefName} for ${prRef}`,
              e,
            ),
          )
          debugDir('error', e)
        }
      }

      return match
    }),
  )

  if (cachesToSave.size) {
    await Promise.allSettled(
      Array.from(cachesToSave).map(({ 0: key, 1: data }) =>
        writeCache(key, data),
      ),
    )
  }

  const fulfilledMatches = settledMatches.filter(
    (r): r is PromiseFulfilledResult<PrMatch> => r.status === 'fulfilled',
  )

  return fulfilledMatches.map(r => r.value)
}

export type PrAutoMergeState = {
  enabled: boolean
  details?: string[] | undefined
}

export type SocketPrsOptions = {
  author?: string | undefined
  fresh?: boolean | undefined
  ghsaId?: string | undefined
  states?: 'all' | GQL_PR_STATE | GQL_PR_STATE[]
}

export async function getSocketFixPrs(
  owner: string,
  repo: string,
  options?: SocketPrsOptions | undefined,
): Promise<PrMatch[]> {
  return (await getSocketFixPrsWithContext(owner, repo, options)).map(
    d => d.match,
  )
}

type GqlPrNode = {
  author?: {
    login: string
  }
  baseRefName: string
  headRefName: string
  isCrossRepository: boolean
  mergeStateStatus: GQL_MERGE_STATE_STATUS
  number: number
  state: GQL_PR_STATE
  title: string
}

type GqlPullRequestsResponse = {
  repository: {
    pullRequests: {
      pageInfo: {
        hasNextPage: boolean
        endCursor: string | null
      }
      nodes: GqlPrNode[]
    }
  }
}

type ContextualPrMatch = {
  context: {
    apiType: 'graphql' | 'rest'
    cacheKey: string
    data: any
    entry: any
    index: number
    parent: any[]
  }
  match: PrMatch
}

async function getSocketFixPrsWithContext(
  owner: string,
  repo: string,
  options?: SocketPrsOptions | undefined,
): Promise<ContextualPrMatch[]> {
  const {
    author,
    fresh = false,
    ghsaId,
    states: statesValue = 'all',
  } = {
    __proto__: null,
    ...options,
  } as SocketPrsOptions
  const branchPattern = getSocketFixBranchPattern(ghsaId)
  const head = fresh && ghsaId ? getSocketFixBranchName(ghsaId) : undefined
  const checkAuthor = isNonEmptyString(author)
  const octokitGraphql = getOctokitGraphql()
  const contextualMatches: ContextualPrMatch[] = []
  const states = (
    typeof statesValue === 'string'
      ? statesValue.toLowerCase() === 'all'
        ? [GQL_PR_STATE_OPEN, GQL_PR_STATE_CLOSED, GQL_PR_STATE_MERGED]
        : [statesValue]
      : statesValue
  ).map(s => s.toUpperCase())

  try {
    let hasNextPage = true
    let cursor: string | null = null
    let pageIndex = 0
    const seenCursors = new Set<string>()
    while (hasNextPage) {
      const gqlCacheKey: string = `fix-prs-${createHash('sha256')
        .update(
          JSON.stringify([
            constants.ENV.GITHUB_API_URL,
            'same-repository',
            owner.toLowerCase(),
            repo.toLowerCase(),
            states,
            cursor,
          ]),
        )
        .digest('hex')}`
      const fetchPage = async () =>
        await octokitGraphql<GqlPullRequestsResponse>(
          `
            query($owner: String!, $repo: String!, $states: [PullRequestState!], $after: String, $head: String) {
              repository(owner: $owner, name: $repo) {
                pullRequests(first: 100, states: $states, after: $after, headRefName: $head, orderBy: {field: CREATED_AT, direction: DESC}) {
                  pageInfo {
                    hasNextPage
                    endCursor
                  }
                  nodes {
                    author {
                      login
                    }
                    baseRefName
                    headRefName
                    isCrossRepository
                    mergeStateStatus
                    number
                    state
                    title
                  }
                }
              }
            }
          `,
          { owner, repo, states, after: cursor, ...(head ? { head } : {}) },
        )
      // eslint-disable-next-line no-await-in-loop
      const gqlResp: GqlPullRequestsResponse = await (fresh
        ? fetchPage()
        : cacheFetch(gqlCacheKey, fetchPage))
      if (fresh && !gqlResp?.repository?.pullRequests) {
        throw new Error('Could not read the repository pull requests.')
      }
      const { nodes, pageInfo } = gqlResp?.repository?.pullRequests ?? {
        nodes: [],
        pageInfo: { hasNextPage: false, endCursor: null },
      }

      for (let i = 0, { length } = nodes; i < length; i += 1) {
        const entry = nodes[i]!
        const { isCrossRepository, ...node } = entry
        const login = node.author?.login
        const matchesAuthor = checkAuthor ? login === author : true
        const matchesBranch = branchPattern.test(node.headRefName)
        if (isCrossRepository === false && matchesAuthor && matchesBranch) {
          contextualMatches.push({
            context: {
              apiType: 'graphql',
              cacheKey: gqlCacheKey,
              data: gqlResp,
              entry,
              index: i,
              parent: nodes,
            },
            match: {
              ...node,
              author: login ?? UNKNOWN_VALUE,
            },
          })
        }
      }

      // Continue to next page.
      hasNextPage = pageInfo.hasNextPage
      cursor = pageInfo.endCursor
      pageIndex += 1
      if (fresh && hasNextPage) {
        if (!cursor || seenCursors.has(cursor)) {
          throw new Error(
            'Could not finish reading the repository pull requests.',
          )
        }
        seenCursors.add(cursor)
      }

      // Safety limit to prevent infinite loops.
      if (pageIndex === GQL_PAGE_SENTINEL && hasNextPage) {
        if (fresh) {
          throw new Error(
            'Reached the limit while reading the repository pull requests.',
          )
        }
        debugFn(
          'warn',
          `GraphQL pagination reached safety limit (${GQL_PAGE_SENTINEL} pages) for ${owner}/${repo}`,
        )
        break
      }

      // Early exit optimization: if we found matches and only looking for specific GHSA,
      // we can stop pagination since we likely found what we need.
      if (contextualMatches.length > 0 && ghsaId) {
        break
      }
    }
  } catch (e) {
    if (fresh) {
      throw e
    }
    debugFn('error', `GraphQL pagination failed for ${owner}/${repo}`)
    debugDir('error', e)
  }

  return contextualMatches
}
