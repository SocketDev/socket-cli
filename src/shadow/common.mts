import { fileURLToPath } from 'node:url'

import constants, { PACKAGE_JSON } from '../constants.mts'
import { getAlertsMapFromPurls } from '../utils/alerts-map.mts'
import { isAddCommand } from '../utils/cmd.mts'
import { debugDir, debugFn, debugScan } from '../utils/debug.mts'
import { logger } from '../utils/logger.mts'
import { registryNpmSpecToPurl } from '../utils/npm-spec.mts'
import { logAlertsMap } from '../utils/socket-package-alert.mts'
import { readYarnManifests } from './yarn/workspaces.mts'

import type { AlertsByPurl } from '../utils/socket-package-alert.mts'
import type { Spinner } from '../utils/spinner.mts'

function registryPurls(specs: string[]): string[] {
  const purls: string[] = []
  for (const spec of specs) {
    const purl = registryNpmSpecToPurl(spec)
    if (purl) {
      purls.push(purl)
    }
  }
  if (purls.length < specs.length) {
    logger.warn(
      'Socket could not check some package sources. Review them before you install.',
    )
  }
  return purls
}

export type DlxFlags = {
  // Options whose value names a package to download.
  package: ReadonlySet<string>
  // Other options that take the next argument as their value.
  withValue: ReadonlySet<string>
}

/**
 * Package option values, or else the first positional, name packages. Later
 * positionals are arguments for the launched binary.
 */
function extractPackagePurlsFromDlxArgs(
  rawArgs: string[] | readonly string[],
  dlxFlags: DlxFlags,
): string[] {
  const pkgSpecs: string[] = []
  const args = rawArgs.slice(1)
  for (let i = 0, { length } = args; i < length; i += 1) {
    const arg = args[i]!
    if (arg === '--') {
      break
    }
    if (arg.startsWith('-')) {
      const eqIndex = arg.indexOf('=')
      const name = eqIndex === -1 ? arg : arg.slice(0, eqIndex)
      const isPackageFlag = dlxFlags.package.has(name)
      if (eqIndex !== -1) {
        if (isPackageFlag) {
          pkgSpecs.push(arg.slice(eqIndex + 1))
        }
        continue
      }
      const value = args[i + 1]
      if (
        (isPackageFlag || dlxFlags.withValue.has(name)) &&
        value !== undefined &&
        !value.startsWith('-')
      ) {
        if (isPackageFlag) {
          pkgSpecs.push(value)
        }
        i += 1
      }
      continue
    }
    if (!pkgSpecs.length) {
      pkgSpecs.push(arg)
    }
    break
  }

  return registryPurls(pkgSpecs)
}

async function manifestPurls(
  cwd: string,
  workspace?: string,
): Promise<string[]> {
  const specs: string[] = []
  try {
    for (const pkg of await readYarnManifests(cwd, workspace)) {
      const deps = {
        ...pkg.dependencies,
        ...pkg.devDependencies,
        ...pkg.optionalDependencies,
        ...pkg.peerDependencies,
      }
      for (const [name, version] of Object.entries(deps)) {
        specs.push(typeof version === 'string' ? `${name}@${version}` : name)
      }
    }
  } catch {
    debugFn(
      'warn',
      `${PACKAGE_JSON} not found or invalid during dependency scanning`,
    )
  }
  return registryPurls(specs)
}

export type PackageScanOptions = {
  acceptRisks: boolean
  apiToken?: string | undefined
  command: string | undefined
  cwd?: string | URL
  dlxCommands?: Set<string>
  dlxFlags?: DlxFlags | undefined
  installCommands: Set<string>
  managerName: string
  workspace?: string | undefined
  nothrow?: boolean
  rawArgs: string[] | readonly string[]
  spinner?: Spinner | undefined
  viewAllRisks: boolean
}

export type PackageScanResult = {
  alertsMap?: AlertsByPurl
  shouldExit: boolean
}

/**
 * Scan packages and log alerts if found.
 */
export async function scanPackagesAndLogAlerts(
  options: PackageScanOptions,
): Promise<PackageScanResult> {
  const {
    acceptRisks,
    apiToken,
    command,
    dlxCommands,
    dlxFlags = { package: new Set(), withValue: new Set() },
    installCommands,
    managerName,
    nothrow = true,
    rawArgs,
    spinner,
    viewAllRisks,
  } = options

  let { cwd = process.cwd() } = options
  if (cwd instanceof URL) {
    cwd = fileURLToPath(cwd)
  }

  // Check if this is a command that needs security scanning.
  const isDlxCommand = dlxCommands && command && dlxCommands.has(command)
  const isInstallCommand = command && installCommands.has(command)
  const needsScanning = isDlxCommand || isInstallCommand

  if (!needsScanning) {
    return { shouldExit: false }
  }

  // Extract package names from command arguments before any downloads.
  let packagePurls: string[] = []

  if (isDlxCommand) {
    packagePurls = extractPackagePurlsFromDlxArgs(rawArgs, dlxFlags)
  } else if (isAddCommand(command)) {
    packagePurls = registryPurls(
      rawArgs.slice(1).filter(arg => !arg.startsWith('-')),
    )
  } else if (isInstallCommand) {
    // For install/update, scan dependencies from package.json.
    // Note: This scans direct dependencies only.
    packagePurls = await manifestPurls(cwd, options.workspace)
  }

  if (!packagePurls.length) {
    return { shouldExit: false }
  }

  debugScan('start', packagePurls.length)
  debugDir('inspect', { packagePurls })

  try {
    const alertsMap = await getAlertsMapFromPurls(packagePurls, {
      allowPublic: true,
      apiToken,
      filter: acceptRisks
        ? { actions: ['error'], blocked: true }
        : { actions: ['error', 'monitor', 'warn'] },
      nothrow,
      spinner,
    })

    if (alertsMap.size) {
      process.exitCode = 1
      spinner?.stop()
      logAlertsMap(alertsMap, {
        hideAt: viewAllRisks ? 'none' : 'middle',
        output: process.stderr,
      })

      const errorMessage = `Socket ${managerName} exiting due to risks.${
        viewAllRisks
          ? ''
          : `\nView all risks - Rerun with environment variable ${constants.SOCKET_CLI_VIEW_ALL_RISKS}=1.`
      }${
        acceptRisks
          ? ''
          : `\nAccept risks - Rerun with environment variable ${constants.SOCKET_CLI_ACCEPT_RISKS}=1.`
      }`.trim()

      logger.error(errorMessage)
      return { alertsMap, shouldExit: true }
    }
  } catch (e) {
    spinner?.stop()
    debugScan('error', undefined, e)
    // Continue with installation if scanning fails.
  }

  debugScan('complete', packagePurls.length)

  return { shouldExit: false }
}
