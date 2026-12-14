import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import {
  latestBinaryUpdate,
  nativeUpdateAsset,
  nativeUpdateNotice,
  refreshNativeUpdate,
} from '../../../../src/sea/update-notice.mts'

const asset = 'socket-linux-x64'

function release(tag: string, name = asset) {
  return {
    tag_name: tag,
    immutable: true,
    prerelease: true,
    draft: false,
    assets: [{ name, state: 'uploaded', digest: 'sha256:' + 'a'.repeat(64) }],
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('native release notices', () => {
  it.each([
    ['darwin', 'arm64', 'socket-darwin-arm64'],
    ['darwin', 'x64', undefined],
    ['linux', 'x64', asset],
    ['linux', 'arm64', 'socket-linux-arm64'],
    ['win32', 'x64', 'socket-win32-x64.exe'],
    ['win32', 'arm64', 'socket-win32-arm64.exe'],
    ['linux', 'ia32', undefined],
  ] as const)(
    'looks up the release asset for %s/%s',
    (platform, arch, binary) => {
      expect(nativeUpdateAsset(platform, arch)).toBe(binary)
    },
  )

  it('finds the highest published v2 RC with a checksummed binary, across pages', async () => {
    const get = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          [
            release('v2.1.1-rc.9'),
            release('v2.1.1-rc.100', 'socket-linux-arm64'),
            release('v2.3.0'),
            release('v2.5.0-beta.1'),
            release('v3.0.0-rc.1'),
            { ...release('v2.4.0-rc.1'), prerelease: false },
            { ...release('v2.4.0-rc.2'), immutable: false },
            { ...release('v2.4.0-rc.3'), draft: true },
            {
              ...release('v2.4.0-rc.4'),
              assets: [{ name: asset, state: 'uploaded' }],
            },
          ],
          { headers: { link: '<https://api.github.com/example>; rel="next"' } },
        ),
      )
      .mockResolvedValueOnce(
        Response.json([release('v2.1.1-rc.10'), release('v2.1.0-rc.20')]),
      )
    vi.stubGlobal('fetch', get)
    expect(await latestBinaryUpdate('2.1.1-rc.8', asset)).toBe('2.1.1-rc.10')
    expect(get.mock.calls[1]?.[0]).toBe(
      'https://api.github.com/repos/SocketDev/socket-cli/releases?per_page=100&page=2',
    )
  })

  it('retains a verified update if the next GitHub page fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          Response.json([release('v2.1.1-rc.9')], {
            headers: { link: '<next>; rel="next"' },
          }),
        )
        .mockResolvedValueOnce(new Response(null, { status: 503 })),
    )
    expect(await latestBinaryUpdate('2.1.1-rc.8', asset)).toBe('2.1.1-rc.9')
  })

  const binary = nativeUpdateAsset(process.platform, process.arch)
  it.skipIf(!binary).each([
    { status: 200, expected: undefined },
    { status: 503, expected: expect.stringContaining('2.2.0-rc.0') },
  ])(
    'refreshes an unread cached notice after HTTP $status',
    async ({ expected, status }) => {
      const settings = await mkdtemp(path.join(os.tmpdir(), 'socket-update-'))
      onTestFinished(() => rm(settings, { recursive: true, force: true }))
      const current = '2.1.1-rc.2'
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValueOnce(
            Response.json([release('v2.2.0-rc.0', binary)]),
          )
          .mockResolvedValueOnce(Response.json([], { status })),
      )
      await refreshNativeUpdate(current, settings)
      expect(await nativeUpdateNotice(current, settings, true)).toEqual(
        expected,
      )
    },
  )

  it('throttles successful and failed checks and honors a forced check', async () => {
    const settings = await mkdtemp(path.join(os.tmpdir(), 'socket-update-'))
    onTestFinished(() => rm(settings, { recursive: true, force: true }))
    if (!binary) {
      return
    }
    const get = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(Response.json([release('v2.2.0-rc.0', binary)]))
      .mockResolvedValueOnce(Response.json([release('v2.2.0-rc.0', binary)]))
      .mockResolvedValueOnce(Response.json([release('v2.1.1-rc.2', binary)]))
    vi.stubGlobal('fetch', get)
    const start = vi.fn(async () => {})
    const check = (force = false) =>
      nativeUpdateNotice('2.1.1-rc.2', settings, force, start)
    // Two quick commands finish before the worker has made a release request.
    await Promise.all([check(), check()])
    expect(start).toHaveBeenCalledTimes(1)
    expect(get).not.toHaveBeenCalled()
    await refreshNativeUpdate('2.1.1-rc.2', settings)
    expect(await check()).toBeUndefined()
    expect(await check()).toBeUndefined()
    expect(get).toHaveBeenCalledTimes(1)
    // Let a later worker finish while no foreground command is running.
    await refreshNativeUpdate('2.1.1-rc.2', settings)
    const notices = (await Promise.all([check(), check()])).filter(Boolean)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toContain(
      'https://github.com/SocketDev/socket-cli/releases/tag/v2.2.0-rc.0',
    )
    expect(await check()).toBeUndefined()
    expect(get).toHaveBeenCalledTimes(2)
    await refreshNativeUpdate('2.1.1-rc.2', settings)
    expect(await check()).toBeUndefined()
    expect(get).toHaveBeenCalledTimes(3)
    expect(await check(true)).toBeUndefined()
  })
})
