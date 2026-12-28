import { expect, it } from 'vitest'

import { firewallToken } from '../../../../src/sea/firewall-tools.mts'

it('finds the first nonblank token in Firewall order', () => {
  expect(firewallToken({})).toBeUndefined()
  expect(firewallToken({ SOCKET_API_TOKEN: ' ' })).toBeUndefined()
  expect(firewallToken({ SOCKET_CLI_API_TOKEN: 'token' })).toBe('token')
  expect(firewallToken({ SOCKET_API_TOKEN: ' ', SOCKET_API_KEY: 'key' })).toBe(
    'key',
  )
  expect(
    firewallToken({ SOCKET_API_TOKEN: 'token', SOCKET_API_KEY: 'key' }),
  ).toBe('token')
})
