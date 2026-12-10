import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { isDeepStrictEqual } from 'node:util'

import {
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
  release,
  root,
}: {
  release: string
  root: string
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
  const pin = parseReleasePin(release)
  const { version } = pin
  const previousVersion = previous.version
  if (previousVersion === version) {
    if (!isDeepStrictEqual(pin, previous)) {
      throw new Error(
        `Coana ${version} is already pinned, but its pin differs from the release manifest.`,
      )
    }
    return { previousVersion, updated: false }
  }
  if (!isUpgrade(version, previousVersion)) {
    throw new Error(`Coana ${version} must be newer than ${previousVersion}.`)
  }

  const files = await deriveReleaseFiles(
    filename => readRegularFile(root, filename).toString(),
    previousVersion,
    version,
  )
  dependencies!.coana = pin
  files.set(MANIFEST, JSON.stringify(manifest, null, 2) + '\n')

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
  const [manifest, ...extra] = process.argv.slice(2)
  if (!manifest || extra.length) {
    throw new Error('Pass the path to the Coana release manifest.json.')
  }
  const result = await bumpCoanaRelease({
    release: readFileSync(manifest, 'utf8'),
    root: process.cwd(),
  })
  process.stdout.write(JSON.stringify(result) + '\n')
}

if (isMainModule(import.meta.url)) {
  runMain(main, {
    describe:
      'Prepares and checks a Socket CLI bump from a Coana release manifest.',
    help: 'Usage: pnpm run bump:coana <manifest.json>',
  })
}
