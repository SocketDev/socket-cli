import { readFile } from 'node:fs/promises'

import { envAsString } from '../../utils/env.mts'
import { InputError } from '../../utils/errors.mts'
import { spawn } from '../../utils/spawn.mts'

export type CiPullRequestContext = {
  environment?: NodeJS.ProcessEnv
  baseBranch: string | undefined
  baseCommitHash: string | undefined
  number: number
  provider:
    | 'azure'
    | 'bitbucket'
    | 'buildkite'
    | 'github'
    | 'gitlab'
    | undefined
  url?: string | undefined
}

function repositoryUrl(value: string): URL | undefined {
  try {
    const url = new URL(value)
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      !url.hostname ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return undefined
    }
    url.pathname = url.pathname.replace(/\/+$/u, '')
    return url
  } catch {
    return undefined
  }
}

function pullRequestUrl(repository: string, path: string): string | undefined {
  const url = repositoryUrl(repository)
  if (!url) {
    return undefined
  }
  url.pathname = `${url.pathname}/${path}`
  return url.href
}

function buildkiteRepositoryUrl(
  environment: NodeJS.ProcessEnv,
): URL | undefined {
  return remoteUrl(envAsString(environment['BUILDKITE_REPO']))
}

function remoteUrl(remote: string): URL | undefined {
  const scp = /^git@([a-z0-9.-]+):(.+)$/iu.exec(remote)
  let webRemote = scp ? `https://${scp[1]}/${scp[2]}` : remote
  if (/^ssh:\/\//iu.test(remote)) {
    try {
      const ssh = new URL(remote)
      if (ssh.password || ssh.search || ssh.hash) {
        return undefined
      }
      webRemote = `https://${ssh.hostname}${ssh.pathname}`
    } catch {
      return undefined
    }
  }
  const url = repositoryUrl(webRemote)
  if (url) {
    url.pathname = url.pathname.replace(/\.git$/u, '')
  }
  return url
}

export function buildkiteRepositoryPath(
  environment: NodeJS.ProcessEnv,
): string | undefined {
  return buildkiteRepositoryUrl(environment)?.pathname.slice(1) || undefined
}

function buildkitePullRequestUrl(
  number: number,
  environment: NodeJS.ProcessEnv,
): string | undefined {
  const url = buildkiteRepositoryUrl(environment)
  if (!url) {
    return undefined
  }
  const provider = envAsString(environment['BUILDKITE_PIPELINE_PROVIDER'])
  const githubServer = repositoryUrl(
    envAsString(environment['GITHUB_SERVER_URL']),
  )
  if (
    url.hostname === 'github.com' ||
    url.origin === githubServer?.origin ||
    provider === 'github' ||
    provider === 'github_enterprise'
  ) {
    return pullRequestUrl(url.href, `pull/${number}`)
  }
  if (url.hostname === 'gitlab.com') {
    return pullRequestUrl(url.href, `-/merge_requests/${number}`)
  }
  if (url.hostname === 'bitbucket.org') {
    return pullRequestUrl(url.href, `pull-requests/${number}`)
  }
  return undefined
}

function ciPullRequestNumber(value: string | undefined): number {
  const raw = envAsString(value)
  const number = /^\d+$/u.test(raw) ? Number(raw) : 0
  return Number.isSafeInteger(number) && number > 0 ? number : 0
}

function azurePullRequestUrl(
  repository: string,
  number: number,
): string | undefined {
  const url = repositoryUrl(repository)
  if (!url) {
    return undefined
  }
  const path =
    url.hostname.toLowerCase() === 'github.com' ? 'pull' : 'pullrequest'
  return pullRequestUrl(url.href, `${path}/${number}`)
}

async function azureBaseCommit(
  number: number,
  environment: NodeJS.ProcessEnv,
): Promise<string | undefined> {
  const merge = environment['BUILD_SOURCEVERSION']
  const source = environment['SYSTEM_PULLREQUEST_SOURCECOMMITID']
  if (
    environment['BUILD_SOURCEBRANCH'] !== `refs/pull/${number}/merge` ||
    !merge ||
    !/^[a-f0-9]{40}$/iu.test(merge) ||
    !source
  ) {
    return undefined
  }
  try {
    const result = await spawn('git', ['show', '-s', '--format=%P', merge])
    const parents = result.stdout.trim().split(' ')
    if (
      parents.length === 2 &&
      parents[1] === source &&
      /^[a-f0-9]{40}$/iu.test(parents[0] ?? '')
    ) {
      return parents[0]
    }
  } catch {
    // A shallow checkout may lack the validation merge or its parents.
  }
  return undefined
}

function targetCommitSha(value: string | undefined): string | undefined {
  const commit = envAsString(value)
  return /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu.test(commit)
    ? commit.toLowerCase()
    : undefined
}

