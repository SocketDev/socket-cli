import type { ListOptions, PackageManager } from './types.mts'
import type { EnvDetails } from '../../../utils/package-environment.mts'
import { matchQueryCmdStdout, npmLockSrcIncludes } from './matches.mts'
import { npmQuery } from './npm-query.mts'

async function lsNpm(
  pkgEnvDetails: EnvDetails,
  options?: ListOptions | undefined,
): Promise<string> {
  const { cwd = process.cwd() } = {
    __proto__: null,
    ...options,
  } as ListOptions
  return await npmQuery(pkgEnvDetails.agentExecPath, cwd)
}

export const npm: PackageManager = {
  manifestField: 'overrides',
  listPackages: lsNpm,
  lockfileIncludes: npmLockSrcIncludes,
  listingIncludes: matchQueryCmdStdout,
}
