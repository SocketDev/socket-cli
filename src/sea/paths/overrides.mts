import semver from 'semver'

export const SEA_OVERRIDES = 'resources/optimize'
export const SEA_OVERRIDE_INDEX = 'index.json'

export type EmbeddedOverride = {
  name: string
  version: string
  file: string
  integrity: string
  sha1: string
  license: string
  bin?: Record<string, string>
  upstreamCompatRange?: string
}

export function acceptsUpstreamVersion(
  pkg: EmbeddedOverride,
  version: unknown,
): boolean {
  return (
    pkg.upstreamCompatRange === undefined ||
    (typeof version === 'string' &&
      semver.satisfies(version, pkg.upstreamCompatRange))
  )
}
