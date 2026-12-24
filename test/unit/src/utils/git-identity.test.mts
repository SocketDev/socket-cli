import { expect, it, vi } from 'vitest'

import { gitEnsureIdentity } from '../../../../src/utils/git.mts'

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }))

vi.mock('../../../../src/utils/spawn.mts', () => ({ spawn }))

it('saves both Git identity fields when the repo has no user set', async () => {
  const config = new Map<string, string>()
  let locked = false
  spawn.mockImplementation(async (_cmd, [, key, value]) => {
    if (key === '--get') {
      throw new Error('No value set')
    }
    // Git holds a single lock for the whole config file during a write.
    if (locked) {
      throw new Error('Could not lock config file')
    }
    locked = true
    await Promise.resolve()
    config.set(key, value)
    locked = false
  })

  await gitEnsureIdentity('Socket Test', 'socket@example.test', '/repo')

  expect(config.get('user.name')).toBe('Socket Test')
  expect(config.get('user.email')).toBe('socket@example.test')
})
