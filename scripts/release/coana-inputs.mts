import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import path from 'node:path'

import {
  SNAPSHOT_DEPENDENCIES,
  swapVersionInSnapshot,
} from '../refresh/snapshots/dependencies.mts'

import type { Buffer } from 'node:buffer'

export const MANIFEST = 'package.json'
export const METADATA = 'package.json socket.build.dependencies.coana'

interface CoanaManifest {
  socket?: {
    build?: {
      dependencies?: { coana?: unknown }
    }
  }
}
export const CACHE = 'src/vendor/coana-cache.generated.mjs'
const CACHE_HEADER =
  "// Generated from coana-package-manager's packages/coana-cache. Don't edit it here.\n"
export const CHANGELOG = 'CHANGELOG.md'
const CHANGELOG_PREFIX = 'Updated the Coana CLI to v '
export const RELEASE_VERSION =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u
const SHA256 = /^[0-9a-f]{64}$/u

export function readRegularFile(root: string, filename: string): Buffer {
  const file = path.join(root, filename)
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`${filename} must be a regular file.`)
  }
  return readFileSync(file)
}

export function parseManifest(
  contents: string,
  filename: string,
): CoanaManifest {
  try {
    return JSON.parse(contents) as CoanaManifest
  } catch (cause) {
    throw new Error(`${filename} must contain valid JSON.`, { cause })
  }
}

export function parseMetadata(parsed: unknown, filename: string) {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${filename} must contain a metadata object.`)
  }
  const { cacheSha256, sha256, size, version } = parsed as Record<
    string,
    unknown
  >
  if (typeof version !== 'string' || !RELEASE_VERSION.test(version)) {
    throw new Error(`${filename} version must be a plain X.Y.Z release.`)
  }
  if (typeof sha256 !== 'string' || !SHA256.test(sha256)) {
    throw new Error(`${filename} sha256 must be a lowercase SHA-256 digest.`)
  }
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0) {
    throw new Error(`${filename} size must be a positive safe integer.`)
  }
  if (typeof cacheSha256 !== 'string' || !SHA256.test(cacheSha256)) {
    throw new Error(
      `${filename} cacheSha256 must be a lowercase SHA-256 digest.`,
    )
  }
  if (Object.keys(parsed).length !== 4) {
    throw new Error(`${filename} has unexpected metadata fields.`)
  }
  return { version, sha256, size, cacheSha256 }
}

export function isUpgrade(version: string, previous: string): boolean {
  const oldParts = previous.split('.').map(part => BigInt(part))
  const newParts = version.split('.').map(part => BigInt(part))
  const firstChangedPart = newParts.findIndex((part, i) => part !== oldParts[i])
  return (
    firstChangedPart !== -1 &&
    newParts[firstChangedPart]! > oldParts[firstChangedPart]!
  )
}

export function cacheSha256(cache: Buffer): string {
  if (cache.subarray(0, CACHE_HEADER.length).toString() !== CACHE_HEADER) {
    throw new Error(`${CACHE} is missing the generated cache header.`)
  }
  return createHash('sha256').update(cache).digest('hex')
}

export function parseReleasePin(
  contents: string,
  version: string,
  cache: Buffer,
) {
  const release = JSON.parse(contents) as {
    schemaVersion?: unknown
    version?: unknown
    components?: { cli?: { sha256?: unknown; size?: unknown } }
  }
  if (release?.schemaVersion !== 1 || release.version !== version) {
    throw new Error(
      `Expected a Coana release manifest for ${version} (schema 1).`,
    )
  }
  return parseMetadata(
    {
      version,
      sha256: release.components?.cli?.sha256,
      size: release.components?.cli?.size,
      cacheSha256: cacheSha256(cache),
    },
    'Coana release manifest',
  )
}

export const SNAPSHOTS = SNAPSHOT_DEPENDENCIES.coana.snapshots

export async function deriveReleaseFiles(
  read: (filename: string) => string,
  previous: string,
  version: string,
): Promise<Map<string, string>> {
  const { addUnreleasedEntry } = await import('./changelog.mts')
  const files = new Map<string, string>()
  files.set(
    CHANGELOG,
    addUnreleasedEntry({
      changelog: read(CHANGELOG),
      entry: `${CHANGELOG_PREFIX}\`${version}\`.`,
      replacePrefix: CHANGELOG_PREFIX,
      section: 'Changed',
    }),
  )
  for (let i = 0; i < SNAPSHOTS.length; i += 1) {
    const snapshot = SNAPSHOTS[i]!
    try {
      files.set(
        snapshot,
        swapVersionInSnapshot(read(snapshot), previous, version),
      )
    } catch (cause) {
      throw new Error(
        `${snapshot}: Could not update the Coana version. Fix the base help snapshot before retrying the bump.`,
        { cause },
      )
    }
  }
  return files
}
