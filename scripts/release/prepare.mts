#!/usr/bin/env node
/**
 * @file Prepares the next version and changelog from landed commits. A separate
 *   job commits these files and opens the PR without running installed code
 *   alongside the release App token.
 *
 *   Usage:
 *     node scripts/release/prepare.mts [--dry-run] [--release-as major|minor|patch]
 */

import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import {
  changelogHeading,
  generateChangelogSection,
  promoteChangelog,
  repoBaseUrl,
} from './changelog.mts'
import {
  readReleaseCommits,
  readReleaseHistory,
  readTaggedPrereleaseVersions,
} from './history.mts'
import { INSTALLER_PATH, pinInstallerVersion } from './installer-version.mts'
import { readPublishedVersion, readPublishedVersions } from './registry.mts'
import { requireReleaseLane } from './release-branch.mts'
import {
  deriveNextVersion,
  maxPrereleaseVersion,
  maxReleaseVersion,
  nextPrereleaseVersion,
  parseConventionalCommits,
  releaseVersionsForLine,
} from './version.mts'
import {
  nativeReleaseVersionChanged,
  readReleasePolicy,
} from '../../src/sea/version.mts'
import { isMainModule } from '../lib/is-main-module.mts'
import { runMain } from '../lib/run-main.mts'

import type { ConventionalCommit } from './version.mts'
import type { ScriptMeta } from '../lib/run-main.mts'

const rootPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
)

const STABLE_RELEASE_MAJOR = 1

const VERSION_FIELD_PATTERN = /("version":\s*")[^"]+(")/

interface PackageJsonShape {
  name?: string | undefined
  repository?: { url?: string | undefined } | string | undefined
  version?: string | undefined
  socketCliPrereleaseVersion?: string | undefined
}

function log(message: string): void {
  process.stdout.write(`[prepare] ${message}\n`)
}

function readPackageJson(root: string): {
  parsed: PackageJsonShape
  raw: string
} {
  const raw = readFileSync(path.join(root, 'package.json'), 'utf8')
  return { parsed: JSON.parse(raw) as PackageJsonShape, raw }
}

/**
 * Rewrite only the manifest's own top-level `version` field, leaving every other
 * byte — key order, indentation, trailing newline — untouched, so the bump diff
 * is the one line a reviewer expects.
 */
export function writeManifestVersion(raw: string, version: string): string {
  // Test for the field before replacing: a manifest already sitting on
  // `version` rewrites to itself, and comparing output to input cannot tell
  // that no-op apart from a missing field.
  if (!VERSION_FIELD_PATTERN.test(raw)) {
    throw new Error(
      '[prepare] could not rewrite the package.json version field.\n' +
        '  Where: the root package.json, during release preparation.\n' +
        '  Saw: no top-level `"version": "…"` line; wanted exactly one to replace.\n' +
        '  Fix: restore the version field, then re-dispatch.',
    )
  }
  return raw.replace(
    VERSION_FIELD_PATTERN,
    (_m, pre: string, post: string) => `${pre}${version}${post}`,
  )
}

export function writePairedPrerelease(raw: string, version: string): string {
  const field = `"socketCliPrereleaseVersion": "${version}"`
  const existing = /"socketCliPrereleaseVersion":\s*"[^"]*"/u
  if (existing.test(raw)) {
    return raw.replace(existing, field)
  }
  return raw.replace(
    VERSION_FIELD_PATTERN,
    (match, _pre, _post, offset: number) => {
      const prefix = raw.slice(raw.lastIndexOf('\n', offset) + 1, offset)
      const separator = /^\s+$/u.test(prefix) ? `\n${prefix}` : ''
      return `${match},${separator}${field}`
    },
  )
}

function emitOutputs(outputs: Record<string, string>): void {
  const outputPath = process.env['GITHUB_OUTPUT']
  if (!outputPath) {
    return
  }
  const lines = Object.entries(outputs).map(([key, value]) => `${key}=${value}`)
  appendFileSync(outputPath, `${lines.join('\n')}\n`)
}

function parseArgs(argv: readonly string[]): {
  dryRun: boolean
  releaseAs: string | undefined
} {
  let releaseAs: string | undefined
  const dryRun = argv.includes('--dry-run')
  const index = argv.indexOf('--release-as')
  if (index !== -1) {
    releaseAs = argv[index + 1]
  }
  return { dryRun, releaseAs }
}

export function prepareStableChangelog(opts: {
  changelog: string
  commits: readonly ConventionalCommit[]
  date: string
  repositoryUrl?: string | undefined
  version: string
}) {
  const heading = changelogHeading(
    opts.version,
    opts.date,
    repoBaseUrl(opts.repositoryUrl),
  )
  return promoteChangelog({
    changelog: opts.changelog,
    derivedSection: generateChangelogSection({
      commits: opts.commits,
      heading,
    }),
    heading,
  })
}

