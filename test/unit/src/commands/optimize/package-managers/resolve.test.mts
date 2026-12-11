import { expect, it, vi } from 'vitest'

import { resolvePackageManager } from '../../../../../../src/commands/optimize/package-managers/resolve.mts'
import {
  BUN,
  NPM,
  PNPM,
  VLT,
  YARN_BERRY,
  YARN_CLASSIC,
} from '../../../../../../src/constants.mts'
import { spawn } from '../../../../../../src/utils/spawn.mts'

import type { EnvDetails } from '../../../../../../src/utils/package-environment.mts'

it.each([
  [BUN, 'bun.lock', '"widget":', ' widget@1', 'resolutions'],
  [NPM, 'package-lock.json', '"widget":', '"widget"', 'overrides'],
  [PNPM, 'pnpm-lock.yaml', '  widget@1:', '"widget"', 'pnpm.overrides'],
  [VLT, 'vlt-lock.json', '"widget"', '"widget"', 'overrides'],
  [YARN_BERRY, 'yarn.lock', '"widget@npm:1":', ' widget@1', 'resolutions'],
  [YARN_CLASSIC, 'yarn.lock', 'widget@^1:', ' widget@1', 'resolutions'],
] as const)(
  'uses the lockfile, listing and manifest formats for %s',
  (name, lockName, lock, listing, field) => {
    const manager = resolvePackageManager(name)
    expect(manager.lockfileIncludes(lock, 'widget', lockName)).toBe(true)
    expect(manager.lockfileIncludes(lock, 'other', lockName)).toBe(false)
    expect(manager.listingIncludes(listing, 'widget')).toBe(true)
    expect(manager.listingIncludes(listing, 'other')).toBe(false)
    expect(manager.manifestField).toBe(field)
  },
)

vi.mock('../../../../../../src/utils/spawn.mts', () => ({ spawn: vi.fn() }))

it.each([
  [BUN, ['pm', 'ls', '--all']],
  [YARN_CLASSIC, ['list', '--prod']],
  [YARN_BERRY, ['info', '--recursive', '--name-only']],
] as const)(
  'lists installed dependencies with %s in the requested directory',
  async (agent, args) => {
    const manager = resolvePackageManager(agent)
    const env = { agentExecPath: 'project-agent' } as EnvDetails
    vi.mocked(spawn).mockResolvedValueOnce({ stdout: ' widget@1' } as never)
    expect(await manager.listPackages(env, { cwd: 'workspace' })).toBe(
      ' widget@1',
    )
    expect(spawn).toHaveBeenLastCalledWith(
      'project-agent',
      args,
      expect.objectContaining({ cwd: 'workspace' }),
    )
  },
)

it.each([NPM, BUN, VLT, YARN_CLASSIC, YARN_BERRY])(
  'returns an empty package list if %s fails',
  async agent => {
    vi.mocked(spawn).mockRejectedValueOnce(new Error('missing executable'))
    await expect(
      resolvePackageManager(agent).listPackages({
        agentExecPath: 'missing',
      } as EnvDetails),
    ).resolves.toBe('')
  },
)

it('queries production npm dependencies and keeps each runtime package once', async () => {
  vi.mocked(spawn).mockResolvedValueOnce({
    stdout: JSON.stringify([
      { name: 'widget' },
      { _id: '@scope/runtime@2' },
      { pkgid: 'widget@1' },
      { name: '@types/widget' },
      {},
    ]),
  } as never)
  const listing = await resolvePackageManager(NPM).listPackages(
    { agentExecPath: 'npm' } as EnvDetails,
    { cwd: 'workspace' },
  )
  expect(JSON.parse(String(listing))).toEqual(['widget', '@scope/runtime'])
  expect(spawn).toHaveBeenLastCalledWith(
    'npm',
    ['query', ':not(.dev)'],
    expect.objectContaining({ cwd: 'workspace' }),
  )
})

it.each(['broken', '{}', '[]'])(
  'ignores an unusable npm listing %s',
  async stdout => {
    vi.mocked(spawn).mockResolvedValueOnce({ stdout } as never)
    await expect(
      resolvePackageManager(NPM).listPackages({
        agentExecPath: 'npm',
      } as EnvDetails),
    ).resolves.toBe('')
  },
)