async function checkoutTargetCommit(
  branch: string | undefined,
): Promise<string | undefined> {
  if (!branch) {
    return undefined
  }
  try {
    const ref = `refs/remotes/origin/${branch}`
    const result = await spawn('git', ['show-ref', '--hash', '--verify', ref])
    return targetCommitSha(result.stdout)
  } catch {
    return undefined
  }
}

export async function detectCiPullRequestContext(
  environment = process.env,
): Promise<CiPullRequestContext> {
  const githubMatch = /^refs\/pull\/(\d+)\//.exec(
    envAsString(environment['GITHUB_REF']),
  )
  if (githubMatch) {
    let baseCommitHash =
      envAsString(environment['GITHUB_BASE_SHA']) || undefined
    const eventPath = envAsString(environment['GITHUB_EVENT_PATH'])
    if (!baseCommitHash && eventPath) {
      try {
        const event = JSON.parse(await readFile(eventPath, 'utf8'))
        baseCommitHash =
          typeof event?.pull_request?.base?.sha === 'string'
            ? event.pull_request.base.sha
            : undefined
      } catch {
        baseCommitHash = undefined
      }
    }

    return {
      baseBranch: envAsString(environment['GITHUB_BASE_REF']) || undefined,
      baseCommitHash,
      number: Number(githubMatch[1]),
      provider: 'github',
      url: envAsString(environment['GITHUB_REPOSITORY'])
        ? pullRequestUrl(
            `${envAsString(environment['GITHUB_SERVER_URL']) || 'https://github.com'}/${envAsString(environment['GITHUB_REPOSITORY'])}`,
            `pull/${githubMatch[1]}`,
          )
        : undefined,
    }
  }

  const gitlabNumber = Number(envAsString(environment['CI_MERGE_REQUEST_IID']))
  if (Number.isSafeInteger(gitlabNumber) && gitlabNumber > 0) {
    const projectId = envAsString(environment['CI_PROJECT_ID'])
    const targetProjectId = envAsString(
      environment['CI_MERGE_REQUEST_PROJECT_ID'],
    )
    const mergeRequestPath = `-/merge_requests/${gitlabNumber}`
    const targetUrl = pullRequestUrl(
      envAsString(environment['CI_MERGE_REQUEST_PROJECT_URL']),
      mergeRequestPath,
    )
    const canUsePipelineUrl = !targetProjectId || targetProjectId === projectId
    return {
      baseBranch:
        envAsString(environment['CI_MERGE_REQUEST_TARGET_BRANCH_NAME']) ||
        undefined,
      baseCommitHash:
        envAsString(environment['CI_MERGE_REQUEST_DIFF_BASE_SHA']) || undefined,
      number: gitlabNumber,
      provider: 'gitlab',
      url:
        targetUrl ??
        (canUsePipelineUrl
          ? pullRequestUrl(
              envAsString(environment['CI_PROJECT_URL']),
              mergeRequestPath,
            )
          : undefined),
    }
  }

  const azureNumber = Number(
    envAsString(environment['SYSTEM_PULLREQUEST_PULLREQUESTNUMBER']) ||
      envAsString(environment['SYSTEM_PULLREQUEST_PULLREQUESTID']),
  )
  if (Number.isSafeInteger(azureNumber) && azureNumber > 0) {
    return {
      baseBranch:
        envAsString(environment['SYSTEM_PULLREQUEST_TARGETBRANCH']).replace(
          /^refs\/heads\//u,
          '',
        ) || undefined,
      baseCommitHash: await azureBaseCommit(azureNumber, environment),
      number: azureNumber,
      provider: 'azure',
      url: azurePullRequestUrl(
        envAsString(environment['BUILD_REPOSITORY_URI']) ||
          envAsString(environment['SYSTEM_PULLREQUEST_TARGETREPOSITORYURI']),
        azureNumber,
      ),
    }
  }

  const buildkiteNumber = ciPullRequestNumber(
    environment['BUILDKITE_PULL_REQUEST'],
  )
  if (buildkiteNumber) {
    const baseBranch =
      envAsString(environment['BUILDKITE_PULL_REQUEST_BASE_BRANCH']) ||
      undefined
    return {
      baseBranch,
      baseCommitHash: await checkoutTargetCommit(baseBranch),
      number: buildkiteNumber,
      provider: 'buildkite',
      url: buildkitePullRequestUrl(buildkiteNumber, environment),
    }
  }

  const bitbucketNumber = ciPullRequestNumber(environment['BITBUCKET_PR_ID'])
  if (bitbucketNumber) {
    const repo = envAsString(environment['BITBUCKET_REPO_FULL_NAME'])
    const baseBranch =
      envAsString(environment['BITBUCKET_PR_DESTINATION_BRANCH']) || undefined
    return {
      baseBranch,
      baseCommitHash:
        targetCommitSha(environment['BITBUCKET_PR_DESTINATION_COMMIT']) ??
        (await checkoutTargetCommit(baseBranch)),
      number: bitbucketNumber,
      provider: 'bitbucket',
      url: /^[\w.-]+\/[\w.-]+$/u.test(repo)
        ? pullRequestUrl(
            `https://bitbucket.org/${repo}`,
            `pull-requests/${bitbucketNumber}`,
          )
        : undefined,
    }
  }

  return {
    baseBranch: undefined,
    baseCommitHash: undefined,
    number: 0,
    provider: undefined,
    url: undefined,
  }
}

