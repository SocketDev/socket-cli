import { expect, it } from 'vitest'

import { spawnSocketCli } from '../../utils.mts'

it('blocks external requests in unit tests', async () => {
  await expect(fetch('https://localhost.invalid')).rejects.toThrow(
    'Nock: Disallowed net connect',
  )
})

it('blocks external requests in CLI child processes', async () => {
  const result = await spawnSocketCli('--eval', [
    "fetch('https://example.invalid').catch(err => console.log(err.code))",
  ])
  expect(result.code).toBe(0)
  expect(result.stdout).toBe('ENETUNREACH')
})
