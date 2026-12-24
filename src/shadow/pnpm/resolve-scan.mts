import { promises as fs } from 'node:fs'

import semver from 'semver'

import {
  getPnpmFrozenInstallArgs,
  getPnpmOptions,
  getPnpmResolveProject,
} from './resolve-project.mts'
import constants, { PNPM, PNPM_LOCK_YAML } from '../../constants.mts'
import { getAlertsMapFromPurls } from '../../utils/alerts-map.mts'
import { debugDir, debugFn } from '../../utils/debug.mts'
import { isErrnoException } from '../../utils/errno.mts'
import { errorMessage } from '../../utils/errors.mts'
import { logger } from '../../utils/logger.mts'
import {
  extractPurlsFromPnpmLockfile,
  parsePnpmLockfile,
  readPnpmLockfile,
} from '../../utils/pnpm.mts'
import { isPathInsideDir } from '../../utils/socket-json-paths.mts'
import { logAlertsMap } from '../../utils/socket-package-alert.mts'
import { spawn } from '../../utils/spawn.mts'

import type { Spinner } from '../../utils/spinner.mts'

export type PnpmResolveScanOptions = {
  acceptRisks: boolean
  apiToken?: string | undefined
  args: readonly string[]
  cwd: string
  env: NodeJS.ProcessEnv
  realPnpmPath: string
  spinner?: Spinner | undefined
  terminatorArgs: readonly string[]
  viewAllRisks: boolean
}

export type PnpmResolveScanResult = {
  blocked: boolean
  // Replaces the user's arguments for the real install, when set.
  installArgs?: string[] | undefined
}

type FileSnapshot = Map<string, Buffer | undefined>

// The resolve step runs the user's own command with these appended, so pnpm
// writes the resolved lockfile without installing packages or running scripts.
const RESOLVE_ONLY_FLAGS = ['--lockfile-only', '--ignore-scripts']

const RESOLVE_SCAN_COMMANDS = new Set([
  'add',
  'i',
  'install',
  'install-test',
  'it',
  'up',
  'update',
])

// Resolving with `install-test` would run the test script.
const INSTALL_TEST_COMMANDS = new Set(['install-test', 'it'])

function failClosed(
  reason: string,
  acceptRisks: boolean,
): PnpmResolveScanResult {
  if (acceptRisks) {
    logger.warn(
      `${reason}\nContinuing because ${constants.SOCKET_CLI_ACCEPT_RISKS} is set.`,
    )
    return { blocked: false }
  }
  process.exitCode = 1
  logger.error(
    `${reason}\nAccept risks - Rerun with environment variable ${constants.SOCKET_CLI_ACCEPT_RISKS}=1.`,
  )
  return { blocked: true }
}

function hasFlag(args: readonly string[], flags: readonly string[]): boolean {
  return args.some(
    arg =>
      flags.includes(arg) ||
      flags.some(flag => flag.startsWith('--') && arg === `${flag}=true`),
  )
}

/**
 * Registry packages have a semver version. `file:`, `link:`, git, and tarball
 * URL dependencies have a path or URL in its place, which Socket cannot look up.
 */
function isRegistryPurl(purl: string): boolean {
  const id = purl.slice(purl.indexOf('/') + 1)
  const atIndex = id.indexOf('@', 1)
  return atIndex !== -1 && !!semver.valid(id.slice(atIndex + 1))
}

function logRisksAndExitMessage(
  alertsMap: Awaited<ReturnType<typeof getAlertsMapFromPurls>>,
  acceptRisks: boolean,
  viewAllRisks: boolean,
): void {
  process.exitCode = 1
  logAlertsMap(alertsMap, {
    hideAt: viewAllRisks ? 'none' : 'middle',
    output: process.stderr,
  })
  logger.error(
    `Socket ${PNPM} exiting due to risks.${
      viewAllRisks
        ? ''
        : `\nView all risks - Rerun with environment variable ${constants.SOCKET_CLI_VIEW_ALL_RISKS}=1.`
    }${
      acceptRisks
        ? ''
        : `\nAccept risks - Rerun with environment variable ${constants.SOCKET_CLI_ACCEPT_RISKS}=1.`
    }`.trim(),
  )
}

