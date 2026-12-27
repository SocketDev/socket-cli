import { FLAG_PROD } from '../../../../constants.mts'
import { spawn } from '../../../../utils/spawn.mts'
import { matchLsCmdViewHumanStdout, yarnLockSrcIncludes } from '../matches.mts'

import type { EnvDetails } from '../../../../utils/package-environment.mts'
import type { ListOptions, PackageManager } from '../types.mts'

async function lsYarnClassic(
  pkgEnvDetails: EnvDetails,
  options?: ListOptions | undefined,
): Promise<string> {
  const { cwd = process.cwd() } = {
    __proto__: null,
    ...options,
  } as ListOptions
  try {
    // However, Yarn Classic does support it.
    // https://github.com/yarnpkg/yarn/releases/tag/v1.0.0
    // > Fix: Excludes dev dependencies from the yarn list output when the
    //   environment is production
    return (
      await spawn(pkgEnvDetails.agentExecPath, ['list', FLAG_PROD], { cwd })
    ).stdout
  } catch {}
  return ''
}

export const yarnClassic: PackageManager = {
  manifestField: 'resolutions',
  listPackages: lsYarnClassic,
  lockfileIncludes: yarnLockSrcIncludes,
  listingIncludes: matchLsCmdViewHumanStdout,
}
