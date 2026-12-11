import { existsSync } from 'node:fs'
import path from 'node:path'

import { resolveBinPathSync, whichBinSync } from './bin.mts'
import { InputError } from './errors.mts'
import { isDirSync, realpathOrResolved } from './fs.mts'
import {
  createSupportedFilesFilter,
  globWithGitIgnore,
  pathsToGlobPatterns,
  stripTrailingSlash,
} from './glob.mts'
import { normalizePath } from './path.mts'
import constants, { NODE_MODULES, NPM } from '../constants.mts'

import type { SocketYml } from '@socketsecurity/config'
import type { SocketSdkSuccessResult } from '@socketsecurity/sdk'

export function findBinPathDetailsSync(binName: string): {
  name: string
  path: string | undefined
  shadowed: boolean
} {
  const rawBinPaths =
    whichBinSync(binName, {
      all: true,
      nothrow: true,
    }) ?? []
  // whichBinSync may return a string when only one result is found, even with all: true.
  // This handles both the current published version and future versions.
  const binPaths = Array.isArray(rawBinPaths)
    ? rawBinPaths
    : typeof rawBinPaths === 'string'
      ? [rawBinPaths]
      : []
  const { shadowBinPath } = constants
  let shadowIndex = -1
  let theBinPath: string | undefined
  for (let i = 0, { length } = binPaths; i < length; i += 1) {
    const binPath = binPaths[i]!
    // Skip our bin directory if it's in the front.
    if (path.dirname(binPath) === shadowBinPath) {
      shadowIndex = i
    } else {
      theBinPath = resolveBinPathSync(binPath)
      break
    }
  }
  return { name: binName, path: theBinPath, shadowed: shadowIndex !== -1 }
}

export function findNpmDirPathSync(npmBinPath: string): string | undefined {
  const { WIN32 } = constants
  let thePath = npmBinPath
  while (true) {
    const libNmNpmPath = path.join(thePath, `lib/${NODE_MODULES}/${NPM}`)
    // mise, which uses opaque binaries, puts its npm bin in a path like:
    //   /Users/SomeUsername/.local/share/mise/installs/node/vX.X.X/bin/npm.
    // HOWEVER, the location of the npm install is:
    //   /Users/SomeUsername/.local/share/mise/installs/node/vX.X.X/lib/node_modules/npm.
    if (
      // Use existsSync here because statsSync, even with { throwIfNoEntry: false },
      // will throw an ENOTDIR error for paths like ./a-file-that-exists/a-directory-that-does-not.
      // See https://github.com/nodejs/node/issues/56993.
      isDirSync(libNmNpmPath)
    ) {
      thePath = libNmNpmPath
    }
    const hasNmInCurrPath = isDirSync(path.join(thePath, NODE_MODULES))
    const hasNmInParentPath =
      !hasNmInCurrPath && isDirSync(path.join(thePath, `../${NODE_MODULES}`))
    if (
      // npm bin paths may look like:
      //   /usr/local/share/npm/bin/npm
      //   /Users/SomeUsername/.nvm/versions/node/vX.X.X/bin/npm
      //   C:\Users\SomeUsername\AppData\Roaming\npm\bin\npm.cmd
      // OR
      //   C:\Program Files\nodejs\npm.cmd
      //
      // In practically all cases the npm path contains a node_modules folder:
      //   /usr/local/share/npm/bin/npm/node_modules
      //   C:\Program Files\nodejs\node_modules
      (hasNmInCurrPath ||
        // In some bespoke cases the node_modules folder is in the parent directory.
        hasNmInParentPath) &&
      // Optimistically look for the default location.
      (path.basename(thePath) === NPM ||
        // Chocolatey installs npm bins in the same directory as node bins.
        (WIN32 && existsSync(path.join(thePath, `${NPM}.cmd`))))
    ) {
      return hasNmInParentPath ? path.dirname(thePath) : thePath
    }
    const parent = path.dirname(thePath)
    if (parent === thePath) {
      return undefined
    }
    thePath = parent
  }
}

