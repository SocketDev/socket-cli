import { readFile } from 'node:fs/promises'

import { spawn } from '../../utils/spawn.mts'

export type CiRef = {
  branch?: string | undefined
  commitSha?: string | undefined
  defaultBranch?: boolean | undefined
}

async function git(cwd: string, ...args: string[]) {
  try {
    return (await spawn('git', args, { cwd })).stdout.trim()
  } catch {
    // A shallow checkout may lack a ref or its history.
    return undefined
  }
}

const COMMIT_HASH_PATTERN = /^[a-f\d]{4,64}$/iu
const MAX_COMMIT_FIELD_LENGTH = 200

function limitCommitField(value: string, suffix = ''): string {
  if (value.length <= MAX_COMMIT_FIELD_LENGTH) {
    return value
  }
  let end = MAX_COMMIT_FIELD_LENGTH - suffix.length
  // Keep a non-BMP character intact when it straddles the limit.
  if (/[\uD800-\uDBFF]/u.test(value.charAt(end - 1))) {
    end -= 1
  }
  return value.slice(0, end) + suffix
}

export async function readCiCommitDetails(cwd: string, commitHash: string) {
  if (!COMMIT_HASH_PATTERN.test(commitHash)) {
    return undefined
  }
  const details = await git(
    cwd,
    // Local replacement refs can make Git show a different commit for this SHA.
    '--no-replace-objects',
    'log',
    '-1',
    '--no-notes',
    '--no-show-signature',
    '--encoding=UTF-8',
    '--format=%an%x00%B',
    '--end-of-options',
    commitHash,
    '--',
  )
  if (!details) {
    return undefined
  }
  const [author = '', message = ''] = details.split('\0', 2)
  // The upload uses query parameters. Match the Python CLI's message cap
  // and the API's limit on each name. Git supplies the author name only.
  return {
    commitMessage: limitCommitField(message.trim(), '...'),
    committers: limitCommitField(author.trim()),
  }
}

