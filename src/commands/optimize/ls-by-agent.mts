import constants, { FLAG_PROD } from '../../constants.mts'
import { isRecord } from '../../utils/objects.mts'
import { spawn } from '../../utils/spawn.mts'

import type { EnvDetails } from '../../utils/package-environment.mts'

const { BUN, NPM, PNPM, VLT, YARN_BERRY, YARN_CLASSIC } = constants

function cleanupQueryStdout(stdout: string): string {
  if (stdout === '') {
    return ''
  }
  let pkgs
  try {
    pkgs = JSON.parse(stdout)
  } catch {}
  if (!Array.isArray(pkgs) || !pkgs.length) {
    return ''
  }
  const names = new Set<string>()
  for (const { _id, name, pkgid } of pkgs) {
    // `npm query` results may not have a "name" property, in which case we
    // fallback to "_id" and then "pkgid".
    // `vlt ls --view json` results always have a "name" property.
    const fallback = _id ?? pkgid ?? ''
    const resolvedName = name ?? fallback.slice(0, fallback.indexOf('@', 1))
    // Add package names, except for those under the `@types` scope as those
    // are known to only be dev dependencies.
    if (resolvedName && !resolvedName.startsWith('@types/')) {
      names.add(resolvedName)
    }
  }
  return JSON.stringify(Array.from(names), null, 2)
}

async function npmQuery(npmExecPath: string, cwd: string): Promise<string> {
  let stdout = ''
  try {
    stdout = (
      await spawn(npmExecPath, ['query', ':not(.dev)'], {
        cwd,
        // On Windows, npm is often a .cmd file that requires shell execution.
        // The local spawn helper handles this properly
        // when shell is true.
        shell: constants.WIN32,
      })
    ).stdout
  } catch {}
  return cleanupQueryStdout(stdout)
}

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

export function collectPnpmDependencyNames(
  projects: unknown,
  prod = true,
): Set<string> {
  if (!Array.isArray(projects)) {
    throw new Error('Expected a project list from pnpm list --json')
  }
  const names = new Set<string>()
  const fields = ['dependencies', 'optionalDependencies']
  if (!prod) {
    fields.push('devDependencies')
  }
  const pending: unknown[] = [...projects]
  while (pending.length) {
    const node = pending.pop()
    if (!isRecord(node)) {
      continue
    }
    for (const field of fields) {
      const dependencies = node[field]
      if (isRecord(dependencies)) {
        for (const [name, dependency] of Object.entries(dependencies)) {
          names.add(name)
          // pnpm keys the edge by its alias and reports the package name in from.
          if (isRecord(dependency) && typeof dependency['from'] === 'string') {
            names.add(dependency['from'])
          }
          pending.push(dependency)
        }
      }
    }
  }
  return names
}

export async function listPnpmLockfileNames(
  pkgEnvDetails: EnvDetails,
  { cwd = process.cwd(), prod = true }: AgentListDepsOptions = {},
): Promise<Set<string>> {
  const { stdout } = await spawn(
    pkgEnvDetails.agentExecPath,
    [
      'list',
      '--lockfile-only',
      '--recursive',
      '--include-workspace-root',
      '--json',
      ...(prod ? [FLAG_PROD] : []),
      '--depth',
      'Infinity',
    ],
    { cwd, shell: constants.WIN32 },
  )
  return collectPnpmDependencyNames(JSON.parse(stdout), prod)
}

export async function lsPnpm(
  pkgEnvDetails: EnvDetails,
  options?: AgentListDepsOptions | undefined,
): Promise<string | Set<string>> {
  if (pkgEnvDetails.agentVersion.major >= 11) {
    return await listPnpmLockfileNames(pkgEnvDetails, options)
  }
  const { cwd = process.cwd(), npmExecPath } = {
    __proto__: null,
    ...options,
  } as AgentListDepsOptions
  if (!constants.WIN32 && npmExecPath && npmExecPath !== NPM) {
    const result = await npmQuery(npmExecPath, cwd)
    if (result) {
      return result
    }
  }
  // Read install names from the installed graph. Store paths lose aliases and
  // splitting them at the last slash drops the scope of scoped packages.
  try {
    const { stdout } = await spawn(
      pkgEnvDetails.agentExecPath,
      ['list', '--json', FLAG_PROD, '--depth', 'Infinity'],
      { cwd, shell: constants.WIN32 },
    )
    return collectPnpmDependencyNames(JSON.parse(stdout))
  } catch {
    return ''
  }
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
