import { execFileSync } from 'node:child_process'

import { readPublishedVersions } from './npm-history.mts'
import { releasePackagesForVersion } from './packages.mts'
import { readSeaRcVersion } from '../../src/sea/manifest.mts'

import type { SeaReleaseManifest } from '../../src/sea/manifest.mts'

export function nextPrereleaseVersion(
  policy: { versionHint: string; identifier: string },
  consumed: readonly string[],
): string {
  const prefix = `${policy.versionHint}-${policy.identifier}.`
  let highest = 0n
  for (const version of consumed) {
    if (!version.startsWith(prefix)) {
      continue
    }
    const sequence = version.slice(prefix.length)
    if (/^(?:0|[1-9]\d*)$/u.test(sequence) && BigInt(sequence) > highest) {
      highest = BigInt(sequence)
    }
  }
  return prefix + String(highest + 1n)
}

export function assertNextNativeVersion(
  candidate: string,
  core: string,
  consumed: readonly string[],
): void {
  if (consumed.includes(core)) {
    throw new Error(`Stable ${core} is already published or reserved.`)
  }
  const expected = nextPrereleaseVersion(
    { versionHint: core, identifier: 'rc' },
    consumed,
  )
  if (candidate !== expected) {
    throw new Error(
      `Next eligible native RC is ${expected}; requested ${candidate}.`,
    )
  }
}

export async function verifyNativeSequence(
  candidate: string,
  repository: string,
  reservedSha?: string,
): Promise<void> {
  const manifest = JSON.parse(
    execFileSync(
      'gh',
      [
        'api',
        `repos/${repository}/contents/package.json?ref=v1.x`,
        '-H',
        'Accept: application/vnd.github.raw+json',
      ],
      { encoding: 'utf8' },
    ),
  ) as SeaReleaseManifest
  const prepared = readSeaRcVersion(manifest)
  if (prepared !== candidate) {
    throw new Error(
      `Current v1.x prepares ${prepared}; requested ${candidate}.`,
    )
  }
  const match = /^(2\.\d+\.\d+)-rc\.(?:0|[1-9]\d*)$/u.exec(candidate)
  if (!match) {
    throw new Error(`Invalid native RC: ${candidate}`)
  }
  const core = match[1]!
  const tagRefs = execFileSync(
    'git',
    [
      'ls-remote',
      '--refs',
      '--tags',
      `https://github.com/${repository}.git`,
      `refs/tags/v${core}*`,
    ],
    { encoding: 'utf8' },
  )
  if (
    reservedSha &&
    !tagRefs.split('\n').includes(`${reservedSha}\trefs/tags/v${candidate}`)
  ) {
    throw new Error('The original release reservation changed.')
  }
  const reserved = tagRefs
    .trim()
    .split('\n')
    .filter(
      line =>
        !reservedSha || line !== `${reservedSha}\trefs/tags/v${candidate}`,
    )
    .map(line => line.split('refs/tags/v')[1] ?? '')
  const published = await Promise.all(
    releasePackagesForVersion(candidate).map(name =>
      readPublishedVersions(name),
    ),
  )
  const consumed = reserved.concat(...published)
  assertNextNativeVersion(candidate, core, consumed)
  console.log(`Confirmed ${candidate} is the next eligible native RC.`)
}
