import semver from 'semver'

import { ReleaseRegistryError, readRegistryDocument } from './npm-history.mts'
import { RELEASE_PACKAGES, releasePackagesForVersion } from './packages.mts'
import { matchesReleasePolicy } from '../../src/sea/version.mts'

import type { ReleasePolicy } from '../../src/sea/version.mts'

export { RELEASE_PACKAGES }

export { readPublishedVersions, ReleaseRegistryError } from './npm-history.mts'

export async function readPublishedVersion(
  name: string,
  fetcher: typeof fetch = fetch,
): Promise<string | undefined> {
  const document = await readRegistryDocument(name, undefined, fetcher)
  if (!document) {
    return undefined
  }
  const tags = document['dist-tags']
  if (tags && typeof tags === 'object' && !Array.isArray(tags)) {
    const latest = (tags as Record<string, unknown>)['latest']
    if (typeof latest === 'string' && semver.valid(latest) === latest) {
      return latest
    }
  }
  throw new ReleaseRegistryError(
    'REGISTRY_INVALID_RESPONSE',
    name,
    'a missing or invalid latest version',
    200,
  )
}

export interface ReleaseRegistryPreflight {
  readonly packages: readonly string[]
  readonly version: string
}

export async function assertReleaseVersionsAvailable(
  version: string,
  fetcher: typeof fetch = fetch,
  policy?: ReleasePolicy,
): Promise<ReleaseRegistryPreflight> {
  const prereleasePolicy =
    policy?.mode === 'prerelease-only' ? policy : undefined
  const onPrereleaseMajor =
    prereleasePolicy !== undefined &&
    semver.parse(version)?.major ===
      Number(prereleasePolicy.versionHint.split('.')[0])
  const allowedVersion = prereleasePolicy
    ? onPrereleaseMajor
      ? matchesReleasePolicy(version, prereleasePolicy)
      : semver.parse(version)?.major === 1 &&
        semver.valid(version) === version &&
        !semver.prerelease(version)
    : semver.valid(version) === version && !semver.prerelease(version)
  if (!allowedVersion) {
    throw new TypeError(
      '[release] invalid release version.\n' +
        '  Where: release:preflight --version.\n' +
        `  Saw: ${version}; wanted a version allowed by the release policy.\n` +
        '  Fix: pass --version with the bump step version.',
    )
  }
  const packages = releasePackagesForVersion(version)
  const results = await Promise.allSettled(
    packages.map(async name => {
      const document = await readRegistryDocument(name, version, fetcher)
      if (!document) {
        return
      }
      if (document['name'] !== name || document['version'] !== version) {
        throw new ReleaseRegistryError(
          'REGISTRY_INVALID_RESPONSE',
          `${name}@${version}`,
          'a mismatched version document',
          200,
        )
      }
      throw new ReleaseRegistryError(
        'VERSION_ALREADY_PUBLISHED',
        `${name}@${version}`,
        'an existing package version',
        200,
      )
    }),
  )
  for (const result of results) {
    if (result.status === 'rejected') {
      throw result.reason
    }
  }
  return { packages, version }
}
