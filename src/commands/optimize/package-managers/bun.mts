import type { ListOptions, PackageManager } from './types.mts'
import type { EnvDetails } from '../../../utils/package-environment.mts'
import constants from '../../../constants.mts'
import { spawn } from '../../../utils/spawn.mts'
import {
  matchLsCmdViewHumanStdout,
  npmLockSrcIncludes,
  yarnLockSrcIncludes,
} from './matches.mts'

async function lsBun(
  pkgEnvDetails: EnvDetails,
  options?: ListOptions | undefined,
): Promise<string> {
  const { cwd = process.cwd() } = {
    __proto__: null,
    ...options,
  } as ListOptions
  try {
    // Bun does not support filtering by production packages yet.
    // https://github.com/oven-sh/bun/issues/8283
    return (
      await spawn(pkgEnvDetails.agentExecPath, ['pm', 'ls', '--all'], {
        cwd,
        // On Windows, bun is often a .cmd file that requires shell execution.
        // The local spawn helper handles this properly
        // when shell is true.
        shell: constants.WIN32,
      })
    ).stdout
  } catch {}
  return ''
}

export function bunLockSrcIncludes(
  lockSrc: string,
  name: string,
  lockName?: string | undefined,
) {
  // This is a bit counterintuitive. When lockName ends with a .lockb
  // we treat it as a yarn.lock. When lockName ends with a .lock we
  // treat it as a package-lock.json. The bun.lock format is not identical
  // package-lock.json, however it close enough for npmLockIncludes to work.
  const lockfileScanner = lockName?.endsWith(constants.EXT_LOCK)
    ? npmLockSrcIncludes
    : yarnLockSrcIncludes
  return lockfileScanner(lockSrc, name)
}

export const bun: PackageManager = {
  manifestField: 'resolutions',
  listPackages: lsBun,
  lockfileIncludes: bunLockSrcIncludes,
  listingIncludes: matchLsCmdViewHumanStdout,
}