export type PackageFilesForScanOptions = {
  // Already-anchored minimatch patterns to skip, forwarded straight to
  // fast-glob. Bypasses the gitignore translator — use this for CLI-supplied
  // exclusions whose contract is anchored micromatch from `cwd`. Mix with
  // `config.projectIgnorePaths` for gitignore-style patterns.
  additionalIgnores?: readonly string[] | undefined
  includeDirs?: readonly string[] | undefined
  excludedEcosystems?: readonly string[] | undefined
  cwd?: string | undefined
  literalPaths?: boolean | undefined
  config?: SocketYml | undefined
}

/**
 * Converts absolute scan targets inside cwd back to cwd-relative paths before
 * glob expansion. SCA excludes passed through `additionalIgnores` are anchored
 * to cwd, so package discovery needs target globs in the same coordinate
 * system for fast-glob to apply those ignores consistently.
 */
function normalizeScanInputPath(pathToNormalize: string, cwd: string): string {
  if (!path.isAbsolute(pathToNormalize)) {
    return stripTrailingSlash(normalizePath(pathToNormalize))
  }
  const relativePath = path.relative(cwd, pathToNormalize)
  const isInsideCwd =
    relativePath === '' ||
    (!relativePath.startsWith('..') && !path.isAbsolute(relativePath))
  if (!isInsideCwd) {
    // Globs use forward slashes, including for absolute paths outside cwd.
    return pathToNormalize.replaceAll(path.sep, '/')
  }
  return stripTrailingSlash(relativePath.replaceAll('\\', '/')) || '.'
}

export async function getPackageFilesForScan(
  inputPaths: string[],
  supportedFiles: SocketSdkSuccessResult<'getSupportedFiles'>['data'],
  options?: PackageFilesForScanOptions | undefined,
): Promise<string[]> {
  const {
    additionalIgnores,
    config: socketConfig,
    cwd = process.cwd(),
    excludedEcosystems = [],
    includeDirs,
    literalPaths = false,
  } = {
    __proto__: null,
    ...options,
  } as PackageFilesForScanOptions

  // Apply the supported files filter during streaming to avoid accumulating
  // all files in memory. This is critical for large monorepos with 100k+ files
  // where accumulating all paths before filtering causes OOM errors.
  // Use the API's manifest families (including SBOM formats), which can differ
  // from package URL types and can change by organization.
  for (let i = 0; i < excludedEcosystems.length; i += 1) {
    const name = excludedEcosystems[i]!
    if (!Object.hasOwn(supportedFiles, name)) {
      throw new InputError(
        `Unknown manifest ecosystem "${name}". Choose from: ${Object.keys(supportedFiles).sort().join(', ')}.`,
      )
    }
  }
  const includedFiles = excludedEcosystems.length
    ? Object.fromEntries(
        Object.entries(supportedFiles).filter(
          ([name]) => !excludedEcosystems.includes(name),
        ),
      )
    : supportedFiles
  const filter = createSupportedFilesFilter(includedFiles)

  const canonicalCwd = literalPaths ? await realpathOrResolved(cwd) : cwd
  const normalizedInputPaths = inputPaths.map(p => {
    if (!literalPaths) {
      return normalizeScanInputPath(p, cwd)
    }
    // Generators can return canonical absolute paths from a symlinked checkout.
    // Keep glob and ignore patterns relative to the same scan root.
    const absolute = path.resolve(cwd, p)
    let relative = path.relative(cwd, absolute)
    if (path.isAbsolute(p) && canonicalCwd !== path.resolve(cwd)) {
      const canonicalRelative = path.relative(canonicalCwd, absolute)
      if (
        canonicalRelative !== '..' &&
        !canonicalRelative.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(canonicalRelative)
      ) {
        relative = canonicalRelative
      }
    }
    return relative.split(path.sep).join('/') || '.'
  })

  return await globWithGitIgnore(
    pathsToGlobPatterns(normalizedInputPaths, cwd, literalPaths),
    {
      additionalIgnores,
      followSymbolicLinks: !literalPaths,
      cwd,
      filter,
      includeDirs,
      socketConfig,
    },
  )
}
