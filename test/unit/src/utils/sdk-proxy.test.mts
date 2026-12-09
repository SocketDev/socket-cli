import assert from 'node:assert/strict'
import { once } from 'node:events'
import { Agent as HttpAgent, createServer } from 'node:http'
import { Agent as HttpsAgent } from 'node:https'
import { connect } from 'node:net'

import { expect, it, vi } from 'vitest'

import { SocketSdk } from '@socketsecurity/sdk'

import { setupSdk } from '../../../../src/utils/sdk.mts'

import type { Server } from 'node:http'
import type { Duplex } from 'node:stream'

vi.mock('../../../../src/utils/telemetry/integration.mts', () => ({
  trackCliEvent: vi.fn(),
}))

async function listen(server: Server): Promise<number> {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  return address.port
}

it('routes SDK requests and redirects through the configured proxy', async () => {
  const api = createServer((request, response) => {
    if (request.url === '/v0/organizations') {
      response.writeHead(302, { location: '/organizations' }).end()
      return
    }
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ organizations: [] }))
  })
  const proxy = createServer()
  const sockets = new Set<Duplex>()
  const destinations: Array<string | undefined> = []

  try {
    const apiPort = await listen(api)
    proxy.on('connect', (request, tunnel, head) => {
      destinations.push(request.url)
      const upstream = connect(apiPort, '127.0.0.1', () => {
        tunnel.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        upstream.write(head)
        tunnel.pipe(upstream).pipe(tunnel)
      })
      sockets.add(tunnel)
      sockets.add(upstream)
      tunnel.on('error', () => upstream.destroy())
      upstream.on('error', () => tunnel.destroy())
    })
    const proxyPort = await listen(proxy)
    const sdk = await setupSdk({
      apiBaseUrl: `http://127.0.0.1:${apiPort}/v0/`,
      apiProxy: `http://127.0.0.1:${proxyPort}`,
      apiToken: 'test-token',
    })

    assert(sdk.ok)
    await expect(sdk.data.listOrganizations()).resolves.toMatchObject({
      success: true,
      data: { organizations: [] },
    })
    const destination = `127.0.0.1:${apiPort}`
    expect(destinations).toEqual([destination, destination])
  } finally {
    for (const socket of sockets) {
      socket.destroy()
    }
    api.close()
    proxy.close()
  }
})

it('switches agents when an HTTP request redirects to HTTPS', async () => {
  const api = createServer((_request, response) => {
    response
      .writeHead(302, { location: 'https://127.0.0.1/organizations' })
      .end()
  })
  const httpAgent = new HttpAgent()
  const httpsAgent = new HttpsAgent()
  const httpConnection = vi.spyOn(httpAgent, 'createConnection')
  const httpsConnection = vi
    .spyOn(httpsAgent, 'createConnection')
    .mockImplementation(() => {
      // Stop at the TLS connection boundary once the SDK has selected its agent.
      throw new Error('Reached the HTTPS agent')
    })
  try {
    const port = await listen(api)
    const sdk = new SocketSdk('test-token', {
      baseUrl: `http://127.0.0.1:${port}/v0/`,
      httpAgent,
      httpsAgent,
      retries: 0,
    })
    await expect(sdk.listOrganizations()).rejects.toMatchObject({
      cause: { message: 'Reached the HTTPS agent' },
    })
    expect(httpConnection).toHaveBeenCalledTimes(1)
    expect(httpsConnection).toHaveBeenCalledTimes(1)
  } finally {
    httpAgent.destroy()
    httpsAgent.destroy()
    api.close()
  }
})
