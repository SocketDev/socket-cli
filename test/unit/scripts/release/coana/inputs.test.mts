import { describe, expect, it } from 'vitest'

import {
  SNAPSHOTS,
  deriveReleaseFiles,
  isUpgrade,
  parseManifest,
  parseReleasePin,
  readRegularFile,
} from '../../../../../scripts/release/coana/inputs.mts'
import {
  METADATA,
  NEW_VERSION,
  OLD_VERSION,
  fixture,
  note,
} from '../../../../../scripts/test/coana/release.mts'

describe('Coana release manifest', () => {
  it('rejects an unsupported schema before reading its components', () => {
    expect(() => parseReleasePin('{"schemaVersion":2}')).toThrow(
      'Expected a Coana release manifest with schemaVersion 1',
    )
  })

  it('requires a checksum for the CLI component even when another component has one', () => {
    const contents = JSON.stringify({
      schemaVersion: 1,
      version: '1.0.0',
      components: { cli: { size: 42 }, other: { sha256: 'a'.repeat(64) } },
    })
    expect(() => parseReleasePin(contents)).toThrow(
      'Coana release manifest sha256 must be a lowercase SHA-256 digest',
    )
  })
})

it('reads a regular manifest and rejects missing or malformed files', () => {
  const { root, writeMetadata } = fixture()
  expect(() => readRegularFile(root, METADATA)).toThrow('regular file')
  writeMetadata()
  const contents = readRegularFile(root, METADATA).toString()
  expect(parseManifest(contents, METADATA)).toEqual(JSON.parse(contents))
  expect(() => parseManifest('{', METADATA)).toThrow('valid JSON')
})

it('orders releases by numeric parts', () => {
  expect(isUpgrade(NEW_VERSION, OLD_VERSION)).toBe(true)
  expect(isUpgrade(OLD_VERSION, NEW_VERSION)).toBe(false)
  expect(isUpgrade(NEW_VERSION, NEW_VERSION)).toBe(false)
})

it('derives only the changelog and help snapshots', async () => {
  const { commitBase, root } = fixture()
  commitBase()
  const files = await deriveReleaseFiles(
    name => readRegularFile(root, name).toString(),
    OLD_VERSION,
    NEW_VERSION,
  )
  expect([...files.keys()]).toEqual(['CHANGELOG.md', ...SNAPSHOTS])
  expect(files.get('CHANGELOG.md')).toContain(note(NEW_VERSION))
  for (const name of SNAPSHOTS) {
    expect(files.get(name)).toContain(NEW_VERSION)
  }
})
