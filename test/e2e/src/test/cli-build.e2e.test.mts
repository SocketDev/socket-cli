import { expect, test } from 'vitest'

import constants from '../../../../src/constants.mts'
import { spawnSocketCli } from '../../../utils.mts'

test('the built CLI prints its version without API credentials', async () => {
  const result = await spawnSocketCli(constants.binCliPath, ['--version'], {
    env: { SOCKET_CLI_NO_API_TOKEN: '1' },
  })

  expect(result.code).toBe(0)
  expect(result.stdout.trim()).toMatch(/^\d+\.\d+/)
  expect(result.stderr).toBe('')
})