export function refreshReleaseSnapshots(root: string): void {
  execFileSync(
    process.execPath,
    ['scripts/test/native.mts', '--build', '.native.test.mts', '--update'],
    { cwd: root, stdio: 'inherit' },
  )
}

async function main(
  argv = process.argv.slice(2),
  root = rootPath,
  refreshSnapshots = refreshReleaseSnapshots,
): Promise<void> {
  const { dryRun, releaseAs } = parseArgs(argv)
  const laneValue = process.env['SOCKET_CLI_RELEASE_LANE']
  const releaseLane = laneValue ? requireReleaseLane(laneValue) : undefined
  const manifest = readPackageJson(root)
  const releasePolicy = readReleasePolicy(root)
  const manifestVersion = manifest.parsed.version ?? '0.0.0'
  const prereleasePolicy =
    releasePolicy.mode === 'prerelease-only' ? releasePolicy : undefined
  const prereleaseMajor = prereleasePolicy
    ? Number(prereleasePolicy.versionHint.split('.')[0])
    : undefined

  let releaseMajor: number | undefined
  if (releaseLane === 'v2-rc') {
    if (prereleaseMajor === undefined) {
      throw new Error('The v2-rc lane requires a prerelease-only policy.')
    }
    releaseMajor = prereleaseMajor
  } else if (releaseLane) {
    releaseMajor = STABLE_RELEASE_MAJOR
  } else {
    const legacyMajor = process.env['SOCKET_CLI_RELEASE_MAJOR']
    if (legacyMajor) {
      releaseMajor = Number.parseInt(legacyMajor, 10)
      if (
        !Number.isInteger(releaseMajor) ||
        releaseMajor < 1 ||
        String(releaseMajor) !== legacyMajor
      ) {
        throw new Error(
          `SOCKET_CLI_RELEASE_MAJOR must be a positive integer; received ${legacyMajor}`,
        )
      }
    }
  }

  const selectedReleaseMajor =
    releaseMajor ?? Number(manifestVersion.split('.')[0])
  const prereleaseTrack =
    releaseLane === 'v2-rc' ||
    (releaseLane === undefined && selectedReleaseMajor === prereleaseMajor)
      ? prereleasePolicy
      : undefined
  const pairedTrack =
    !prereleaseTrack &&
    selectedReleaseMajor === STABLE_RELEASE_MAJOR &&
    releaseLane !== 'v1.x'
      ? prereleasePolicy
      : undefined
  const nativeTrack = prereleaseTrack ?? pairedTrack
  const [publishedVersion, publishedVersions, taggedPrereleases] =
    await Promise.all([
      manifest.parsed.name
        ? readPublishedVersion(manifest.parsed.name)
        : undefined,
      manifest.parsed.name
        ? readPublishedVersions(manifest.parsed.name)
        : Promise.resolve([]),
      nativeTrack
        ? readTaggedPrereleaseVersions(
            root,
            nativeTrack.versionHint,
            nativeTrack.identifier,
          )
        : Promise.resolve([]),
    ])
  const trackPublishedVersion = prereleaseTrack
    ? maxPrereleaseVersion(
        publishedVersions,
        `${prereleaseTrack.versionHint}-${prereleaseTrack.identifier}.`,
      )
    : undefined
  const stableLineBaseline = maxReleaseVersion(
    releaseVersionsForLine(
      publishedVersions,
      manifestVersion,
      prereleaseTrack ? STABLE_RELEASE_MAJOR : selectedReleaseMajor,
    ),
  )
  const latestStableBaseline = prereleaseTrack
    ? maxReleaseVersion(publishedVersions)
    : undefined
  const changelogBaseline =
    trackPublishedVersion ?? stableLineBaseline ?? latestStableBaseline
  if (publishedVersions.length > 0 && !changelogBaseline) {
    throw new Error(
      `[prepare] npm has published versions, but none can anchor the ${selectedReleaseMajor}.x changelog. Refusing to use all history.`,
    )
  }
  const history = await readReleaseHistory(
    root,
    manifestVersion,
    releaseMajor,
    changelogBaseline,
  )
  log(
    `npm latest ${publishedVersion ?? '(none)'}; ` +
      `${history.tagVersions.length} landed release tag(s); ` +
      `${history.reservedVersions.length} reserved tag(s); ` +
      `manifest ${manifestVersion}; release major ${releaseMajor ?? 'from manifest'}.`,
  )
  const commitsRaw = await readReleaseCommits(root, history.anchorRef)
  const commits = parseConventionalCommits(commitsRaw)
  const stableDerived = deriveNextVersion({
    commits,
    manifestVersion,
    releaseMajor,
    publishedVersion,
    releaseAs,
    reservedVersions: history.reservedVersions,
    tagVersions: history.tagVersions,
  })
  const derived = prereleaseTrack
    ? {
        ...stableDerived,
        version: nextPrereleaseVersion(prereleaseTrack, [
          ...publishedVersions,
          ...taggedPrereleases,
        ]),
        reason: `prerelease-only policy (${prereleaseTrack.identifier})`,
      }
    : stableDerived
  if (!prereleaseTrack && derived.level === 'major' && !releaseAs) {
    throw new Error(
      `[prepare] a breaking change is in the release range, so the level is major.\n` +
        `  Where: the commits between v${derived.base} and HEAD.\n` +
        `  Saw: a derived MAJOR bump; wanted a human to name it — a major is never derived.\n` +
        `  Fix: re-dispatch with release-as set to major to confirm, or minor/patch to override.`,
    )
  }
  log(`${derived.base} → ${derived.version} (${derived.reason}).`)

  const pairedVersion = pairedTrack
    ? nextPrereleaseVersion(pairedTrack, [
        ...publishedVersions,
        ...taggedPrereleases,
      ])
    : undefined
  if (
    pairedVersion &&
    pairedVersion === manifest.parsed.socketCliPrereleaseVersion
  ) {
    throw new Error(
      `[prepare] Native RC ${pairedVersion} is already prepared. A paired release needs two new versions. ` +
        'Use v1.x to prepare the stable release or v2-rc to publish the prepared RC.',
    )
  }

  const changelogPath = path.join(root, 'CHANGELOG.md')
  const promoted = prereleaseTrack
    ? undefined
    : prepareStableChangelog({
        changelog: readFileSync(changelogPath, 'utf8'),
        commits,
        date: new Date().toISOString().slice(0, 10),
        repositoryUrl:
          typeof manifest.parsed.repository === 'string'
            ? manifest.parsed.repository
            : manifest.parsed.repository?.url,
        version: derived.version,
      })
  if (promoted) {
    log(`changelog section taken from the ${promoted.source} entries.`)
  }

  let rawManifest =
    prereleaseTrack &&
    manifestVersion.startsWith(`${STABLE_RELEASE_MAJOR}.`) &&
    !manifestVersion.includes('-')
      ? writePairedPrerelease(manifest.raw, derived.version)
      : writeManifestVersion(manifest.raw, derived.version)
  if (pairedVersion) {
    rawManifest = writePairedPrerelease(rawManifest, pairedVersion)
    log(`paired native prerelease ${pairedVersion}.`)
  }

  const nextManifest: PackageJsonShape = JSON.parse(rawManifest)
  const nativeVersionChanged = nativeReleaseVersionChanged(
    manifest.parsed,
    nextManifest,
    releasePolicy,
  )
  if (
    prereleaseTrack &&
    (manifestVersion === derived.version ||
      manifest.parsed.socketCliPrereleaseVersion === derived.version)
  ) {
    log(`${derived.version} is already prepared. Select it in publish mode.`)
    emitOutputs({ version: derived.version, 'already-prepared': 'true' })
    return
  }
  const outputs = {
    version: derived.version,
    ...(pairedVersion ? { 'paired-version': pairedVersion } : {}),
  }
  if (dryRun) {
    log(`dry run — would release ${derived.version}. Nothing written.`)
    if (promoted) {
      process.stdout.write(`${promoted.section}\n`)
    }
    if (nativeVersionChanged) {
      log('Would build the native CLI and refresh its terminal snapshots.')
    }
    emitOutputs(outputs)
    return
  }

  writeFileSync(path.join(root, 'package.json'), rawManifest)
  if (promoted) {
    writeFileSync(changelogPath, promoted.changelog)
  }
  if (nativeVersionChanged) {
    const installer = path.join(root, INSTALLER_PATH)
    const pinned = pinInstallerVersion(
      readFileSync(installer, 'utf8'),
      pairedVersion ?? derived.version,
    )
    writeFileSync(installer, pinned)
    refreshSnapshots(root)
  }
  log(
    `wrote ${derived.version} to package.json${promoted ? ' and CHANGELOG.md' : ''}.`,
  )
  emitOutputs(outputs)
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'prepares the next release version and changelog from landed commits',
  help: `Usage: node scripts/release/prepare.mts [flags]

  --dry-run                       derive and print the version without writing
                                  package.json or CHANGELOG.md
  --release-as major|minor|patch  force the bump level instead of deriving it
                                  from the conventional commits

  SOCKET_CLI_RELEASE_LANE         select paired, v1.x, or v2-rc
  SOCKET_CLI_RELEASE_MAJOR        legacy major selector

  The publish-npm workflow runs this in its release-pr mode. It only edits
  the working tree, so a local run is safe to inspect and discard.`,
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}

export { main as prepareRelease }
