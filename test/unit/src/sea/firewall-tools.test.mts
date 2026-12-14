import { expect, it } from 'vitest'

import { firewallEdition } from '../../../../src/sea/firewall-tools.mts'
it('uses Free unless a Firewall token or key is set', () => {
  expect(firewallEdition({ SOCKET_CLI_API_TOKEN: 'token' })).toBe('sfw')
  expect(firewallEdition({})).toBe('sfw-free')
  expect(firewallEdition({ SOCKET_API_TOKEN: ' ' })).toBe('sfw-free')
  expect(firewallEdition({ SOCKET_API_KEY: 'key' })).toBe('sfw')
  expect(firewallEdition({ SOCKET_API_TOKEN: 'token' })).toBe('sfw')
})
