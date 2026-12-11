import type { PackageManager } from '../types.mts'
import { matchQueryCmdStdout } from '../matches.mts'
import { lsPnpm } from './dependency-graph.mts'
import { escapeRegExp } from '../../../../utils/escape-regexp.mts'

export function pnpmLockSrcIncludes(lockSrc: string, name: string) {
  const escapedName = escapeRegExp(name)
  return new RegExp(
    // Detects the package name.
    // v9.0 and v6.0 lockfile patterns:
    //   'name'
    //   name:
    //   name@
    // v6.0 lockfile patterns:
    //   /name@
    `(?<=^\\s*)(?:'${escapedName}'|/?${escapedName}(?=[:@]))`,
    'm',
  ).test(lockSrc)
}

export const pnpm: PackageManager = {
  manifestField: 'pnpm.overrides',
  listPackages: lsPnpm,
  lockfileIncludes: pnpmLockSrcIncludes,
  listingIncludes: matchQueryCmdStdout,
}
