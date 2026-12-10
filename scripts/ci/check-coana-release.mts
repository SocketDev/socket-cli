import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { isDeepStrictEqual } from 'node:util'

import { isMainModule } from '../lib/is-main-module.mts'
import { runMain } from '../lib/run-main.mts'
import {
  SNAPSHOT_DEPENDENCIES,
  swapVersionInSnapshot,
} from '../refresh/snapshots/dependencies.mts'

const MANIFEST = 'package.json'
const METADATA = 'package.json socket.build.dependencies.coana'

interface CoanaManifest {
  socket?: {
    build?: {
      dependencies?: { coana?: unknown }
    }
  }
}
const CACHE = 'src/vendor/coana-cache.generated.mjs'
const CACHE_HEADER =
  "// Generated from coana-package-manager's packages/coana-cache. Don't edit it here.\n"
const CHANGELOG = 'CHANGELOG.md'
const CHANGELOG_PREFIX = 'Updated the Coana CLI to v '
const RELEASE_VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u
const SHA256 = /^[0-9a-f]{64}$/u

function readRegularFile(root: string, filename: string): Buffer {
  const file = path.join(root, filename)
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`${filename} must be a regular file.`)
  }
  return readFileSync(file)
}

function parseManifest(contents: string, filename: string): CoanaManifest {
  try {
    return JSON.parse(contents) as CoanaManifest
  } catch (cause) {
    throw new Error(`${filename} must contain valid JSON.`, { cause })
  }
}

function parseMetadata(parsed: unknown, filename: string) {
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
  return { version, cacheSha256 }
}

function isUpgrade(version: string, previous: string): boolean {
  const oldParts = previous.split('.').map(part => BigInt(part))
  const newParts = version.split('.').map(part => BigInt(part))
  const firstChangedPart = newParts.findIndex((part, i) => part !== oldParts[i])
  return (
    firstChangedPart !== -1 &&
    newParts[firstChangedPart]! > oldParts[firstChangedPart]!
  )
}

function git(root: string, args: readonly string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' })
}

function readBaseFile(root: string, base: string, filename: string): string {
  return git(root, ['show', `${base}:${filename}`])
}

function assertDerivedFile(root: string, filename: string, expected: string) {
  if (!Buffer.from(expected).equals(readRegularFile(root, filename))) {
    throw new Error(
      `${filename} differs from the generated Coana release update.`,
    )
  }
}

export async function checkCoanaRelease({
  baseRef,
  releaseBranch,
  root,
}: {
  baseRef?: string | undefined
  releaseBranch?: string | undefined
  root: string
}): Promise<void> {
  const manifest = parseManifest(
    readRegularFile(root, MANIFEST).toString(),
    MANIFEST,
  )
  const dependencies = manifest?.socket?.build?.dependencies
  const metadata = parseMetadata(dependencies?.coana, METADATA)
  const { cacheSha256, version } = metadata
  const cache = readRegularFile(root, CACHE)
  const cacheHash = createHash('sha256').update(cache).digest('hex')
  if (cacheHash !== cacheSha256) {
    throw new Error(`${CACHE} does not match cacheSha256 in ${METADATA}.`)
  }
  if (cache.subarray(0, CACHE_HEADER.length).toString() !== CACHE_HEADER) {
    throw new Error(`${CACHE} is missing the generated cache header.`)
  }

  const branchVersion = /^coana-(.+)$/u.exec(releaseBranch ?? '')?.[1]
  if (branchVersion === undefined || !RELEASE_VERSION.test(branchVersion)) {
    return
  }
  if (branchVersion !== version) {
    throw new Error(`The Coana release branch must be coana-${version}.`)
  }
  if (!baseRef) {
    throw new Error(
      'Set COANA_BASE_REF to the base commit for a Coana release branch.',
    )
  }

  const base = git(root, [
    'rev-parse',
    '--verify',
    '--end-of-options',
    `${baseRef}^{commit}`,
  ]).trim()
  const snapshots = SNAPSHOT_DEPENDENCIES.coana.snapshots
  const allowed = new Set([MANIFEST, CACHE, CHANGELOG, ...snapshots])
  const tracked = git(root, [
    'diff',
    '--name-only',
    '--no-renames',
    '--ignore-submodules=none',
    '-z',
    base,
    '--',
  ])
  const untracked = git(root, [
    'ls-files',
    '--others',
    '--exclude-standard',
    '-z',
  ])
  const changed = new Set([...tracked.split('\0'), ...untracked.split('\0')])
  changed.delete('')
  const unexpected = [...changed].filter(filename => !allowed.has(filename))
  if (unexpected.length) {
    throw new Error(
      `Unexpected files in the Coana release update: ${unexpected.map(filename => JSON.stringify(filename)).join(', ')}.`,
    )
  }

  const baseManifest = parseManifest(
    readBaseFile(root, base, MANIFEST),
    `${base}:${MANIFEST}`,
  )
  const baseDependencies = baseManifest?.socket?.build?.dependencies
  const previous = parseMetadata(baseDependencies?.coana, `${base}:${METADATA}`)
  if (!changed.has(MANIFEST) || !isUpgrade(version, previous.version)) {
    throw new Error(`${METADATA} must upgrade Coana from ${previous.version}.`)
  }

  delete dependencies?.coana
  delete baseDependencies?.coana
  if (!isDeepStrictEqual(manifest, baseManifest)) {
    throw new Error(
      `Only socket.build.dependencies.coana may change in ${MANIFEST}.`,
    )
  }

  const { parseArgs } = await import('../release/add-unreleased.mts')
  const { addUnreleasedEntry } = await import('../release/changelog.mts')
  const { entry, replacePrefix, section } = parseArgs([
    '--replace-prefix',
    CHANGELOG_PREFIX,
    `${CHANGELOG_PREFIX}\`${version}\`.`,
  ])
  assertDerivedFile(
    root,
    CHANGELOG,
    addUnreleasedEntry({
      changelog: readBaseFile(root, base, CHANGELOG),
      entry,
      replacePrefix,
      section,
    }),
  )
  for (const filename of snapshots) {
    const original = readBaseFile(root, base, filename)
    assertDerivedFile(
      root,
      filename,
      swapVersionInSnapshot(original, previous.version, version),
    )
  }
}

if (isMainModule(import.meta.url)) {
  runMain(
    () =>
      checkCoanaRelease({
        baseRef: process.env['COANA_BASE_REF'],
        releaseBranch: process.env['COANA_RELEASE_BRANCH'],
        root: process.cwd(),
      }),
    {
      describe:
        'Verifies the Coana release inputs and generated release branch changes',
      help: 'Usage: node scripts/ci/check-coana-release.mts\n\nSet COANA_RELEASE_BRANCH and COANA_BASE_REF to check a coana-<version> branch against its base commit.',
    },
  )
}
