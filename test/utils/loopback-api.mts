import { once } from 'node:events'
import { createServer } from 'node:http'

import type socketConstants from '../../src/constants.mts'

export function withFixtureApiEnvironment(
  constants: typeof socketConstants,
  apiBaseUrl: () => string,
): typeof socketConstants {
  return new Proxy(constants, {
    get(target, key, receiver) {
      if (key === 'ENV') {
        return {
          ...target.ENV,
          SOCKET_CLI_API_BASE_URL: apiBaseUrl(),
          SOCKET_CLI_API_PROXY: '',
          SOCKET_CLI_API_TOKEN: 'fixture-token',
          SOCKET_CLI_NO_API_TOKEN: false,
        }
      }
      return Reflect.get(target, key, receiver)
    },
  })
}

type Request = { body: unknown; method: string | undefined; url: URL }
export type LoopbackReply = { status?: number } & (
  | { data: unknown; ndjson?: never }
  | { data?: never; ndjson: unknown[] }
)

export async function withLoopbackApi(
  replies: LoopbackReply[],
  run: (baseUrl: string) => Promise<void>,
) {
  const requests: Request[] = []
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    req.setEncoding('utf8')
    let payload = ''
    for await (const chunk of req) {
      payload += chunk
    }
    const reply = replies[requests.length] ?? {
      status: 400,
      data: { message: 'Unexpected API call' },
    }
    let body: unknown
    if (payload) {
      try {
        body = JSON.parse(payload)
      } catch {
        body = payload
      }
    }
    requests.push({ body, method: req.method, url })
    res.writeHead(reply.status ?? 200, {
      'content-type': reply.ndjson
        ? 'application/x-ndjson'
        : 'application/json',
    })
    res.end(
      reply.ndjson
        ? reply.ndjson.map(row => JSON.stringify(row) + '\n').join('')
        : JSON.stringify(reply.data),
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Missing loopback API address')
    }
    await run(`http://127.0.0.1:${address.port}/v0/`)
    return requests.map(({ url, ...request }) => ({
      ...request,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
    }))
  } finally {
    await server[Symbol.asyncDispose]()
  }
}
