import { Buffer } from 'node:buffer'
import { existsSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import path from 'node:path'

import constants from '../../constants.mts'
import { withTmpDir } from '../../utils/fs.mts'
import { spawn } from '../../utils/spawn.mts'

import type { RepoInfo } from '../../utils/git.mts'

export type FixCheckout = {
  cwd: string
  revision: string
  root: string
  submodules?: CheckoutRevision[]
}

type CheckoutRevision = Pick<FixCheckout, 'root' | 'revision'>

const gitPathOverrides = [
  'GIT_COMMON_DIR',
  'GIT_DIR',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_WORK_TREE',
]

// Copy only submodules already present in CI. Clone local repositories and
// check out the recorded commits without fetching or copying working files.
async function cloneInitializedSubmodules(
  sourceRoot: string,
  checkoutRoot: string,
): Promise<CheckoutRevision[]> {
  const { stdout } = await spawn('git', ['ls-files', '--stage', '-z'], {
    cwd: checkoutRoot,
    stdioString: false,
  })
  const submodules: CheckoutRevision[] = []
  for (const entry of stdout.toString().split('\0')) {
    if (!entry.startsWith('160000 ')) {
      continue
    }
    const tab = entry.indexOf('\t')
    const [, revision] = entry.slice(0, tab).split(' ')
    const relativePath = entry.slice(tab + 1)
    const source = path.join(sourceRoot, relativePath)
    if (!revision || !existsSync(path.join(source, '.git'))) {
      continue
    }
    const root = path.join(checkoutRoot, relativePath)
    // eslint-disable-next-line no-await-in-loop -- Finish each clone before cleanup can begin.
    await spawn('git', ['clone', '--no-checkout', '--', source, root], {
      cwd: checkoutRoot,
    })
    // eslint-disable-next-line no-await-in-loop -- Clone nested modules from the recorded revision.
    await spawn(
      'git',
      ['checkout', '--detach', '--no-recurse-submodules', revision],
      { cwd: root },
    )
    submodules.push(
      { root, revision },
      // eslint-disable-next-line no-await-in-loop
      ...(await cloneInitializedSubmodules(source, root)),
    )
  }
  return submodules
}

export async function withFixCheckout<T>(
  cwd: string,
  run: (checkout: FixCheckout) => Promise<T>,
): Promise<T> {
  if (gitPathOverrides.some(name => process.env[name] !== undefined)) {
    throw new Error(
      'Socket Fix in CI needs Git to use the checkout’s own index and worktree. Remove the Git path overrides and try again.',
    )
  }

  const [{ stdout: rootOutput }, { stdout: revision }] = await Promise.all([
    spawn('git', ['rev-parse', '--show-toplevel'], { cwd, stdioString: false }),
    spawn('git', ['rev-parse', '--verify', 'HEAD'], { cwd }),
  ])
  const root = rootOutput
    .toString()
    .replace(process.platform === 'win32' ? /\r?\n$/u : /\n$/u, '')
  const target = path.relative(await realpath(root), await realpath(cwd))
  if (
    target === '..' ||
    target.startsWith(`..${path.sep}`) ||
    path.isAbsolute(target)
  ) {
    throw new Error('Select a directory within the target Git checkout.')
  }

  return await withTmpDir('socket-fix-checkout-', async dir => {
    const checkout = path.join(dir, 'checkout')
    await spawn('git', ['clone', '--no-checkout', '--', root, checkout], {
      cwd: dir,
    })
    await spawn(
      'git',
      ['checkout', '--detach', '--no-recurse-submodules', revision],
      { cwd: checkout },
    )
    const submodules = await cloneInitializedSubmodules(root, checkout)
    return await run({
      cwd: path.join(checkout, target),
      revision,
      root: checkout,
      submodules,
    })
  })
}

export async function resetFixCheckout({
  revision,
  root,
  submodules = [],
}: FixCheckout): Promise<void> {
  // Both the superproject and submodules here are disposable clones.
  for (const checkout of [{ revision, root }, ...submodules]) {
    const { revision: commit, root: cwd } = checkout
    // eslint-disable-next-line no-await-in-loop -- Reset parents before children.
    await spawn(
      'git',
      ['checkout', '--detach', '--force', '--no-recurse-submodules', commit],
      { cwd },
    )
    // eslint-disable-next-line no-await-in-loop
    await spawn('git', ['clean', '-ffdx'], { cwd })
  }
}

export type FixRemote = {
  env: NodeJS.ProcessEnv
  url: string
}

export function createFixRemote(repo: RepoInfo, token: string): FixRemote {
  const url = new URL(constants.ENV.GITHUB_SERVER_URL || 'https://github.com')
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('Socket Fix requires an HTTPS GitHub server URL.')
  }
  url.pathname = `/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}.git`
  url.search = ''
  url.hash = ''
  if (
    !/^[a-z\d][a-z\d-]*$/iu.test(repo.owner) ||
    !/^[a-z\d_.-]+$/iu.test(repo.repo) ||
    repo.repo === '.' ||
    repo.repo === '..'
  ) {
    throw new Error('Could not identify the target GitHub repository.')
  }
  const credential = Buffer.from(`x-access-token:${token}`).toString('base64')
  return {
    env: {
      ...process.env,
      GIT_CONFIG_PARAMETERS: '',
      GIT_CONFIG_COUNT: '3',
      GIT_CONFIG_KEY_0: 'http.extraHeader',
      GIT_CONFIG_VALUE_0: '',
      GIT_CONFIG_KEY_1: `http.${url.href}.extraHeader`,
      GIT_CONFIG_VALUE_1: `Authorization: Basic ${credential}`,
      GIT_CONFIG_KEY_2: 'http.followRedirects',
      GIT_CONFIG_VALUE_2: 'false',
      GIT_TERMINAL_PROMPT: '0',
      GIT_TRACE: '0',
      GIT_TRACE_REDACT: '1',
      GIT_TRACE_CURL: '0',
      GIT_TRACE_PACKET: '0',
      GIT_TRACE2: '0',
      GIT_TRACE2_EVENT: '0',
      GIT_TRACE2_PERF: '0',
      GIT_CURL_VERBOSE: '0',
    },
    url: url.href,
  }
}

export async function readFixRemoteBranch(
  remote: FixRemote,
  branch: string,
  cwd: string,
): Promise<string | undefined> {
  const ref = `refs/heads/${branch}`
  try {
    const { stdout } = await spawn(
      'git',
      ['ls-remote', '--refs', remote.url, ref],
      { cwd, env: remote.env },
    )
    if (!stdout) {
      return undefined
    }
    const [revision, advertisedRef] = stdout.split('\t')
    if (
      !revision ||
      !/^(?:[\da-f]{40}|[\da-f]{64})$/iu.test(revision) ||
      advertisedRef !== ref
    ) {
      throw new Error('Unexpected branch response')
    }
    return revision
  } catch {
    throw new Error('Could not check the Socket Fix branch on GitHub.')
  }
}

export async function pushFixBranch(
  remote: FixRemote,
  branch: string,
  cwd: string,
  previousRevision?: string | undefined,
): Promise<void> {
  const ref = `refs/heads/${branch}`
  try {
    // A lease atomically creates a new branch or replaces only the observed
    // stale revision. A concurrent fix's push is left alone on conflict.
    await spawn(
      'git',
      [
        'push',
        `--force-with-lease=${ref}:${previousRevision ?? ''}`,
        remote.url,
        `HEAD:${ref}`,
      ],
      { cwd, env: remote.env },
    )
  } catch {
    throw new Error('Could not push the Socket Fix branch to GitHub.')
  }
}
