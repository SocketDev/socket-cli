import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { onTestFinished } from 'vitest'

import { SNAPSHOT_DEPENDENCIES } from '../../refresh/snapshots/dependencies.mts'

const SNAPSHOTS = SNAPSHOT_DEPENDENCIES.coana.snapshots

export const METADATA = 'package.json'
export const CACHE = 'src/utils/coana/cache-cli.mjs'
export const OLD_VERSION = '15.9.9'
export const NEW_VERSION = '15.10.0'
export const CHANGELOG = '# Changelog\n\n## [Unreleased]\n\n### Changed\n\n'
export const CACHE_BYTES = 'export {}\n'
export const BASE_METADATA = {
  version: OLD_VERSION,
  sha256: 'a'.repeat(64),
  size: 10_000,
}

export function note(version: string) {
  return `- Updated the Coana CLI to v \`${version}\`.\n`
}

export function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'check-coana-release-'))
  onTestFinished(() => rmSync(root, { force: true, recursive: true }))
  function write(filename: string, contents: string) {
    const file = path.join(root, filename)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, contents)
  }
  function writeMetadata(
    overrides: Record<string, unknown> = {},
    seaRcVersion = '2.1.1-rc.2',
  ) {
    write(
      METADATA,
      JSON.stringify({
        version: '0.0.0',
        private: true,
        socket: {
          build: {
            dependencies: { coana: { ...BASE_METADATA, ...overrides } },
          },
          publish: {
            npm: { version: '1.23.0' },
            sea: { version: seaRcVersion },
          },
        },
      }),
    )
  }
  function git(...args: string[]) {
    execFileSync('git', args, { cwd: root, stdio: 'pipe' })
  }
  function commitBase(snapshotText = `<text>${OLD_VERSION}   </text>\n`) {
    git('init', '--quiet', '--template=')
    writeMetadata()
    write(CACHE, CACHE_BYTES)
    write('CHANGELOG.md', CHANGELOG + note(OLD_VERSION))
    for (const snapshot of SNAPSHOTS) {
      write(snapshot, snapshotText)
    }
    git('add', '.')
    git(
      '-c',
      'commit.gpgsign=false',
      '-c',
      'user.name=Coana Guard Test',
      '-c',
      'user.email=guard@example.test',
      'commit',
      '--quiet',
      '-m',
      'base',
    )
  }
  function prepareRelease() {
    commitBase()
    writeMetadata({ version: NEW_VERSION })
    write('CHANGELOG.md', CHANGELOG + note(NEW_VERSION))
    for (const snapshot of SNAPSHOTS) {
      write(snapshot, `<text>${NEW_VERSION}  </text>\n`)
    }
    return { baseRef: 'HEAD', releaseBranch: `coana-${NEW_VERSION}`, root }
  }

  return { commitBase, prepareRelease, root, write, writeMetadata }
}
