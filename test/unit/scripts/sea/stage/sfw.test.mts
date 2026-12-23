import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { expect, it, vi } from 'vitest'

import { sfwAsset } from '../../../../../scripts/sea/stage/sfw.mts'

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

it('verifies a release asset and stages its bytes with the pinned digest', async ({
  onTestFinished,
}) => {
  const work = await mkdtemp(path.join(tmpdir(), 'socket-sfw-stage-'))
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.doUnmock('../../../../../scripts/sea/stage/sfw-pins.json')
    vi.resetModules()
    await rm(work, { force: true, recursive: true })
  })
  vi.stubEnv('HOME', work)
  vi.stubEnv('USERPROFILE', work)
  const bytes = new Uint8Array(24)
  bytes.set([0x7f, 0x45, 0x4c, 0x46])
  new DataView(bytes.buffer).setUint16(18, 62, true)
  const digest = createHash('sha256').update(bytes).digest('hex')
  // Stage a Linux ELF regardless of libc on the test host.
  vi.doMock(
    '../../../../../src/sea/paths/native-tools.mts',
    async original => ({
      ...(await original<
        typeof import('../../../../../src/sea/paths/native-tools.mts')
      >()),
      detectLinuxLibc: () => 'glibc',
    }),
  )
  vi.doMock('../../../../../scripts/sea/stage/sfw-pins.json', () => ({
    default: { version: '1.2.3', assets: { 'sfw-linux-x86_64': digest } },
  }))
  onTestFinished(() =>
    vi.doUnmock('../../../../../src/sea/paths/native-tools.mts'),
  )
  vi.resetModules()
  const f = vi.fn().mockResolvedValue(new Response(bytes))
  vi.stubGlobal('fetch', f)
  const { stageSfw: stage } = await import(
    '../../../../../scripts/sea/stage/sfw.mts'
  )
  const release = await stage(work, 'linux', 'x64', 'sfw')
  expect(release).toMatchObject({
    binary: 'tools/sfw/sfw',
    id: 'sfw',
    sha256: digest,
    size: 24,
    version: '1.2.3',
  })
  expect(await readFile(path.join(work, release.binary))).toEqual(
    Buffer.from(bytes),
  )
  expect(await readFile(path.join(work, 'tools/sfw/sfw.sha256'), 'utf8')).toBe(
    digest + '\n',
  )
  expect(f).toHaveBeenCalledWith(
    expect.stringContaining('/v1.2.3/sfw-linux-x86_64'),
    expect.anything(),
  )
})
