import { execFileSync } from 'node:child_process'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  assertNextNativeVersion,
  verifyNativeSequence,
} from '../../../../scripts/release/native-sequence.mts'
import { readPublishedVersions } from '../../../../scripts/release/npm-history.mts'
import { nativeTargets } from '../../../../scripts/release/packages.mts'

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }))
vi.mock('../../../../scripts/release/npm-history.mts', () => ({
  readPublishedVersions: vi.fn(),
}))

afterEach(() => vi.resetAllMocks())

describe('native release eligibility', () => {
  const core = '2.8.0'
  const rc = core + '-rc.'
  it('accepts RC1 on a new release track', () => {
    expect(() =>
      assertNextNativeVersion(rc + '1', core, ['2.7.0-rc.12']),
    ).not.toThrow()
  })
  it('accepts the next number after a double-digit reservation', () => {
    expect(() =>
      assertNextNativeVersion(rc + '11', core, [rc + '10', rc + '9']),
    ).not.toThrow()
  })
  it.each(['1', '2', '12'])('rejects RC%s when the next number is 3', n => {
    expect(() => assertNextNativeVersion(rc + n, core, [rc + '2'])).toThrow(
      'Next eligible native RC is ' + rc + '3',
    )
  })
  it('closes the RC track once the stable version is taken', () => {
    expect(() =>
      assertNextNativeVersion(rc + '2', core, [rc + '1', core]),
    ).toThrow('already published or reserved')
  })
})

describe('release versions on GitHub and npm', () => {
  const repo = 'SocketDev/socket-cli'
  const sha = 'a'.repeat(40)
  const candidate = '2.1.1-rc.4'
  const platformPackage = '@socketsecurity/socket-cli-win32-arm64'
  const ref = (version: string, build = sha) =>
    `${build}\trefs/tags/v${version}\n`

  function mockHistory(tags: string, platformVersions: string[]) {
    vi.mocked(execFileSync)
      .mockReturnValueOnce(
        JSON.stringify({
          socket: { publish: { sea: { version: candidate } } },
        }),
      )
      .mockReturnValueOnce(tags)
    vi.mocked(readPublishedVersions).mockImplementation(async name =>
      name === platformPackage ? platformVersions : ['2.1.1-rc.1'],
    )
  }

  it.each([
    { tags: ref('2.1.1-rc.3'), published: ['2.1.1-rc.2'] },
    { tags: ref('2.1.1-rc.2'), published: ['2.1.1-rc.3'] },
  ])(
    'uses the highest RC across all release tags and packages',
    async ({ published, tags }) => {
      mockHistory(tags, published)

      await expect(
        verifyNativeSequence(candidate, repo),
      ).resolves.toBeUndefined()
      expect(vi.mocked(readPublishedVersions).mock.calls).toEqual(
        [
          'socket',
          ...nativeTargets.map(
            target => `@socketsecurity/socket-cli-${target}`,
          ),
        ].map(name => [name]),
      )
    },
  )

  it('rejects a version already published by one platform package', async () => {
    mockHistory(ref('2.1.1-rc.3'), [candidate])

    await expect(verifyNativeSequence(candidate, repo)).rejects.toThrow(
      'Next eligible native RC is 2.1.1-rc.5',
    )
  })

  it('excludes the original reservation when retrying the same release', async () => {
    mockHistory(ref('2.1.1-rc.3') + ref(candidate), [])

    await expect(
      verifyNativeSequence(candidate, repo, sha),
    ).resolves.toBeUndefined()
  })

  it('rejects a retry when the release tag points to a different commit', async () => {
    mockHistory(ref('2.1.1-rc.3') + ref(candidate, 'b'.repeat(40)), [])

    await expect(verifyNativeSequence(candidate, repo, sha)).rejects.toThrow(
      'The original release reservation changed.',
    )
    expect(readPublishedVersions).not.toHaveBeenCalled()
  })
})
