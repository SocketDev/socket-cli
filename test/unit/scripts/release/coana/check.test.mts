import { describe, expect, it } from 'vitest'

import {
  assertDerivedFile,
  checkCoanaRelease,
  git,
  readBaseFile,
} from '../../../../../scripts/release/coana/check.mts'
import { SNAPSHOTS } from '../../../../../scripts/release/coana/inputs.mts'
import {
  CACHE,
  CACHE_BYTES,
  CHANGELOG,
  METADATA,
  NEW_VERSION,
  OLD_VERSION,
  fixture,
} from '../../../../../scripts/test/coana/release.mts'

describe('Coana release input guard', () => {
  it('requires checked-in release metadata on an ordinary checkout', async () => {
    const { root } = fixture()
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
    [{ legacy: true }, 'unexpected metadata fields'],
  ])('rejects malformed metadata %j', async (overrides, field) => {
    const { root, writeMetadata } = fixture()
    writeMetadata(overrides)
    await expect(checkCoanaRelease({ root })).rejects.toThrow(field)
  })

  it('allows unrelated working tree changes on an ordinary branch', async () => {
    const { root, write, writeMetadata } = fixture()
    writeMetadata()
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

  it('rejects changes to the Socket CLI cache helper', async () => {
    const { prepareRelease, write } = fixture()
    const release = prepareRelease()
    write(CACHE, '// Modified cache helper\n')
    await expect(checkCoanaRelease(release)).rejects.toThrow(CACHE)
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

it('checks generated files against the committed base', () => {
  const { commitBase, root, write } = fixture()
  commitBase()
  expect(git(root, ['status', '--porcelain'])).toBe('')
  write(CACHE, 'changed')
  const original = readBaseFile(root, 'HEAD', CACHE)
  expect(original).toBe(CACHE_BYTES)
  expect(() => assertDerivedFile(root, CACHE, original)).toThrow('differs')
  assertDerivedFile(root, CACHE, 'changed')
})
