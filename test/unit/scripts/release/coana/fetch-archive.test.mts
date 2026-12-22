import { createHash } from 'node:crypto'
import { ReadableStream } from 'node:stream/web'

import { expect, it, vi } from 'vitest'

import { fetchCoanaArchive } from '../../../../../scripts/release/coana/fetch-archive.mts'

const bytes = Buffer.from('pinned Coana archive')
const pin = {
  version: '15.16.7',
  sha256: createHash('sha256').update(bytes).digest('hex'),
  size: bytes.length,
}
const url = `https://storage.googleapis.com/socket-coana-cli/objects/${pin.sha256}.tar.gz?signature=example`
const metadata = {
  version: pin.version,
  components: { cli: { ...pin, url } },
}

it('gets the pinned bytes without sending API credentials to storage', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(metadata))
    .mockResolvedValueOnce(new Response(bytes))
  await expect(fetchCoanaArchive(pin, 'ci-token', request)).resolves.toEqual(
    bytes,
  )
  expect(request).toHaveBeenNthCalledWith(
    1,
    'https://api.socket.dev/v0/orgs/SocketDev/coana-cli/artifacts',
    expect.objectContaining({
      headers: expect.objectContaining({
        Authorization: 'Basic ' + Buffer.from('ci-token:').toString('base64'),
      }),
      method: 'POST',
      redirect: 'error',
    }),
  )
  const [firstRequest] = request.mock.calls
  expect(JSON.parse(String(firstRequest?.[1]?.body))).toEqual({
    components: ['cli'],
    version: pin.version,
  })
  expect(request).toHaveBeenNthCalledWith(2, new URL(url), {
    redirect: 'error',
    signal: expect.any(AbortSignal),
  })
})

it('verifies the complete archive when it arrives in separate chunks', async () => {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.subarray(0, 5))
      controller.enqueue(bytes.subarray(5))
      controller.close()
    },
  })
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(metadata))
    .mockResolvedValueOnce(new Response(stream))
  await expect(fetchCoanaArchive(pin, 'ci-token', request)).resolves.toEqual(
    bytes,
  )
})

it('fails before a request when the CI token is missing', async () => {
  const request = vi.fn<typeof fetch>()
  await expect(fetchCoanaArchive(pin, '', request)).rejects.toThrow(
    'The Socket CLI CI token is unavailable.',
  )
  expect(request).not.toHaveBeenCalled()
})

it('reports which request failed when Socket cannot serve the archive', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(Response.json(metadata))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
  await expect(fetchCoanaArchive(pin, 'ci-token', request)).rejects.toThrow(
    'The Socket Coana artifact API returned HTTP 403.',
  )
  await expect(fetchCoanaArchive(pin, 'ci-token', request)).rejects.toThrow(
    'Coana archive storage did not return a file (HTTP 503).',
  )
})

it.each([
  ['invalid JSON', 'not JSON'],
  [
    'missing download URL',
    JSON.stringify({
      version: pin.version,
      components: { cli: { sha256: pin.sha256, size: pin.size } },
    }),
  ],
])('rejects %s before contacting storage', async (_description, payload) => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(payload))
  await expect(fetchCoanaArchive(pin, 'ci-token', request)).rejects.toThrow(
    'Socket returned invalid Coana artifact metadata.',
  )
  expect(request).toHaveBeenCalledTimes(1)
})

it('reports an interrupted download without disclosing the signed URL', async () => {
  const interrupted = new ReadableStream({
    start(controller) {
      controller.error(new Error(url))
    },
  })
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(metadata))
    .mockResolvedValueOnce(new Response(interrupted))
  await expect(fetchCoanaArchive(pin, 'ci-token', request)).rejects.toEqual(
    new Error('The Coana archive download was interrupted.'),
  )
})

it('rejects a response that does not match the pin before downloading', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ ...metadata, version: '15.16.8' }))
  await expect(fetchCoanaArchive(pin, 'ci-token', request)).rejects.toThrow(
    'metadata that does not match the release pin',
  )
  expect(request).toHaveBeenCalledTimes(1)
})

it.each([
  'https://example.invalid/archive',
  url.replace(pin.sha256, 'a'.repeat(64)),
])(
  'rejects a download URL that does not name the pinned object',
  async unsafeUrl => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json({
        ...metadata,
        components: { cli: { ...pin, url: unsafeUrl } },
      }),
    )
    await expect(fetchCoanaArchive(pin, 'ci-token', request)).rejects.toThrow(
      'unexpected Coana archive URL',
    )
    expect(request).toHaveBeenCalledTimes(1)
  },
)

it.each([
  { payload: Buffer.alloc(pin.size + 1), error: 'larger than the release pin' },
  { payload: Buffer.alloc(pin.size), error: 'does not match the release pin' },
  {
    payload: Buffer.alloc(pin.size - 1),
    error: 'does not match the release pin',
  },
])(
  'rejects archive bytes when the download $error',
  async ({ error, payload }) => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(metadata))
      .mockResolvedValueOnce(new Response(payload))
    await expect(fetchCoanaArchive(pin, 'ci-token', request)).rejects.toThrow(
      error,
    )
  },
)
