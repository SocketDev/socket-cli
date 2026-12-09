#!/usr/bin/env node
/**
 * @file Commits the files from `prepare.mts` with the release App and opens the
 *   release PR. This job installs no dependencies, so installed code never
 *   shares a job with the App token.
 *
 *   Usage:
 *     node scripts/release/open-release-pr.mts --version 1.5.1
 */

import { execFile as execFileCallback } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { commitViaGithubApi } from './github-api.mts'
import { INSTALLER_PATH, pinInstallerVersion } from './installer-version.mts'
import {
  closeSupersededReleasePullRequests,
  discardReleaseBranch,
  openReleaseBranch,
  openReleasePullRequest,
  requireReleaseLane,
  resolveReleaseEnv,
} from './release-branch.mts'
import {
  nativeReleaseVersionChanged,
  readReleasePolicy,
} from '../../src/sea/version.mts'
import { isMainModule } from '../lib/is-main-module.mts'
import { runMain } from '../lib/run-main.mts'

import type { ReleaseLane } from './release-branch.mts'
import type { ScriptMeta } from '../lib/run-main.mts'

const execFile = promisify(execFileCallback)

const rootPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
)

// Required metadata files for each lane. Native bumps also carry rendered SVGs.
export function bumpFiles(lane: ReleaseLane): string[] {
  return lane === 'v2-rc' ? ['package.json'] : ['CHANGELOG.md', 'package.json']
}

export function readFlag(
  argv: readonly string[],
  name: string,
): string | undefined {
  const index = argv.indexOf(`--${name}`)
  const value = index === -1 ? undefined : argv[index + 1]
  return value?.startsWith('--') ? undefined : value
}

export async function git(args: readonly string[]): Promise<string> {
  const { stdout } = await execFile('git', [...args], {
    cwd: rootPath,
    maxBuffer: 64 * 1024 * 1024,
  })
  return stdout
}

export function assertBumpOnly(
  changedFiles: readonly string[],
  lane: ReleaseLane,
  nativeVersionChanged = false,
): void {
  const expected = bumpFiles(lane)
  if (nativeVersionChanged) {
    expected.push(INSTALLER_PATH)
  }
  const snapshotPath =
    /^test\/snapshots\/termless\/[\w.-]+\.native\.[\w.-]+\.svg$/u
  const sorted = changedFiles
    .filter(file => !nativeVersionChanged || !snapshotPath.test(file))
    .sort()
  if (
    nativeVersionChanged &&
    !changedFiles.includes(
      'test/snapshots/termless/cli.native.socket-version.svg',
    )
  ) {
    throw new Error(
      '[open-release-pr] The native version changed without its version screenshot.',
    )
  }
  if (
    sorted.length !== expected.length ||
    sorted.some((file, i) => file !== expected[i])
  ) {
    throw new Error(
      `[open-release-pr] the bump must change exactly ${expected.join(' and ')}.\n` +
        "  Where: the working tree after applying the derivation job's patch.\n" +
        `  Saw: ${sorted.join(', ') || '(no changes)'}.\n` +
        '  Fix: re-dispatch with mode release-pr. If it repeats, inspect prepare.mts.',
    )
  }
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const version = readFlag(argv, 'version')
  if (!version) {
    throw new Error(
      '[open-release-pr] --version is required.\n' +
        "  Fix: pass the derivation job's version output through.",
    )
  }
  const lane = requireReleaseLane(process.env['RELEASE_LANE'])
  const changed = (await git(['diff', '--name-only', 'HEAD']))
    .split('\n')
    .filter(Boolean)
  const manifest = JSON.parse(
    readFileSync(path.join(rootPath, 'package.json'), 'utf8'),
  ) as { version?: string; socketCliPrereleaseVersion?: string }
  if (
    manifest.version !== version &&
    manifest.socketCliPrereleaseVersion !== version
  ) {
    throw new Error(
      `[open-release-pr] package.json does not record ${version}.\n` +
        '  Fix: re-dispatch with mode release-pr so the patch and the version output agree.',
    )
  }

  const pairedVersion = process.env['PAIRED_VERSION'] || undefined
  if (
    (lane === 'paired' && !pairedVersion) ||
    (pairedVersion &&
      (lane !== 'paired' ||
        manifest.version !== version ||
        manifest.socketCliPrereleaseVersion !== pairedVersion))
  ) {
    throw new Error(
      '[open-release-pr] the paired version output must match the prepared manifest.',
    )
  }

  const env = resolveReleaseEnv()
  const parentSha = (await git(['rev-parse', 'HEAD'])).trim()
  const baseTreeSha = (await git(['rev-parse', 'HEAD^{tree}'])).trim()
  const previous = JSON.parse(await git(['show', 'HEAD:package.json']))
  const policy = readReleasePolicy(rootPath)
  const nativeVersionChanged = nativeReleaseVersionChanged(
    previous,
    manifest,
    policy,
  )
  assertBumpOnly(changed, lane, nativeVersionChanged)
  if (nativeVersionChanged) {
    const original = await git(['show', `HEAD:${INSTALLER_PATH}`])
    const installer = readFileSync(path.join(rootPath, INSTALLER_PATH), 'utf8')
    if (installer !== pinInstallerVersion(original, pairedVersion ?? version)) {
      throw new Error(
        'Expected only the version pin to change in the installer.',
      )
    }
  }
  const files = changed.map(relPath => ({
    content: readFileSync(path.join(rootPath, relPath), 'utf8'),
    executable: relPath === INSTALLER_PATH,
    path: relPath,
  }))
  const releaseBranch = await openReleaseBranch({ env, parentSha, version })
  let sha: string
  try {
    sha = await commitViaGithubApi({
      baseTreeSha,
      branch: releaseBranch.branch,
      files,
      force: true,
      message: `chore(release): ${version}`,
      parentSha,
      repo: env.repo,
      token: env.token,
    })
  } catch (e) {
    if (releaseBranch.created) {
      await discardReleaseBranch(releaseBranch)
    }
    throw e
  }
  const pullRequest = await openReleasePullRequest(
    releaseBranch,
    lane,
    pairedVersion,
  )
  const closed = await closeSupersededReleasePullRequests(releaseBranch, lane)
  if (closed.length) {
    process.stdout.write(
      `[open-release-pr] closed superseded release PRs: ${closed.map(n => `#${n}`).join(', ')}\n`,
    )
  }
  process.stdout.write(
    `[open-release-pr] committed ${sha.slice(0, 7)} on ${releaseBranch.branch}, ` +
      `release PR: ${pullRequest.html_url}\n`,
  )
  const summaryPath = process.env['GITHUB_STEP_SUMMARY']
  if (summaryPath) {
    appendFileSync(
      summaryPath,
      `Release PR for ${version}${pairedVersion ? ` and ${pairedVersion}` : ''}: ${pullRequest.html_url}\n`,
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'commits the bump via the release App and opens the release PR into the release line',
  help: `Usage: node scripts/release/open-release-pr.mts --version <version>

  --version <version>  the version prepare.mts derived and wrote into the tree

  The publish-npm workflow runs this in its release-pr mode, after applying
  the bump to a clean checkout. It needs RELEASE_APP_TOKEN with contents:write
  and pull_requests:write, plus the GitHub Actions environment.`,
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
