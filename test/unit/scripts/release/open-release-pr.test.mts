import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  assertBumpOnly,
  bumpFiles,
  git,
  main,
  readFlag,
} from '../../../../scripts/release/open-release-pr.mts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('release lane', () => {
  it.each(['v1.x', 'paired'] as const)(
    'includes the stable changelog in %s',
    lane => {
      expect(bumpFiles(lane)).toEqual(['CHANGELOG.md', 'package.json'])
    },
  )

  it('expects only the manifest in v2-rc', () => {
    expect(bumpFiles('v2-rc')).toEqual(['package.json'])
  })

  it('rejects an invalid dispatch before opening a PR', async () => {
    vi.stubEnv('RELEASE_LANE', 'preview')
    await expect(main(['--version', '2.1.0-rc.0'])).rejects.toThrow(
      'Unknown release lane: preview.',
    )
  })

  it('reports a missing version flag', async () => {
    await expect(main([])).rejects.toThrow('--version is required')
  })

  it('reads a populated flag and ignores a following flag', () => {
    expect(readFlag(['--version', '2.1.0-rc.0'], 'version')).toBe('2.1.0-rc.0')
    expect(readFlag(['--version', '--other'], 'version')).toBeUndefined()
    expect(readFlag([], 'version')).toBeUndefined()
  })

  it('runs Git from the repository root', async () => {
    expect((await git(['rev-parse', '--show-prefix'])).trim()).toBe('')
  })
})

describe('assertBumpOnly', () => {
  it('requires the version screenshot for a native bump and rejects unrelated files', () => {
    const screenshot = 'test/snapshots/termless/cli.native.socket-version.svg'
    const files = [
      'package.json',
      screenshot,
      'scripts/install.sh',
      'test/snapshots/termless/cli-behavior.native.config-get.svg',
    ]
    expect(() => assertBumpOnly(files, 'v2-rc', true)).not.toThrow()
    expect(() => assertBumpOnly(['package.json'], 'v2-rc', true)).toThrow(
      /version screenshot/,
    )
    expect(() =>
      assertBumpOnly([...files, 'scripts/test/native.mts'], 'v2-rc', true),
    ).toThrow()
    expect(() => assertBumpOnly([...files, 'CHANGELOG.md'], 'v1.x')).toThrow()
  })

  it('accepts exactly the changelog and the manifest in any order', () => {
    expect(() =>
      assertBumpOnly(['package.json', 'CHANGELOG.md'], 'paired'),
    ).not.toThrow()
  })

  it.each([
    [[]],
    [['package.json']],
    [['CHANGELOG.md', 'package.json', 'scripts/release/prepare.mts']],
    [['CHANGELOG.md', 'pnpm-lock.yaml']],
  ])('refuses %j', files => {
    expect(() => assertBumpOnly(files, 'v1.x')).toThrow(/exactly CHANGELOG.md/)
  })

  it('permits only the manifest for a prerelease', () => {
    expect(() => assertBumpOnly(['package.json'], 'v2-rc')).not.toThrow()
    expect(() =>
      assertBumpOnly(['CHANGELOG.md', 'package.json'], 'v2-rc'),
    ).toThrow(/exactly package.json/)
  })
})
