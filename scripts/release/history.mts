import { execFile as execFileCallback } from 'node:child_process'
import { promisify } from 'node:util'

import { COMMIT_LOG_FORMAT, releaseVersionsForLine } from './version.mts'

const execFile = promisify(execFileCallback)

export interface ReleaseHistory {
  // Where the changelog range starts: the newest landed release's tag, or the
  // commit that landed it when the tag sits off the release line.
  readonly anchorRef: string | undefined
  readonly reservedVersions: readonly string[]
  readonly tagVersions: readonly string[]
}

async function readReleaseGit(
  cwd: string,
  args: readonly string[],
): Promise<string> {
  const { stdout } = await execFile('git', [...args], {
    cwd,
    maxBuffer: 64 * 1024 * 1024,
    timeout: 30_000,
  })
  return stdout
}

/**
 * Map each tagged version that is not reachable from HEAD to the first-parent
 * commit that recorded the version in package.json. A squash merge lands a release bump
 * under a new SHA, which leaves the tag on a commit outside the release line.
 */
async function findSquashLandedReleases(
  cwd: string,
  unreachableTags: readonly string[],
): Promise<Map<string, string>> {
  const landed = new Map<string, string>()
  const wanted = new Map(
    unreachableTags.map(tag => [tag.replace(/^v/, ''), tag]),
  )
  if (!wanted.size) {
    return landed
  }
  const shas = (
    await readReleaseGit(cwd, [
      'log',
      '--first-parent',
      '--format=%H',
      '-G',
      '"(version|socketCliPrereleaseVersion)":',
      'HEAD',
      '--',
      'package.json',
    ])
  )
    .split('\n')
    .filter(Boolean)
  for (const sha of shas) {
    // eslint-disable-next-line no-await-in-loop
    const manifest = await readReleaseGit(cwd, ['show', `${sha}:package.json`])
    const { socketCliPrereleaseVersion, version } = JSON.parse(manifest) as {
      version?: string
      socketCliPrereleaseVersion?: string
    }
    const versionTag = version ? wanted.get(version) : undefined
    if (versionTag && !landed.has(versionTag)) {
      landed.set(versionTag, sha)
    }
    const nativeTag = socketCliPrereleaseVersion
      ? wanted.get(socketCliPrereleaseVersion)
      : undefined
    if (nativeTag && !landed.has(nativeTag)) {
      // A later stable-only bump may still record the previous RC.
      // eslint-disable-next-line no-await-in-loop
      const parentManifest = await readReleaseGit(cwd, [
        'show',
        `${sha}^:package.json`,
      ]).catch(() => '{}')
      const parent = JSON.parse(parentManifest) as {
        socketCliPrereleaseVersion?: string
      }
      if (parent.socketCliPrereleaseVersion !== socketCliPrereleaseVersion) {
        landed.set(nativeTag, sha)
      }
    }
    if (landed.size === wanted.size) {
      break
    }
  }
  return landed
}

export async function readReleaseHistory(
  cwd: string,
  manifestVersion: string,
  releaseMajor?: number,
  publishedVersion?: string,
): Promise<ReleaseHistory> {
  const [allTags, landedTags] = await Promise.all([
    readReleaseGit(cwd, ['tag', '--list', 'v*']),
    readReleaseGit(cwd, ['tag', '--merged', 'HEAD', '--list', 'v*']),
  ])
  const allTagNames = allTags.trim().split('\n').filter(Boolean)
  const landedTagNames = landedTags.trim().split('\n').filter(Boolean)
  const reservedVersions = releaseVersionsForLine(
    allTagNames,
    manifestVersion,
    releaseMajor,
  )
  const reachableTags = releaseVersionsForLine(
    landedTagNames,
    manifestVersion,
    releaseMajor,
  )
  const publishedTag = publishedVersion ? `v${publishedVersion}` : undefined
  const squashLanded = await findSquashLandedReleases(
    cwd,
    [...reservedVersions, ...(publishedTag ? [publishedTag] : [])].filter(
      tag => !landedTagNames.includes(tag),
    ),
  )
  const tagVersions = [...reachableTags, ...squashLanded.keys()]
  const anchorTag = publishedTag
  if (anchorTag && !allTagNames.includes(anchorTag)) {
    throw new Error(
      `Published release ${publishedVersion} has no matching git tag. Refusing to generate a partial changelog.`,
    )
  }
  const anchorLanded = anchorTag
    ? (squashLanded.get(anchorTag) ??
      (landedTagNames.includes(anchorTag) ? anchorTag : undefined))
    : undefined
  if (anchorTag && !anchorLanded) {
    throw new Error(
      `Published release ${publishedVersion} is not reachable from this branch. Refusing to generate a partial changelog.`,
    )
  }
  return {
    anchorRef: anchorLanded,
    reservedVersions,
    tagVersions,
  }
}

export async function readReleaseCommits(
  cwd: string,
  anchorRef: string | undefined,
): Promise<string> {
  const range = anchorRef ? `${anchorRef}..HEAD` : 'HEAD'
  return await readReleaseGit(cwd, [
    'log',
    range,
    `--format=${COMMIT_LOG_FORMAT}`,
  ])
}

export async function readTaggedPrereleaseVersions(
  cwd: string,
  versionHint: string,
  identifier: string,
): Promise<string[]> {
  const prefix = `${versionHint}-${identifier}.`
  return (await readReleaseGit(cwd, ['tag', '--list', `v${prefix}*`]))
    .split('\n')
    .filter(Boolean)
    .map(tag => tag.replace(/^v/u, ''))
}
