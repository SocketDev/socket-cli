import path from 'node:path'

import fastGlob from 'fast-glob'

import { logger } from '../../utils/logger.mts'
import { isRecord } from '../../utils/objects.mts'
import { readPackageJson } from '../../utils/packages.mts'
import { isPathInsideDir } from '../../utils/socket-json-paths.mts'

import type { PackageJson } from '../../utils/packages.mts'

// Yarn selects workspaces by package name, which can differ from the folder.
export async function readYarnManifests(
  cwd: string,
  workspace?: string,
): Promise<PackageJson[]> {
  const dir = path.resolve(cwd)
  const root = workspace
    ? await readPackageJson(dir, { throws: false })
    : await readPackageJson(dir)
  const config = root?.workspaces
  const patterns = isRecord(config) ? config['packages'] : config
  if (!Array.isArray(patterns)) {
    if (!workspace) {
      return root ? [root] : []
    }
    const parent = path.dirname(dir)
    if (parent !== dir) {
      return await readYarnManifests(parent, workspace)
    }
  } else {
    const manifests = root && !workspace ? [root] : []
    const globs = patterns
      .filter(
        (pattern): pattern is string =>
          typeof pattern === 'string' &&
          !!pattern &&
          !path.isAbsolute(pattern) &&
          !pattern.split(/[\\/]/).includes('..'),
      )
      .map(pattern => `${pattern.replace(/\/$/, '')}/package.json`)
    const files = await fastGlob(globs, {
      cwd: dir,
      absolute: true,
      followSymbolicLinks: false,
      ignore: ['**/node_modules/**', '**/.git/**', '**/.yarn/**'],
    })
    for (const file of files) {
      if (
        file === path.join(dir, 'package.json') ||
        !isPathInsideDir(dir, file)
      ) {
        continue
      }
      // eslint-disable-next-line no-await-in-loop -- Stop at the named member and bound open files.
      const member = await readPackageJson(file, { throws: false })
      if (member && (!workspace || member.name === workspace)) {
        manifests.push(member)
        if (workspace) {
          break
        }
      }
    }
    if (manifests.length) {
      return manifests
    }
  }
  logger.warn(
    'Socket could not find the Yarn workspace to check. Check its name and folder.',
  )
  return []
}
