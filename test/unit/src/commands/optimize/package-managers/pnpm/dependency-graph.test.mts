import { expect, it, vi } from 'vitest'

import {
  collectPnpmDependencyNames,
  lsPnpm,
} from '../../../../../../../src/commands/optimize/package-managers/pnpm/dependency-graph.mts'
import { spawn } from '../../../../../../../src/utils/spawn.mts'

vi.mock('../../../../../../../src/utils/spawn.mts', () => ({ spawn: vi.fn() }))

it('includes the real name and install name of a nested pnpm alias', () => {
  const projects = [
    {
      dependencies: {
        parent: { optionalDependencies: { alias: { from: '@scope/target' } } },
      },
    },
  ]
  expect([...collectPnpmDependencyNames(projects)].sort()).toEqual([
    '@scope/target',
    'alias',
    'parent',
  ])
})

it.each([11, 12])('reads the production lockfile with pnpm %i', async major => {
  vi.mocked(spawn).mockResolvedValueOnce({ stdout: '[]' } as never)
  await lsPnpm({
    agent: 'pnpm',
    agentExecPath: 'pnpm',
    agentVersion: { major },
  } as never)
  expect(spawn).toHaveBeenLastCalledWith(
    'pnpm',
    [
      'list',
      '--lockfile-only',
      '--recursive',
      '--include-workspace-root',
      '--json',
      '--prod',
      '--depth',
      'Infinity',
    ],
    expect.anything(),
  )
})

it('uses package names instead of store directories on older pnpm', async () => {
  const graph = [
    { name: 'fixture', dependencies: { alias: { from: '@scope/widget' } } },
  ]
  vi.mocked(spawn).mockResolvedValueOnce({
    stdout: JSON.stringify(graph),
  } as never)
  const result = await lsPnpm({
    agentExecPath: 'pnpm',
    agentVersion: { major: 10 },
  } as never)
  expect(spawn).toHaveBeenCalledWith(
    'pnpm',
    ['list', '--json', '--prod', '--depth', 'Infinity'],
    expect.anything(),
  )
  expect(result).toEqual(new Set(['alias', '@scope/widget']))
})

it('includes development edges only in the full pnpm graph', () => {
  const projects = [
    {
      devDependencies: {
        tool: { dependencies: { alias: { from: '@scope/target' } } },
      },
      overrides: { unused: '1.0.0' },
    },
  ]
  expect([...collectPnpmDependencyNames(projects, false)].sort()).toEqual([
    '@scope/target',
    'alias',
    'tool',
  ])
  expect([...collectPnpmDependencyNames(projects, true)]).toEqual([])
})

it('rejects invalid pnpm listings and skips malformed edges', () => {
  expect(() =>
    collectPnpmDependencyNames({ error: 'unknown command' }),
  ).toThrow('Expected a project list')
  expect(
    collectPnpmDependencyNames([null, { dependencies: { widget: null } }]),
  ).toEqual(new Set(['widget']))
})

it('leaves the dependency set unknown if legacy pnpm cannot list packages', async () => {
  vi.mocked(spawn).mockRejectedValueOnce(new Error('unavailable'))
  await expect(
    lsPnpm({
      agent: 'pnpm',
      agentExecPath: 'pnpm',
      agentVersion: { major: 10 },
    } as never),
  ).resolves.toBe('')
})

it.skipIf(process.platform === 'win32')(
  'uses the configured npm query for a legacy pnpm workspace',
  async () => {
    vi.mocked(spawn).mockResolvedValueOnce({
      stdout: '[{"name":"runtime"}]',
    } as never)
    const listed = await lsPnpm(
      { agent: 'pnpm', agentVersion: { major: 10 } } as never,
      { cwd: 'workspace', npmExecPath: '/tools/npm' },
    )
    expect(JSON.parse(String(listed))).toEqual(['runtime'])
    expect(spawn).toHaveBeenLastCalledWith(
      '/tools/npm',
      ['query', ':not(.dev)'],
      expect.objectContaining({ cwd: 'workspace' }),
    )
  },
)
