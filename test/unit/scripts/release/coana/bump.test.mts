import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  bumpCoanaRelease,
  main,
} from '../../../../../scripts/release/coana/bump.mts'
import {
  BASE_METADATA,
  CACHE,
  CACHE_BYTES,
  METADATA,
  NEW_VERSION,
  OLD_VERSION,
  fixture,
  note,
} from '../../../../../scripts/test/coana/release.mts'

function releaseManifest({ sha256, size, version } = BASE_METADATA) {
  return JSON.stringify({
    schemaVersion: 1,
    version,
    components: { cli: { sha256, size } },
  })
}

describe('preparing a Coana bump', () => {
  it('updates the pin and leaves the cache helper unchanged', async () => {
    const { commitBase, root } = fixture()
    commitBase()
    const pin = { version: NEW_VERSION, sha256: 'b'.repeat(64), size: 12_345 }
    await expect(
      bumpCoanaRelease({
        release: releaseManifest(pin),
        root,
      }),
    ).resolves.toEqual({ previousVersion: OLD_VERSION, updated: true })
    const manifest = JSON.parse(readFileSync(path.join(root, METADATA), 'utf8'))
    expect(manifest.socket.publish).toEqual({
      npm: { version: '1.23.0' },
      sea: { version: '2.1.1-rc.2' },
    })
    expect(manifest.socket.build.dependencies.coana).toEqual(pin)
    expect(readFileSync(path.join(root, CACHE), 'utf8')).toBe(CACHE_BYTES)
    expect(readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8')).toContain(
      note(NEW_VERSION),
    )
  })

  it('returns a no-op for the matching release and rejects a different launcher digest', async () => {
    const { commitBase, root } = fixture()
    commitBase()
    const pinned = {
      release: releaseManifest(),
      root,
    }
    await expect(bumpCoanaRelease(pinned)).resolves.toEqual({
      previousVersion: OLD_VERSION,
      updated: false,
    })
    await expect(
      bumpCoanaRelease({
        ...pinned,
        release: releaseManifest({
          ...BASE_METADATA,
          sha256: 'b'.repeat(64),
        }),
      }),
    ).rejects.toThrow('differs from the release manifest')
  })

  it('restores the checkout if the final release check fails after writing', async () => {
    const { commitBase, root } = fixture()
    commitBase()
    // Hide the pin change from Git so the final check rejects the written bump.
    const git = (args: string[]) =>
      execFileSync('git', args, { cwd: root, encoding: 'utf8' })
    git(['update-index', '--assume-unchanged', METADATA])
    await expect(
      bumpCoanaRelease({
        release: releaseManifest({ ...BASE_METADATA, version: NEW_VERSION }),
        root,
      }),
    ).rejects.toThrow('must upgrade Coana')
    git(['update-index', '--no-assume-unchanged', METADATA])
    expect(git(['status', '--porcelain'])).toBe('')
  })

  it('leaves the checkout clean if the base snapshot has an incompatible row', async () => {
    const { commitBase, root } = fixture()
    commitBase(`<text>${OLD_VERSION}</text>\n`)
    await expect(
      bumpCoanaRelease({
        release: releaseManifest({ ...BASE_METADATA, version: NEW_VERSION }),
        root,
      }),
    ).rejects.toThrow('Fix the base help snapshot')
    const status = execFileSync('git', ['status', '--porcelain'], {
      cwd: root,
      encoding: 'utf8',
    })
    expect(status).toBe('')
  })

  it('rejects a dirty checkout before applying the bump', async () => {
    const { commitBase, root, write } = fixture()
    commitBase()
    write('CHANGELOG.md', 'User changes\n')
    await expect(
      bumpCoanaRelease({
        release: releaseManifest({ ...BASE_METADATA, version: NEW_VERSION }),
        root,
      }),
    ).rejects.toThrow('clean checkout')
    expect(readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8')).toBe(
      'User changes\n',
    )
  })
})

it('requires exactly one release manifest path', async () => {
  await expect(main([])).rejects.toThrow('manifest.json')
  await expect(main(['first', 'second'])).rejects.toThrow('manifest.json')
})
