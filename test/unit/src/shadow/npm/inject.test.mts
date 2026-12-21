import { expect, it, vi } from 'vitest'

import { installSafeArborist } from '../../../../../src/shadow/npm/arborist/index.mts'

vi.mock('../../../../../src/shadow/npm/arborist/index.mts', () => ({
  installSafeArborist: vi.fn(),
}))

it('installs the protected Arborist when npm loads the preload module', async () => {
  await import('../../../../../src/shadow/npm/inject.mts')
  expect(installSafeArborist).toHaveBeenCalledOnce()
})
