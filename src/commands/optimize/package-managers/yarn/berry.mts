import { spawn } from '../../../../utils/spawn.mts'
import { matchLsCmdViewHumanStdout, yarnLockSrcIncludes } from '../matches.mts'

import type { EnvDetails } from '../../../../utils/package-environment.mts'
import type { ListOptions, PackageManager } from '../types.mts'

async function lsYarnBerry(
  pkgEnvDetails: EnvDetails,
  options?: ListOptions | undefined,
): Promise<string> {
  const { cwd = process.cwd() } = {
    __proto__: null,
    ...options,
  } as ListOptions
  try {
    // Yarn Berry does not support filtering by production packages yet.
    // https://github.com/yarnpkg/berry/issues/5117
    return (
      await spawn(
        pkgEnvDetails.agentExecPath,
        ['info', '--recursive', '--name-only'],
        { cwd },
      )
    ).stdout
  } catch {}
  return ''
}

export const yarnBerry: PackageManager = {
  manifestField: 'resolutions',
  listPackages: lsYarnBerry,
  lockfileIncludes: yarnLockSrcIncludes,
  listingIncludes: matchLsCmdViewHumanStdout,
}
