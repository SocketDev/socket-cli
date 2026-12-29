import { lstatSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'

import { isPathOutsideBase } from './path.mts'
import { SOCKET_JSON } from '../constants.mts'

import type { CResult } from '../types.mts'

export { isPathOutsideBase } from './path.mts'

export type ManifestPathSource = 'cli' | 'socket.json' | 'default'

function canonicalizeForContainment(filePath: string): string {
  const absolutePath = path.resolve(filePath)
  let existingPath = absolutePath
  // lstat distinguishes a missing entry from a link whose target is missing.
  // Realpath must succeed for every existing entry, including the link.
  while (!lstatSync(existingPath, { throwIfNoEntry: false })) {
    const parent = path.dirname(existingPath)
    if (parent === existingPath) {
      break
    }
    existingPath = parent
  }
  const resolved = realpathSync.native(existingPath)
  const rest = path.relative(existingPath, absolutePath)
  // Windows can report a missing entry when a parent is a regular file.
  if (rest && !statSync(resolved).isDirectory()) {
    throw new Error(`Expected a directory at ${existingPath}`)
  }
  return path.join(resolved, rest)
}

export function isPathInsideDir(dir: string, filePath: string): boolean {
  try {
    const relative = path.relative(
      realpathSync.native(dir),
      canonicalizeForContainment(filePath),
    )
    return !isPathOutsideBase(relative)
  } catch {
    // An unresolved link or unreadable ancestor cannot prove containment.
    return false
  }
}

// A scanned repository controls its own socket.json, so a file path it
// supplies must not reach outside the project.
export function checkSocketJsonPathInside({
  cwd,
  flag,
  resolved,
  setting,
  value,
}: {
  cwd: string
  flag?: string | undefined
  resolved: string
  setting?: string | undefined
  value: string
}): CResult<string> {
  if (isPathInsideDir(cwd, resolved)) {
    return { ok: true, data: resolved }
  }
  return {
    ok: false,
    message: setting
      ? `Refused a file path chosen by ${SOCKET_JSON}`
      : 'Refused a manifest path',
    cause: [
      ...(setting ? [`${SOCKET_JSON} in ${cwd} sets ${setting}.`] : []),
      `Could not verify that \`${value}\` (${resolved}) stays inside ${cwd}.`,
      flag
        ? `Pass a trusted path with ${flag} on the command line.`
        : 'Choose a path inside the project.',
    ].join('\n'),
  }
}
