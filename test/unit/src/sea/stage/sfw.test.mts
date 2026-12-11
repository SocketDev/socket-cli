import { expect, it } from 'vitest'

import { sfwAsset } from '../../../../../src/sea/stage/sfw.mts'

it.each([
  ['darwin', 'macos'],
  ['linux', 'linux'],
  ['win32', 'windows'],
])('selects both Firewall builds for %s', (platform, os) => {
  for (const id of ['sfw', 'sfw-free'] as const) {
    const ext = platform === 'win32' ? '.exe' : ''
    expect(sfwAsset(id, platform, 'arm64', 'glibc')).toBe(
      `${id}-${os}-arm64${ext}`,
    )
    expect(sfwAsset(id, platform, 'x64', 'glibc')).toBe(
      `${id}-${os}-x86_64${ext}`,
    )
  }
})
it('uses musl on Alpine and fails for an unknown target', () => {
  expect(sfwAsset('sfw-free', 'linux', 'arm64', 'musl')).toBe(
    'sfw-free-musl-linux-arm64',
  )
  expect(() => sfwAsset('sfw', 'linux', 'ia32', 'glibc')).toThrow('linux-ia32')
})
