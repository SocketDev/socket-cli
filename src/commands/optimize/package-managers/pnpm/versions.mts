import { PNPM } from '../../../../constants.mts'

import type { EnvDetails } from '../../../../utils/package-environment.mts'

// The optimizer reads the lockfile graph and writes workspace YAML starting with pnpm 11.
export function usesPnpmWorkspaceOverrides(env: EnvDetails): boolean {
  return env.agent === PNPM && env.agentVersion.major >= 11
}

export function tracksPnpmOverrides(env: EnvDetails): boolean {
  return env.agent === PNPM && env.agentVersion.major >= 12
}
