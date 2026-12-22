import semver from 'semver'

import { parseUrl } from '../url.mts'

export const COANA_BUCKET_URL =
  'https://storage.googleapis.com/socket-coana-cli/'

const SHA256_REGEXP = /^[0-9a-f]{64}$/

export type CoanaComponent = {
  sha256: string
  size: number
  url: URL
}

export type CoanaArtifacts = {
  cli: CoanaComponent
  version: string
}

export function coanaArchiveUrl(sha256: string): string {
  return `${COANA_BUCKET_URL}objects/${sha256}.tar.gz`
}

export function coanaArtifactsRequest(org: string, version: string) {
  return {
    path: `orgs/${encodeURIComponent(org)}/coana-cli/artifacts`,
    body: { components: ['cli'], version },
    method: 'POST' as const,
  }
}

export function parseCoanaArtifacts(
  value: unknown,
): CoanaArtifacts | undefined {
  const { components, version } = (value ?? {}) as {
    components?: { cli?: { sha256?: unknown; size?: unknown; url?: unknown } }
    version?: unknown
  }
  const { sha256, size, url } = components?.cli ?? {}
  const parsedUrl = typeof url === 'string' ? parseUrl(url) : null
  if (
    typeof version !== 'string' ||
    !semver.valid(version) ||
    typeof sha256 !== 'string' ||
    !SHA256_REGEXP.test(sha256) ||
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    // apiFetch speaks only https.
    parsedUrl?.protocol !== 'https:'
  ) {
    return undefined
  }
  return { cli: { sha256, size, url: parsedUrl }, version }
}
