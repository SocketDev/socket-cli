import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { isDeepStrictEqual, parseArgs } from 'node:util'

import {
  CACHE,
  MANIFEST,
  METADATA,
  deriveReleaseFiles,
  isUpgrade,
  parseManifest,
  parseMetadata,
  parseReleasePin,
  readRegularFile,
} from './coana-inputs.mts'
import { checkCoanaRelease } from '../ci/check-coana-release.mts'
import { isMainModule } from '../lib/is-main-module.mts'
import { runMain } from '../lib/run-main.mts'

import type { Buffer } from 'node:buffer'

export async function bumpCoanaRelease({
  cache,
  release,
  root,
  version,
}: {
  cache: Buffer
  release: string
  root: string
  version: string
}): Promise<{ previousVersion: string; updated: boolean }> {
  const status = execFileSync(
    'git',
    [
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
      '--ignore-submodules=none',
    ],
    { cwd: root, encoding: 'utf8' },
  )
  if (status) {
    throw new Error('Start the Coana bump from a clean checkout.')
  }

  const manifest = parseManifest(
    readRegularFile(root, MANIFEST).toString(),
    MANIFEST,
  )
  const dependencies = manifest?.socket?.build?.dependencies
  const previous = parseMetadata(dependencies?.coana, METADATA)
  const pin = parseReleasePin(release, version, cache)
  const previousVersion = previous.version
  if (previousVersion === version) {
    if (
      !isDeepStrictEqual(pin, previous) ||
      !readRegularFile(root, CACHE).equals(cache)
    ) {
      throw new Error(
        `Coana ${version} is already pinned, but its pin or cache differs from the release artifacts.`,
      )
    }
    return { previousVersion, updated: false }
  }
  if (!isUpgrade(version, previousVersion)) {
    throw new Error(`Coana ${version} must be newer than ${previousVersion}.`)
  }

  const files = new Map<string, string | Buffer>(
    await deriveReleaseFiles(
      filename => readRegularFile(root, filename).toString(),
      previousVersion,
      version,
    ),
  )
  dependencies!.coana = pin
  files.set(MANIFEST, JSON.stringify(manifest, null, 2) + '\n')
  files.set(CACHE, cache)

  const originals = new Map<string, Buffer>()
  for (const filename of files.keys()) {
    originals.set(filename, readRegularFile(root, filename))
  }
  const written = new Map<string, Buffer>()
  try {
    for (const [filename, contents] of files) {
      const file = path.join(root, filename)
      written.set(file, originals.get(filename)!)
      writeFileSync(file, contents)
    }
    await checkCoanaRelease({
      baseRef: 'HEAD',
      releaseBranch: `coana-${version}`,
      root,
    })
  } catch (cause) {
    for (const [file, contents] of written) {
      writeFileSync(file, contents)
    }
    throw cause
  }
  return { previousVersion, updated: true }
}

async function main() {
  const { values } = parseArgs({
    options: {
      'cache-script': { type: 'string' },
      'release-manifest': { type: 'string' },
      version: { type: 'string' },
    },
  })
  if (
    !values['cache-script'] ||
    !values['release-manifest'] ||
    !values.version
  ) {
    throw new Error(
      'Pass --version, --release-manifest and --cache-script from the same Coana release.',
    )
  }
  const result = await bumpCoanaRelease({
    cache: readFileSync(values['cache-script']),
    release: readFileSync(values['release-manifest'], 'utf8'),
    root: process.cwd(),
    version: values.version,
  })
  process.stdout.write(JSON.stringify(result) + '\n')
}

if (isMainModule(import.meta.url)) {
  runMain(main, {
    describe:
      'Prepares and checks a Socket CLI bump from Coana release artifacts.',
    help: 'Usage: pnpm run bump:coana --version X.Y.Z --release-manifest <manifest.json> --cache-script <coana-cache.mjs>',
  })
}