async function readFileIfExists(filepath: string): Promise<Buffer | undefined> {
  try {
    return await fs.readFile(filepath)
  } catch (error) {
    if (isErrnoException(error) && error.code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

async function restoreFiles(
  root: string,
  snapshot: FileSnapshot,
): Promise<boolean> {
  let restored = true
  for (const [filepath, content] of snapshot) {
    try {
      if (!isPathInsideDir(root, filepath)) {
        throw new Error('The path is outside the workspace.')
      }
      if (content === undefined) {
        // eslint-disable-next-line no-await-in-loop
        await fs.rm(filepath, { force: true })
        continue
      }
      // eslint-disable-next-line no-await-in-loop
      const current = await readFileIfExists(filepath)
      if (!current?.equals(content)) {
        // eslint-disable-next-line no-await-in-loop
        await fs.writeFile(filepath, content)
      }
    } catch (error) {
      restored = false
      logger.error(`Socket ${PNPM} could not restore ${filepath}.`)
      debugDir('error', error)
    }
  }
  return restored
}

async function snapshotFiles(
  root: string,
  filepaths: Iterable<string>,
): Promise<FileSnapshot> {
  const snapshot: FileSnapshot = new Map()
  for (const filepath of filepaths) {
    if (!isPathInsideDir(root, filepath)) {
      throw new Error('A lockfile or manifest path is outside the workspace.')
    }
    // eslint-disable-next-line no-await-in-loop
    snapshot.set(filepath, await readFileIfExists(filepath))
  }
  return snapshot
}

export function isPnpmResolveScanCommand(command: string | undefined): boolean {
  return command !== undefined && RESOLVE_SCAN_COMMANDS.has(command)
}

/**
 * Let pnpm resolve the command without installing or running scripts, scan
 * the lockfile it resolved, and undo its edits when Socket blocks the install.
 */
export async function scanResolvedPnpmDependencies(
  options: PnpmResolveScanOptions,
): Promise<PnpmResolveScanResult> {
  const {
    acceptRisks,
    apiToken,
    args,
    cwd,
    env,
    realPnpmPath,
    spinner,
    terminatorArgs,
    viewAllRisks,
  } = options
  const command = args[0]!

  if (hasFlag(args, ['-g', '--global'])) {
    // A global add already scanned the package specs it names.
    if (command === 'add') {
      return { blocked: false }
    }
    spinner?.stop()
    return failClosed(
      `Socket ${PNPM} cannot scan the versions a global ${command} resolves.\nUse \`socket ${PNPM} add --global <package>@<version>\` to install a scanned version.`,
      acceptRisks,
    )
  }

  const pnpmOptions = getPnpmOptions(args.slice(1))
  let project: Awaited<ReturnType<typeof getPnpmResolveProject>>
  let snapshot: FileSnapshot
  try {
    project = await getPnpmResolveProject({
      cwd,
      env,
      options: pnpmOptions,
      realPnpmPath,
    })
    snapshot = await snapshotFiles(project.root, project.snapshotPaths)
  } catch {
    spinner?.stop()
    return failClosed(
      `Socket ${PNPM} could not prepare a safe lockfile scan. Check your workspace and lockfile settings.`,
      acceptRisks,
    )
  }

  const isInteractive = hasFlag(args, ['-i', '--interactive'])
  const resolveArgs = [
    INSTALL_TEST_COMMANDS.has(command) ? 'install' : command,
    ...args.slice(1),
    ...RESOLVE_ONLY_FLAGS,
    ...terminatorArgs,
  ]

  debugFn('notice', `resolve: ${PNPM} ${resolveArgs.join(' ')}`)
  spinner?.start(`Resolving dependencies with ${PNPM}`)
  try {
    await spawn(realPnpmPath, resolveArgs, {
      cwd,
      env,
      spinner,
      stdio: isInteractive ? 'inherit' : 'pipe',
      // On Windows, pnpm is often a .cmd file that requires shell execution.
      shell: constants.WIN32,
    })
  } catch (e) {
    spinner?.stop()
    if (!(await restoreFiles(project.root, snapshot))) {
      process.exitCode = 1
      return { blocked: true }
    }
    const { stderr, stdout } = (e ?? {}) as {
      stderr?: unknown
      stdout?: unknown
    }
    for (const output of [stdout, stderr]) {
      if (typeof output === 'string' && output) {
        logger.error(output)
      }
    }
    debugDir('error', e)
    return failClosed(
      `Socket ${PNPM} could not resolve dependencies to scan them before installing.`,
      acceptRisks,
    )
  }

  const lockfiles = []
  let purls: string[]
  try {
    for (const filepath of project.lockfiles) {
      // eslint-disable-next-line no-await-in-loop -- Read the resolved files one at a time.
      const content = await readPnpmLockfile(filepath)
      if (content === undefined && project.lockfiles.length > 1) {
        continue
      }
      const lockfile = parsePnpmLockfile(content)
      if (!lockfile) {
        throw new Error(`Could not read ${filepath}.`)
      }
      lockfiles.push(lockfile)
    }
    if (!lockfiles.length) {
      throw new Error(`pnpm did not produce a ${PNPM_LOCK_YAML}.`)
    }
    purls = (
      await Promise.all(lockfiles.map(extractPurlsFromPnpmLockfile))
    ).flat()
  } catch (error) {
    spinner?.stop()
    if (!(await restoreFiles(project.root, snapshot))) {
      process.exitCode = 1
      return { blocked: true }
    }
    return failClosed(
      `Socket ${PNPM} could not read the resolved lockfile: ${errorMessage(error)}`,
      acceptRisks,
    )
  }

  const registryPurls = purls.filter(isRegistryPurl)
  const unscannedPurls = purls.filter(purl => !isRegistryPurl(purl))

  if (unscannedPurls.length) {
    spinner?.stop()
    logger.warn(
      `Socket cannot scan ${unscannedPurls.length} ${PNPM} ${
        unscannedPurls.length === 1 ? 'dependency' : 'dependencies'
      } installed from a local path, git, or tarball URL:\n${unscannedPurls
        .map(purl => `- ${purl.slice(purl.indexOf('/') + 1)}`)
        .join('\n')}`,
    )
  }

  debugFn('notice', `scanning: ${registryPurls.length} resolved packages`)

  try {
    const alertsMap = await getAlertsMapFromPurls(registryPurls, {
      apiToken,
      filter: acceptRisks
        ? { actions: ['error'], blocked: true }
        : { actions: ['error', 'monitor', 'warn'] },
      nothrow: true,
      overrides: lockfiles.length === 1 ? lockfiles[0]!.overrides : undefined,
      spinner,
    })
    spinner?.stop()
    if (alertsMap.size) {
      await restoreFiles(project.root, snapshot)
      logRisksAndExitMessage(alertsMap, acceptRisks, viewAllRisks)
      return { blocked: true }
    }
  } catch (e) {
    spinner?.stop()
    logger.warn(
      `Socket ${PNPM} could not scan the resolved dependencies: ${errorMessage(
        e,
      )}`,
    )
    debugDir('error', e)
  }

  return {
    blocked: false,
    // The resolve step already saved the choices and the package ranges.
    // Materialize that lockfile so pnpm cannot choose other versions.
    installArgs: getPnpmFrozenInstallArgs(command, pnpmOptions, terminatorArgs),
  }
}
