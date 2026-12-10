import constants, { FLAG_PROD } from '../../constants.mts'
import { cleanupQueryStdout, npmQuery } from './package-managers/npm-query.mts'
import { lsPnpm } from './package-managers/pnpm/dependency-graph.mts'
import { spawn } from '../../utils/spawn.mts'

import type { EnvDetails } from '../../utils/package-environment.mts'

const { BUN, NPM, PNPM, VLT, YARN_BERRY, YARN_CLASSIC } = constants

export async function lsBun(
  pkgEnvDetails: EnvDetails,
  options?: AgentListDepsOptions | undefined,
): Promise<string> {
  const { cwd = process.cwd() } = {
    __proto__: null,
    ...options,
  } as AgentListDepsOptions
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

export async function lsNpm(
  pkgEnvDetails: EnvDetails,
  options?: AgentListDepsOptions | undefined,
): Promise<string> {
  const { cwd = process.cwd() } = {
    __proto__: null,
    ...options,
  } as AgentListDepsOptions
  return await npmQuery(pkgEnvDetails.agentExecPath, cwd)
}

export async function lsVlt(
  pkgEnvDetails: EnvDetails,
  options?: AgentListDepsOptions | undefined,
): Promise<string> {
  const { cwd = process.cwd() } = {
    __proto__: null,
    ...options,
  } as AgentListDepsOptions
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

export async function lsYarnBerry(
  pkgEnvDetails: EnvDetails,
  options?: AgentListDepsOptions | undefined,
): Promise<string> {
  const { cwd = process.cwd() } = {
    __proto__: null,
    ...options,
  } as AgentListDepsOptions
  try {
    // Yarn Berry does not support filtering by production packages yet.
    // https://github.com/yarnpkg/berry/issues/5117
    return (
      await spawn(
        pkgEnvDetails.agentExecPath,
        ['info', '--recursive', '--name-only'],
        {
          cwd,
          // On Windows, yarn is often a .cmd file that requires shell execution.
          // The local spawn helper handles this properly
          // when shell is true.
          shell: constants.WIN32,
        },
      )
    ).stdout
  } catch {}
  return ''
}

export async function lsYarnClassic(
  pkgEnvDetails: EnvDetails,
  options?: AgentListDepsOptions | undefined,
): Promise<string> {
  const { cwd = process.cwd() } = {
    __proto__: null,
    ...options,
  } as AgentListDepsOptions
  try {
    // However, Yarn Classic does support it.
    // https://github.com/yarnpkg/yarn/releases/tag/v1.0.0
    // > Fix: Excludes dev dependencies from the yarn list output when the
    //   environment is production
    return (
      await spawn(pkgEnvDetails.agentExecPath, ['list', FLAG_PROD], {
        cwd,
        // On Windows, yarn is often a .cmd file that requires shell execution.
        // The local spawn helper handles this properly
        // when shell is true.
        shell: constants.WIN32,
      })
    ).stdout
  } catch {}
  return ''
}

export type AgentListDepsOptions = {
  prod?: boolean | undefined
  cwd?: string | undefined
  npmExecPath?: string | undefined
}

export async function listPackages(
  pkgEnvDetails: EnvDetails,
  options?: AgentListDepsOptions | undefined,
): Promise<string | Set<string>> {
  switch (pkgEnvDetails.agent) {
    case BUN:
      return await lsBun(pkgEnvDetails, options)
    case PNPM:
      return await lsPnpm(pkgEnvDetails, options)
    case VLT:
      return await lsVlt(pkgEnvDetails, options)
    case YARN_BERRY:
      return await lsYarnBerry(pkgEnvDetails, options)
    case YARN_CLASSIC:
      return await lsYarnClassic(pkgEnvDetails, options)
    case NPM:
    default:
      return await lsNpm(pkgEnvDetails, options)
  }
}
