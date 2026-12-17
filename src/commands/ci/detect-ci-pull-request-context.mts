import { readFile } from 'node:fs/promises'

import { envAsString } from '../../utils/env.mts'
import { spawn } from '../../utils/spawn.mts'

export type CiPullRequestContext = {
  environment?: NodeJS.ProcessEnv
  baseBranch: string | undefined
  baseCommitHash: string | undefined
  number: number
  provider: 'azure' | 'github' | 'gitlab' | undefined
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

  return {
    baseBranch: undefined,
    baseCommitHash: undefined,
    number: 0,
    provider: undefined,
    url: undefined,
  }
}
