import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { checkCoanaRelease } from '../../../../scripts/ci/check-coana-release.mts'
import { SNAPSHOT_DEPENDENCIES } from '../../../../scripts/refresh/snapshots/dependencies.mts'

const METADATA = 'package.json'
const CACHE = 'src/vendor/coana-cache.generated.mjs'
const SNAPSHOTS = SNAPSHOT_DEPENDENCIES.coana.snapshots
const OLD_VERSION = '15.9.9'
const NEW_VERSION = '15.10.0'
const CHANGELOG = '# Changelog\n\n## [Unreleased]\n\n### Changed\n\n'
const CACHE_BYTES =
  "// Generated from coana-package-manager's packages/coana-cache. Don't edit it here.\n" +
  'export {}\n'
const BASE_METADATA = {
  version: OLD_VERSION,
  sha256: 'a'.repeat(64),
  size: 10_000,
  cacheSha256: createHash('sha256').update(CACHE_BYTES).digest('hex'),
}
const directories: string[] = []

function note(version: string) {
  return `- Updated the Coana CLI to v \`${version}\`.\n`
}

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'check-coana-release-'))
  directories.push(root)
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
  function prepareRelease() {
    git('init', '--quiet', '--template=')
    writeMetadata()
    write(CACHE, CACHE_BYTES)
    write('CHANGELOG.md', CHANGELOG + note(OLD_VERSION))
    for (const snapshot of SNAPSHOTS) {
      write(snapshot, `<text>${OLD_VERSION}   </text>\n`)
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
    writeMetadata({ version: NEW_VERSION })
    write('CHANGELOG.md', CHANGELOG + note(NEW_VERSION))
    for (const snapshot of SNAPSHOTS) {
      write(snapshot, `<text>${NEW_VERSION}  </text>\n`)
    }
    return { baseRef: 'HEAD', releaseBranch: `coana-${NEW_VERSION}`, root }
  }

  return { prepareRelease, root, write, writeMetadata }
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { force: true, recursive: true })
  }
})

describe('Coana release input guard', () => {
  it('requires checked-in release metadata on an ordinary checkout', async () => {
    const { root, write } = fixture()
    write(CACHE, CACHE_BYTES)
    await expect(checkCoanaRelease({ root })).rejects.toThrow(METADATA)
  })

  it.each([
    [{ version: undefined }, 'version'],
    [{ version: 'v15.16.0' }, 'version'],
    [{ version: '15.16.0-rc.1' }, 'version'],
    [{ version: '15.16.0+build' }, 'version'],
    [{ version: '15.016.0' }, 'version'],
    [{ sha256: 'invalid' }, 'sha256'],
    [{ size: 0 }, 'size'],
    [{ size: 12.5 }, 'size'],
    [{ size: Number.MAX_SAFE_INTEGER + 1 }, 'size'],
    [{ cacheSha256: undefined }, 'cacheSha256'],
    [{ legacy: true }, 'unexpected metadata fields'],
  ])('rejects malformed metadata %j', async (overrides, field) => {
    const { root, write, writeMetadata } = fixture()
    write(CACHE, CACHE_BYTES)
    writeMetadata(overrides)
    await expect(checkCoanaRelease({ root })).rejects.toThrow(field)
  })

  it('checks the cache digest on an ordinary checkout', async () => {
    const { root, write, writeMetadata } = fixture()
    writeMetadata()
    write(CACHE, `${CACHE_BYTES}\n`)
    await expect(checkCoanaRelease({ root })).rejects.toThrow(
      'does not match cacheSha256',
    )
  })

  it('requires the generated cache header even when the digest matches', async () => {
    const { root, write, writeMetadata } = fixture()
    const cache = 'export {}\n'
    write(CACHE, cache)
    writeMetadata({
      cacheSha256: createHash('sha256').update(cache).digest('hex'),
    })
    await expect(checkCoanaRelease({ root })).rejects.toThrow(
      'missing the generated cache header',
    )
  })

  it('allows unrelated working tree changes on an ordinary branch', async () => {
    const { root, write, writeMetadata } = fixture()
    writeMetadata()
    write(CACHE, CACHE_BYTES)
    write('src/constants.mts', '// An ordinary edit\n')
    await expect(
      checkCoanaRelease({ releaseBranch: 'coana-runtime-fix', root }),
    ).resolves.toBeUndefined()
  })

  it('accepts a release derived from the base before committing it', async () => {
    const { prepareRelease } = fixture()
    await expect(checkCoanaRelease(prepareRelease())).resolves.toBeUndefined()
  })

  it('requires the release branch version to match the metadata', async () => {
    const { prepareRelease } = fixture()
    const release = prepareRelease()
    await expect(
      checkCoanaRelease({ ...release, releaseBranch: 'coana-15.10.1' }),
    ).rejects.toThrow(`branch must be coana-${NEW_VERSION}`)
  })

  it.each([OLD_VERSION, '15.9.8'])(
    'requires an upgrade from the base version for %s',
    async version => {
      const { prepareRelease, writeMetadata } = fixture()
      const release = prepareRelease()
      writeMetadata({ version, size: 10_001 })
      await expect(
        checkCoanaRelease({ ...release, releaseBranch: `coana-${version}` }),
      ).rejects.toThrow(`must upgrade Coana from ${OLD_VERSION}`)
    },
  )

  it('rejects a Coana release that also updates the SEA RC', async () => {
    const { prepareRelease, writeMetadata } = fixture()
    const release = prepareRelease()
    writeMetadata({ version: NEW_VERSION }, '2.1.1-rc.3')
    await expect(checkCoanaRelease(release)).rejects.toThrow(
      'Only socket.build.dependencies.coana may change',
    )
  })

  it('rejects an extra path even next to the generated inputs', async () => {
    const { prepareRelease, write } = fixture()
    const release = prepareRelease()
    const extraPath = 'src/vendor/coana-old.generated.mjs'
    write(extraPath, CACHE_BYTES)
    await expect(checkCoanaRelease(release)).rejects.toThrow(extraPath)
  })

  it('rejects extra changelog edits', async () => {
    const { prepareRelease, write } = fixture()
    const release = prepareRelease()
    write(
      'CHANGELOG.md',
      `${CHANGELOG}- Updated the Coana CLI to v \`${NEW_VERSION}\`.\n- An extra change.\n`,
    )
    await expect(checkCoanaRelease(release)).rejects.toThrow(
      'CHANGELOG.md differs',
    )
  })

  it('rejects a rerendered snapshot that shows the new version', async () => {
    const { prepareRelease, write } = fixture()
    const release = prepareRelease()
    const snapshot = SNAPSHOTS[0]
    write(
      snapshot,
      `<text>${NEW_VERSION}  </text>\n<text>New help text</text>\n`,
    )
    await expect(checkCoanaRelease(release)).rejects.toThrow(
      `${snapshot} differs`,
    )
  })

  it.each(SNAPSHOTS)('rejects a stale snapshot in %s', async snapshot => {
    const { prepareRelease, write } = fixture()
    const release = prepareRelease()
    write(snapshot, `<text>${OLD_VERSION}   </text>\n`)
    await expect(checkCoanaRelease(release)).rejects.toThrow(
      `${snapshot} differs`,
    )
  })
})
