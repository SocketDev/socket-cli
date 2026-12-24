import { createHash } from 'node:crypto'

import { expect, it, vi } from 'vitest'

import { cmdPatch } from '../../../../src/commands/patch/cmd-patch.mts'
import { getAlertsMapFromPurls } from '../../../../src/utils/alerts-map.mts'
import { validateApiToken } from '../../../../src/utils/api-token.mts'
import {
  queryApiSafeTextWithStatus,
  sendApiRequest,
} from '../../../../src/utils/api.mts'
import { spawnCoana } from '../../../../src/utils/coana/release.mts'

vi.mock(import('../../../../src/constants.mts'), async original => {
  const actual = await original()
  const constants = Object.create(actual.default, {
    ENV: {
      value: {
        ...actual.default.ENV,
        SOCKET_CLI_API_TOKEN: ' old-test-token ',
        SOCKET_CLI_NO_API_TOKEN: false,
      },
    },
    SOCKET_RETIRED_API_TOKEN_SHA256: {
      value: createHash('sha256').update('old-test-token').digest('hex'),
    },
  })
  return { ...actual, default: constants }
})

it('checks trimmed credentials without leaking them in the error', () => {
  for (const token of ['old-test-token', '\t old-test-token \n']) {
    expect(() => validateApiToken(token)).toThrow(
      'This API token no longer works. Run `socket login` or replace SOCKET_CLI_API_TOKEN.',
    )
  }
  expect(validateApiToken('  current-token\t')).toBe('current-token')
  expect(() => validateApiToken('  ')).toThrow('The API token is blank')
  expect(validateApiToken('')).toBe('')
  expect(validateApiToken(undefined)).toBeUndefined()
})

it('rejects a retired token before direct API calls or helper launches', async () => {
  const failure = {
    ok: false,
    cause: expect.stringContaining('no longer works'),
  }
  await expect(queryApiSafeTextWithStatus('test')).resolves.toMatchObject(
    failure,
  )
  await expect(
    sendApiRequest('test', { method: 'POST' }),
  ).resolves.toMatchObject(failure)
  await expect(
    sendApiRequest('test', { method: 'PUT' }),
  ).resolves.toMatchObject(failure)
  await expect(
    getAlertsMapFromPurls(['pkg:npm/example@1'], { allowPublic: true }),
  ).rejects.toThrow('no longer works')
  await expect(spawnCoana([], 'example')).resolves.toMatchObject(failure)
  await expect(
    cmdPatch.run([], import.meta, { parentName: 'socket' }),
  ).rejects.toThrow('no longer works')
})
