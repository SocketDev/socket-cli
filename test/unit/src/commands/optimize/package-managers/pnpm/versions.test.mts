import { expect, it } from 'vitest'

import {
  tracksPnpmOverrides,
  usesPnpmWorkspaceOverrides,
} from '../../../../../../../src/commands/optimize/package-managers/pnpm/versions.mts'

import type { EnvDetails } from '../../../../../../../src/utils/package-environment.mts'

it.each([
  ['pnpm', 10, false, false],
  ['pnpm', 11, true, false],
  ['pnpm', 12, true, true],
  ['npm', 12, false, false],
] as const)(
  'selects override support for %s %i',
  (agent, major, workspace, tracks) => {
    const env = { agent, agentVersion: { major } } as EnvDetails
    expect(usesPnpmWorkspaceOverrides(env)).toBe(workspace)
    expect(tracksPnpmOverrides(env)).toBe(tracks)
  },
)
