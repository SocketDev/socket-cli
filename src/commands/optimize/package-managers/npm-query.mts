import constants from '../../../constants.mts'
import { spawn } from '../../../utils/spawn.mts'

export function cleanupQueryStdout(stdout: string): string {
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

export async function npmQuery(
  npmExecPath: string,
  cwd: string,
): Promise<string> {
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
