import { realpathSync } from 'node:fs'
import path from 'node:path'

import { InputError } from '../../utils/errors.mts'
import { isDirSync } from '../../utils/fs.mts'

import type { MeowFlags } from '../../flags.mts'

export const workspaceScanFlags = {
  subPath: {
    type: 'string',
    isMultiple: true,
    description:
      'Scan this directory under the scan root. Repeat to combine directories in one scan. Requires --workspace-name.',
  },
  workspaceName: {
    type: 'string',
    description:
      'Append this name to the repository slug for a separate scan history. Requires --sub-path.',
  },
} satisfies MeowFlags

export type WorkspaceScan = {
  name: string
  targets: string[]
}

export function resolveWorkspaceScan(
  flags: Record<string, unknown>,
  cwd: string,
): WorkspaceScan | undefined {
  const paths = flags['subPath']
  const name = flags['workspaceName']
  const hasPaths = Array.isArray(paths) && paths.length > 0
  if (!hasPaths && name === undefined) {
    return undefined
  }
  if (!hasPaths || typeof name !== 'string' || !name.trim()) {
    throw new InputError('Use --sub-path and --workspace-name together.')
  }
  if (name.includes('/') || name.includes('\\')) {
    throw new InputError(
      '--workspace-name must be a repository name suffix without slashes.',
    )
  }

  const root = realpathSync(cwd)
  const targets = new Set<string>()
  for (let i = 0, { length } = paths; i < length; i += 1) {
    const dir = paths[i]
    if (
      typeof dir !== 'string' ||
      !dir ||
      path.isAbsolute(dir) ||
      path.win32.isAbsolute(dir) ||
      dir.split(/[\\/]/u).includes('..')
    ) {
      throw new InputError(
        `--sub-path must be relative to the scan root. Got '${dir}'.`,
      )
    }
    const absolute = path.resolve(root, dir)
    if (!isDirSync(absolute)) {
      throw new InputError(
        `--sub-path must name an existing directory. Got '${dir}'.`,
      )
    }
    const relative = path.relative(root, realpathSync(absolute))
    if (
      relative === '..' ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      throw new InputError(
        `--sub-path must stay inside the scan root. Got '${dir}'.`,
      )
    }
    targets.add(relative.split(path.sep).join('/') || '.')
  }
  return { name: name.trim(), targets: [...targets] }
}

export function workspaceRepoName(repo: string, scope?: WorkspaceScan): string {
  return scope ? `${repo}-${scope.name}` : repo
}
