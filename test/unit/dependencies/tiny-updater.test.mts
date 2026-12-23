import updateNotifier from 'tiny-updater'
import { expect, it, onTestFinished, vi } from 'vitest'

it('checks public npm without credentials and ignores network errors', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockRejectedValue(new Error('offline'))
  vi.stubGlobal('fetch', fetch)
  onTestFinished(() => vi.unstubAllGlobals())

  const result = await updateNotifier({
    name: 'socket',
    version: '1.0.0',
    ttl: 0,
  })

  expect(result).toBe(false)
  expect(fetch).toHaveBeenCalledOnce()
  const [url, options] = fetch.mock.calls[0]!
  expect(url).toBe('https://registry.npmjs.org/socket/latest')
  const headers = new Headers(options?.headers)
  expect(headers.has('authorization')).toBe(false)
  expect(headers.get('accept')).toContain('application/vnd.npm.install-v1+json')
})
