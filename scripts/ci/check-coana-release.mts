import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import process from 'node:process'
import { isDeepStrictEqual } from 'node:util'

import { isMainModule } from '../lib/is-main-module.mts'
import { runMain } from '../lib/run-main.mts'
import {
  CACHE,
  CHANGELOG,
  MANIFEST,
  METADATA,
  RELEASE_VERSION,
  SNAPSHOTS,
  cacheSha256,
  deriveReleaseFiles,
  isUpgrade,
  parseManifest,
  parseMetadata,
  readRegularFile,
} from '../release/coana-inputs.mts'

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
  const { version } = metadata
  if (cacheSha256(readRegularFile(root, CACHE)) !== metadata.cacheSha256) {
    throw new Error(`${CACHE} does not match cacheSha256 in ${METADATA}.`)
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
  const allowed = new Set([MANIFEST, CACHE, CHANGELOG, ...SNAPSHOTS])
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

  const derived = await deriveReleaseFiles(
    filename => readBaseFile(root, base, filename),
    previous.version,
    version,
  )
  for (const [filename, contents] of derived) {
    assertDerivedFile(root, filename, contents)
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
