import path from 'node:path'

import { expect } from 'vitest'

// These loopback tests need Node's real CONNECT and redirect agents.
// Loading Nock even once replaces them before the SDK imports them.
const file = path.basename(expect.getState().testPath ?? '')
if (file !== 'oauth-proxy.test.mts' && file !== 'sdk-proxy.test.mts') {
  await import('./utils/offline.mts')
}
