import { expect, it } from 'vitest'

import { oxipngRelease } from '../../../../src/commands/optimize/images/codecs/oxipng.mts'

it.each([
  ['linux', 'arm64', 'aarch64-unknown-linux-musl'],
  ['linux', 'x64', 'x86_64-unknown-linux-musl'],
  ['darwin', 'arm64', 'aarch64-apple-darwin'],
  ['darwin', 'x64', 'x86_64-apple-darwin'],
  ['win32', 'arm64', 'x86_64-pc-windows-msvc'],
  ['win32', 'ia32', 'i686-pc-windows-msvc'],
  ['win32', 'x64', 'x86_64-pc-windows-msvc'],
] as const)(
  'pins the upstream Oxipng archive for %s %s',
  (platform, arch, target) => {
    const { digest, member, url } = oxipngRelease(platform, arch)
    const stem = `oxipng-10.2.1-${target}`
    expect(digest).toMatch(/^[\da-f]{64}$/)
    expect(url).toBe(
      `https://github.com/oxipng/oxipng/releases/download/v10.2.1/${stem}.${platform === 'win32' ? 'zip' : 'tar.gz'}`,
    )
    expect(member).toBe(
      `${stem}/${platform === 'win32' ? 'oxipng.exe' : 'oxipng'}`,
    )
  },
)

it('explains when the upstream release has no build for this platform', () => {
  expect(() => oxipngRelease('freebsd', 'x64')).toThrow('freebsd-x64')
})
