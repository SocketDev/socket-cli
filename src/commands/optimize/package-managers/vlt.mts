import type { ListOptions, PackageManager } from './types.mts'
import type { EnvDetails } from '../../../utils/package-environment.mts'
import constants from '../../../constants.mts'
import { spawn } from '../../../utils/spawn.mts'
import { matchQueryCmdStdout } from './matches.mts'
import { cleanupQueryStdout } from './npm-query.mts'

async function lsVlt(
  pkgEnvDetails: EnvDetails,
  options?: ListOptions | undefined,
): Promise<string> {
  const { cwd = process.cwd() } = {
    __proto__: null,
    ...options,
  } as ListOptions
  let stdout = ''
  try {
    // See https://docs.vlt.sh/cli/commands/list#options.
    stdout = (
      await spawn(
        pkgEnvDetails.agentExecPath,
        ['ls', '--view', 'human', ':not(.dev)'],
        {
          cwd,
          // On Windows, pnpm is often a .cmd file that requires shell execution.
          // The local spawn helper handles this properly
          // when shell is true.
          shell: constants.WIN32,
        },
      )
    ).stdout
  } catch {}
  return cleanupQueryStdout(stdout)
}

export function vltLockSrcIncludes(lockSrc: string, name: string) {
  // Detects the package name in the following cases:
  //   "name"
  return lockSrc.includes(`"${name}"`)
}

export const vlt: PackageManager = {
  manifestField: 'overrides',
  listPackages: lsVlt,
  lockfileIncludes: vltLockSrcIncludes,
  listingIncludes: matchQueryCmdStdout,
}
