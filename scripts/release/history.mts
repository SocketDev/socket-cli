import { execFile as execFileCallback } from 'node:child_process'
import { promisify } from 'node:util'

import { COMMIT_LOG_FORMAT, releaseVersionsForLine } from './version.mts'
import {
  readNpmReleaseVersion,
  readSeaRcVersion,
} from '../../src/sea/manifest.mts'

import type { SeaReleaseManifest } from '../../src/sea/manifest.mts'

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

function readVersions(manifest: SeaReleaseManifest) {
  return {
    version: readNpmReleaseVersion(manifest),
    seaRcVersion: readSeaRcVersion(manifest),
  }
}

/**
 * Map each tagged version that is not reachable from HEAD to the first-parent
 * commit that introduced the version in package.json. A squash merge can leave
 * the tag on the original bump commit outside the release line.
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
  const versionFields = ['version', 'seaRcVersion'] as const
  for (const sha of shas) {
    // eslint-disable-next-line no-await-in-loop
    const manifest = await readReleaseGit(cwd, ['show', `${sha}:package.json`])
    const current = readVersions(JSON.parse(manifest) as SeaReleaseManifest)
    const candidates = versionFields.flatMap(field => {
      const version = current[field]
      const tag = typeof version === 'string' ? wanted.get(version) : undefined
      return tag && !landed.has(tag) ? [{ field, tag }] : []
    })
    if (!candidates.length) {
      continue
    }

    // Each lane can carry a version introduced by an earlier commit.
    // eslint-disable-next-line no-await-in-loop
    const parentManifest = await readReleaseGit(cwd, [
      'show',
      `${sha}^:package.json`,
    ]).catch(() => '{}')
    const parent = readVersions(
      JSON.parse(parentManifest) as SeaReleaseManifest,
    )
    for (const { field, tag } of candidates) {
      if (parent[field] !== current[field]) {
        landed.set(tag, sha)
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
