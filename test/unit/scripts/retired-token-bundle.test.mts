import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { expect, it } from 'vitest'

import constants from '../../../src/constants.mts'

it('ships the retired token fingerprint without the old token', async () => {
  const dist = fileURLToPath(new URL('../../../dist/', import.meta.url))
  const files = (await readdir(dist, { recursive: true })).filter(file =>
    file.endsWith('.js'),
  )
  const chunks = await Promise.all(
    files.map(file => readFile(path.join(dist, file), 'utf8')),
  )
  expect(
    chunks.some(chunk =>
      chunk.includes(constants.SOCKET_RETIRED_API_TOKEN_SHA256),
    ),
  ).toBe(true)
  expect(chunks.some(chunk => /sktsec_t_[\w-]+_api/u.test(chunk))).toBe(false)
})