export async function checkoutMatches(
  host: string,
  repo: string,
): Promise<boolean> {
  try {
    const { stdout } = await spawn('git', ['remote', 'get-url', 'origin'])
    let remote = stdout.trim()
    if (/^https:\/\//iu.test(remote)) {
      const url = new URL(remote)
      url.username = ''
      url.password = ''
      remote = url.href
    }
    const origin = remoteUrl(remote)
    return (
      origin?.origin === 'https://' + host &&
      origin.pathname.toLowerCase() === '/' + repo.toLowerCase()
    )
  } catch {
    return false
  }
}

// GitHub uses repos named .github for shared defaults.
// https://docs.github.com/en/communities/setting-up-your-project-for-healthy-contributions/creating-a-default-community-health-file
const validRepoPart = (value: unknown): value is string =>
  typeof value === 'string' &&
  value !== '.' &&
  value !== '..' &&
  /^[a-z0-9._-]+$/iu.test(value)

export async function explicitPullRequest(
  flags: Record<string, unknown>,
): Promise<CiPullRequestContext | undefined> {
  const { prHost, prNumber, prOwner, prRepo } = flags
  if ([prHost, prNumber, prOwner, prRepo].every(value => value === undefined)) {
    return undefined
  }
  const number =
    typeof prNumber === 'string' ? ciPullRequestNumber(prNumber) : 0
  if (
    !number ||
    String(number) !== prNumber ||
    typeof prOwner !== 'string' ||
    !(prHost === 'gitlab.com'
      ? prOwner.split('/').every(validRepoPart)
      : validRepoPart(prOwner)) ||
    !validRepoPart(prRepo) ||
    (prHost !== 'github.com' &&
      prHost !== 'gitlab.com' &&
      prHost !== 'bitbucket.org')
  ) {
    throw new InputError(
      'Set --pr-number, --pr-host, --pr-owner and --pr-repo together. Use a positive PR number and a supported host.',
    )
  }
  if (!flags['baseScanId'] && !flags['baseCommitSha']) {
    throw new InputError('Set --base-scan-id or --base-commit-sha for this PR.')
  }
  const repo = prOwner + '/' + prRepo
  if (!(await checkoutMatches(prHost, repo))) {
    throw new InputError(
      'The PR host, owner and repo must match the Git origin.',
    )
  }
  const route =
    prHost === 'github.com'
      ? 'pull/'
      : prHost === 'gitlab.com'
        ? '-/merge_requests/'
        : 'pull-requests/'
  return {
    number,
    provider: undefined,
    baseBranch: undefined,
    baseCommitHash: undefined,
    url: pullRequestUrl('https://' + prHost + '/' + repo, route + number),
  }
}

export async function buildkiteCommentTarget(
  env: NodeJS.ProcessEnv,
  number: number,
  commit: string,
) {
  if (
    env['SOCKET_CLI_ENABLE_BUILDKITE_GITHUB_COMMENTS'] !== 'true' ||
    env['BUILDKITE'] !== 'true' ||
    !Number.isSafeInteger(number) ||
    number < 1 ||
    env['BUILDKITE_PULL_REQUEST'] !== String(number) ||
    !/^[a-f0-9]{40}$/u.test(commit) ||
    commit !== env['BUILDKITE_COMMIT']
  ) {
    return undefined
  }
  const base = buildkiteRepositoryUrl(env)
  const source = remoteUrl(envAsString(env['BUILDKITE_PULL_REQUEST_REPO']))
  if (
    base?.origin !== 'https://github.com' ||
    base.href.toLowerCase() !== source?.href.toLowerCase()
  ) {
    return undefined
  }
  const fullName = base.pathname.slice(1)
  const [owner, repo, extra] = fullName.split('/')
  if (
    !owner ||
    !repo ||
    extra !== undefined ||
    !/^[a-z0-9_-]+\/[a-z0-9_.-]+$/iu.test(fullName) ||
    !(await checkoutMatches('github.com', fullName))
  ) {
    return undefined
  }
  const head = await spawn('git', ['rev-parse', '--verify', 'HEAD'])
  return head.stdout.trim() === commit ? { owner, repo, fullName } : undefined
}

export function matchesOpenPullRequest(
  pr: {
    state: string
    number: number
    base: { repo: { full_name: string } }
    head: { repo: { full_name: string } | null; sha: string }
  },
  fullName: string,
  number: number,
  commit: string,
) {
  return (
    pr.state === 'open' &&
    pr.number === number &&
    pr.base.repo.full_name.toLowerCase() === fullName.toLowerCase() &&
    pr.head.repo?.full_name.toLowerCase() === fullName.toLowerCase() &&
    pr.head.sha === commit
  )
}
