import path from 'node:path'
import { fileURLToPath } from 'node:url'

import constants, { PNPM } from '../../constants.mts'
import { isAddCommand } from '../../utils/cmd.mts'
import { debugFn } from '../../utils/debug.mts'
import { installPnpmLinks } from '../../utils/shadow-links.mts'
import { withoutSocketTokens } from '../../utils/socket-token-env.mts'
import { spawn } from '../../utils/spawn.mts'
import { scanPackagesAndLogAlerts } from '../common.mts'
import {
  DLX_FLAGS_PNPM,
  getPnpmResolveInvocation,
  parsePnpmArgv,
} from '../pm-argv.mts'
import { ensureIpcInStdio } from '../stdio-ipc.mts'
import {
  isPnpmResolveScanCommand,
  scanResolvedPnpmDependencies,
} from './resolve-scan.mts'

import type { IpcObject } from '../../constants.mts'
import type {
  SpawnExtra,
  SpawnOptions,
  SpawnResult,
} from '../../utils/spawn.mts'

export type ShadowPnpmOptions = SpawnOptions & {
  ipc?: IpcObject | undefined
}

export type ShadowPnpmResult = {
  spawnPromise: SpawnResult<string, SpawnExtra | undefined>
}

const DLX_COMMANDS = new Set(['dlx'])

const INSTALL_COMMANDS = new Set([
  'add',
  'i',
  'install',
  'install-test',
  'it',
  'update',
  'up',
])

export default async function shadowPnpmBin(
  args: string[] | readonly string[] = process.argv.slice(2),
  options?: ShadowPnpmOptions | undefined,
  extra?: SpawnExtra | undefined,
): Promise<ShadowPnpmResult> {
  const opts = { __proto__: null, ...options } as ShadowPnpmOptions
  const { env: spawnEnv, ipc, ...spawnOpts } = opts

  let { cwd = process.cwd() } = opts
  if (cwd instanceof URL) {
    cwd = fileURLToPath(cwd)
  }

  const { spinner } = opts
  const wasSpinning = !!spinner?.isSpinning

  // Check if this is a command that needs security scanning.
  const parsed = parsePnpmArgv(args)
  const { command, commandIndex, dir, dryRun, prefixIndex, scanArgs } = parsed
  const isDlxCommand = command && DLX_COMMANDS.has(command)
  const isInstallCommand = command && INSTALL_COMMANDS.has(command)
  const needsScanning = isDlxCommand || isInstallCommand

  spinner?.start()

  const realPnpmPath = await installPnpmLinks(constants.shadowBinPath)
  const env = withoutSocketTokens({ ...process.env, ...spawnEnv })
  let installArgs: string[] | undefined

  if (needsScanning && !dryRun) {
    const scanCwd = dir === undefined ? cwd : path.resolve(cwd, dir)
    const acceptRisks =
      !!ipc?.[constants.SOCKET_CLI_SHADOW_ACCEPT_RISKS] ||
      !!constants.ENV.SOCKET_CLI_ACCEPT_RISKS
    const apiToken = ipc?.[constants.SOCKET_CLI_SHADOW_API_TOKEN]
    const viewAllRisks = !!constants.ENV.SOCKET_CLI_VIEW_ALL_RISKS

    // Handle add and dlx commands with shared utility.
    // pnpm also accepts package specs on the install and i commands.
    const namedInstall =
      (command === 'install' || command === 'i') &&
      scanArgs.slice(1).some(arg => !arg.startsWith('-'))
    if (isDlxCommand || isAddCommand(command) || namedInstall) {
      const scanResult = await scanPackagesAndLogAlerts({
        acceptRisks,
        apiToken,
        command: namedInstall ? 'add' : command,
        cwd: scanCwd,
        dlxCommands: DLX_COMMANDS,
        dlxFlags: DLX_FLAGS_PNPM,
        installCommands: INSTALL_COMMANDS,
        managerName: PNPM,
        rawArgs: scanArgs,
        spinner,
        viewAllRisks,
      })

      if (scanResult.shouldExit) {
        // eslint-disable-next-line n/no-process-exit
        process.exit(1)
        // This line is never reached in production, but helps tests.
        throw new Error('process.exit called')
      }
    }

    if (commandIndex !== undefined && isPnpmResolveScanCommand(command)) {
      const invocation = getPnpmResolveInvocation(
        args,
        commandIndex,
        prefixIndex,
      )
      if (namedInstall) {
        invocation.args[0] = 'add'
      }
      const resolveResult = await scanResolvedPnpmDependencies({
        acceptRisks,
        apiToken,
        ...invocation,
        cwd,
        env,
        realPnpmPath,
        spinner,
        viewAllRisks,
      })
      if (resolveResult.blocked) {
        // eslint-disable-next-line n/no-process-exit
        process.exit(1)
        // This line is never reached in production, but helps tests.
        throw new Error('process.exit called')
      }
      installArgs = resolveResult.installArgs
    }

    debugFn('notice', 'complete: scanning, proceeding with install')
  }

  const suffixArgs = installArgs ?? [...args]

  debugFn('notice', `spawn: ${PNPM} shadow bin ${realPnpmPath}`)

  if (wasSpinning) {
    spinner?.start()
  }

  // Set up stdio with IPC channel.
  const stdio = ensureIpcInStdio(spawnOpts.stdio)
  const spawnPromise = spawn(
    realPnpmPath,
    suffixArgs,
    {
      ...spawnOpts,
      cwd,
      env,
      stdio,
      // On Windows, pnpm is often a .cmd file that requires shell execution.
      // The local spawn helper handles this properly
      // when shell is true.
      shell: constants.WIN32,
    },
    extra,
  )

  const handshake: Record<string, unknown> = {
    [constants.SOCKET_CLI_SHADOW_BIN]: PNPM,
    [constants.SOCKET_CLI_SHADOW_PROGRESS]: true,
    ...ipc,
  }
  delete handshake['SOCKET_CLI_SHADOW_API_PROXY']
  delete handshake[constants.SOCKET_CLI_SHADOW_API_TOKEN]
  spawnPromise.process.send({
    [constants.SOCKET_IPC_HANDSHAKE]: handshake,
  })

  return { spawnPromise }
}
