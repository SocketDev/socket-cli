import constants, { FLAG_PROD, NPM } from '../../../../constants.mts'
import { isRecord } from '../../../../utils/objects.mts'
import { spawn } from '../../../../utils/spawn.mts'
import { npmQuery } from '../npm-query.mts'
import { usesPnpmWorkspaceOverrides } from './versions.mts'

import type { EnvDetails } from '../../../../utils/package-environment.mts'
import type { AgentListDepsOptions } from '../../ls-by-agent.mts'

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
  if (usesPnpmWorkspaceOverrides(pkgEnvDetails)) {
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