async function defaultBranchName(cwd: string, env: NodeJS.ProcessEnv) {
  const name =
    env['CI_DEFAULT_BRANCH'] || env['BUILDKITE_PIPELINE_DEFAULT_BRANCH']
  if (name) {
    return name
  }
  const remote = await git(cwd, 'symbolic-ref', 'refs/remotes/origin/HEAD')
  if (remote) {
    return remote.replace(/^refs\/remotes\/origin\//u, '')
  }
  const eventPath = env['GITHUB_EVENT_PATH']
  if (eventPath) {
    try {
      const event = JSON.parse(await readFile(eventPath, 'utf8'))
      const branch = event?.repository?.default_branch
      if (typeof branch === 'string' && branch) {
        return branch
      }
    } catch {
      // GitHub event data is optional.
    }
  }
  const branches = await git(
    cwd,
    'branch',
    '-a',
    '--list',
    '--format=%(refname:short)',
    'main',
    'master',
    'origin/main',
    'origin/master',
  )
  const names = new Set(branches?.split('\n'))
  return !names.has('main') &&
    !names.has('origin/main') &&
    (names.has('master') || names.has('origin/master'))
    ? 'master'
    : 'main'
}

function resolveCommit(cwd: string, ref: string) {
  return git(
    cwd,
    'rev-parse',
    '--verify',
    '--end-of-options',
    ref + '^{commit}',
  )
}

export async function resolveScanBranchName(
  cwd: string,
  current: string,
  branch: string,
): Promise<string> {
  if (!branch.startsWith('origin/') || branch === current) {
    return branch.replace(/^refs\/(?:heads|remotes\/origin)\//u, '') || current
  }
  // A branch can be named "origin/main". Prefer that literal name to
  // shorthand for the remote branch when both exist.
  const local = 'refs/heads/' + branch
  const remote = 'refs/remotes/origin/' + branch
  const shorthand = 'refs/remotes/' + branch
  const names = await git(
    cwd,
    'for-each-ref',
    '--format=%(refname)',
    local,
    remote,
    shorthand,
  )
  const refs = new Set(names?.split(/\r?\n/u))
  if (refs.has(local) || refs.has(remote)) {
    return branch
  }
  const name = branch.slice('origin/'.length)
  return name === current || refs.has(shorthand) ? name : branch
}

// A CI job may know the event type even when it has no PR number.
export function isPullRequest(env: NodeJS.ProcessEnv): boolean {
  const event = env['GITHUB_EVENT_NAME']?.toLowerCase()
  const buildkitePr = Number(env['BUILDKITE_PULL_REQUEST'])
  return !!(
    event === 'pull_request' ||
    event === 'pull_request_target' ||
    env['GITHUB_HEAD_REF'] ||
    env['GITHUB_REF']?.startsWith('refs/pull/') ||
    env['CI_MERGE_REQUEST_IID'] ||
    env['CI_MERGE_REQUEST_SOURCE_BRANCH_NAME'] ||
    env['CI_PIPELINE_SOURCE']?.toLowerCase() === 'merge_request_event' ||
    env['BUILD_REASON']?.toLowerCase() === 'pullrequest' ||
    env['SYSTEM_PULLREQUEST_PULLREQUESTID'] ||
    env['BITBUCKET_PR_ID'] ||
    (Number.isInteger(buildkitePr) && buildkitePr > 0)
  )
}

export async function resolveBranchHead(
  cwd: string,
  env: NodeJS.ProcessEnv,
  currentBranch: string,
  pullRequest: number,
  ref: CiRef,
) {
  const branchName = ref.branch
    ? await resolveScanBranchName(cwd, currentBranch, ref.branch)
    : currentBranch
  const explicitCommit = ref.commitSha
    ? await resolveCommit(cwd, ref.commitSha)
    : undefined
  const commitHash =
    explicitCommit ||
    ref.commitSha ||
    env['BUILDKITE_COMMIT'] ||
    env['GITHUB_SHA'] ||
    env['CI_COMMIT_SHA'] ||
    env['BITBUCKET_COMMIT'] ||
    env['BUILD_SOURCEVERSION'] ||
    (await resolveCommit(cwd, 'HEAD')) ||
    ''
  const scan = { branchName, commitHash }
  if (ref.defaultBranch !== undefined) {
    return {
      ...scan,
      defaultBranch: ref.defaultBranch,
      pendingHead: ref.defaultBranch,
    }
  }
  const isPr = !!pullRequest || isPullRequest(env)
  const githubRef = env['GITHUB_REF']
  const nonBranch = githubRef && !githubRef.startsWith('refs/heads/')
  const defaultFlag = env['DEFAULT_BRANCH']?.toLowerCase()
  const scmDefault =
    // DEFAULT_BRANCH is a GitHub adapter flag. Other jobs may use it as a name.
    ((githubRef ||
      env['GITHUB_EVENT_NAME'] ||
      env['GITHUB_REPOSITORY'] ||
      env['BUILDKITE'] === 'true') &&
      defaultFlag === 'true') ||
    (!isPr &&
      env['BUILDKITE'] === 'true' &&
      defaultFlag !== 'false' &&
      !!env['BUILDKITE_BRANCH'] &&
      env['BUILDKITE_BRANCH'] === env['BUILDKITE_PIPELINE_DEFAULT_BRANCH']) ||
    (!!env['CI_DEFAULT_BRANCH'] &&
      env['CI_MERGE_REQUEST_SOURCE_BRANCH_NAME'] === env['CI_DEFAULT_BRANCH'])
  if ((!scmDefault && isPr) || (ref.commitSha && !explicitCommit)) {
    return { ...scan, defaultBranch: false, pendingHead: false }
  }
  // The API decides which other branches the org tracks.
  const other = { ...scan, defaultBranch: false, pendingHead: !isPr }
  // PR pipelines may scan a synthetic merge commit instead of the source tip.
  if (scmDefault && !isPr && !ref.commitSha && branchName === currentBranch) {
    return { ...scan, defaultBranch: true, pendingHead: true }
  }
  if (!scmDefault && nonBranch) {
    return other
  }
  const name = await defaultBranchName(cwd, env)
  if (branchName !== name || (!scmDefault && currentBranch !== name)) {
    return other
  }
  const tip =
    (await resolveCommit(cwd, 'refs/remotes/origin/' + name)) ??
    (await resolveCommit(cwd, 'refs/heads/' + name))
  if (
    !tip ||
    !COMMIT_HASH_PATTERN.test(commitHash) ||
    (commitHash !== tip &&
      (await git(cwd, 'merge-base', '--is-ancestor', commitHash, tip)) ===
        undefined)
  ) {
    return other
  }
  return { ...scan, defaultBranch: true, pendingHead: true }
}
