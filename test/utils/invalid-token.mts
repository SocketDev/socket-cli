import { once } from 'node:events'
import { createServer } from 'node:http'

import { afterAll, beforeAll } from 'vitest'

import { spawnSocketCli } from '../utils.mts'

// Keep fake tokens local, even when the CLI checks auth before input.
export function useInvalidTokenApi(binCliPath: string) {
  const api = createServer((_request, response) => {
    response.writeHead(401, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ message: 'Invalid test token' }))
  })

  beforeAll(async () => {
    api.listen(0, '127.0.0.1')
    await once(api, 'listening')
  })
  afterAll(async () => {
    await api[Symbol.asyncDispose]()
  })

  return function runWithInvalidToken(cmd: string[]) {
    const address = api.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected a local test API port')
    }
    return spawnSocketCli(binCliPath, cmd, {
      env: { SOCKET_CLI_API_BASE_URL: `http://127.0.0.1:${address.port}` },
    })
  }
}
