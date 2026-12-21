import { expect, it } from 'vitest'

import { NODE_VERSION } from '../../../../src/sea/node-version.mts'

it('uses the pinned Node runtime for the runner and the native CLI', () => {
  expect(
    process.versions.node,
    'Use the Node version in src/sea/.node-version',
  ).toBe(NODE_VERSION)
  expect(process.env['SOCKET_CLI_NATIVE_TEST_NODE_VERSION']).toBe(NODE_VERSION)
  expect(process.getBuiltinModule('node:ffi')).toHaveProperty('dlopen')
})
