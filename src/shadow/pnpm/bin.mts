import { fileURLToPath } from 'node:url'

import constants, { FLAG_DRY_RUN, PNPM } from '../../constants.mts'
import { cmdFlagsToString, isAddCommand } from '../../utils/cmd.mts'
import { debugFn } from '../../utils/debug.mts'
import { installPnpmLinks } from '../../utils/shadow-links.mts'
import { withoutSocketTokens } from '../../utils/socket-token-env.mts'
import { spawn } from '../../utils/spawn.mts'
import { scanPackagesAndLogAlerts } from '../common.mts'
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
import type { DlxFlags } from '../common.mts'

export type ShadowPnpmOptions = SpawnOptions & {
  ipc?: IpcObject | undefined
}

export type ShadowPnpmResult = {
  spawnPromise: SpawnResult<string, SpawnExtra | undefined>
}

const DLX_COMMANDS = new Set(['dlx'])

// pnpm 10's dlx and global options that take a value. pnpm stops parsing
// options at the first positional after `dlx`.
const DLX_FLAGS: DlxFlags = {
  package: new Set(['--package']),
  withValue: new Set([
    '--allow-build',
    '--changed-files-ignore-pattern',
    '--cpu',
    '--dir',
    '--filter',
    '--filter-prod',
    '--libc',
    '--loglevel',
    '--os',
    '--prefix',
    '--reporter',
    '--test-pattern',
    '--use-node-version',
    '--workspace-packages',
    '-C',
    '-F',
  ]),
}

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

  const terminatorPos = args.indexOf('--')
  const rawPnpmArgs = terminatorPos === -1 ? args : args.slice(0, terminatorPos)

  const { spinner } = opts
  const wasSpinning = !!spinner?.isSpinning

  // Check if this is a command that needs security scanning.
  const command = rawPnpmArgs[0]
  const isDlxCommand = command && DLX_COMMANDS.has(command)
  const isInstallCommand = command && INSTALL_COMMANDS.has(command)
  const needsScanning = isDlxCommand || isInstallCommand

  spinner?.start()

  const realPnpmPath = await installPnpmLinks(constants.shadowBinPath)
  const otherArgs = terminatorPos === -1 ? [] : args.slice(terminatorPos)
  let installArgs: string[] | undefined

  if (needsScanning && !rawPnpmArgs.includes(FLAG_DRY_RUN)) {
    const acceptRisks =
      !!ipc?.[constants.SOCKET_CLI_SHADOW_ACCEPT_RISKS] ||
      !!constants.ENV.SOCKET_CLI_ACCEPT_RISKS
    const apiToken = ipc?.[constants.SOCKET_CLI_SHADOW_API_TOKEN]
    const viewAllRisks = !!constants.ENV.SOCKET_CLI_VIEW_ALL_RISKS

    // Handle add and dlx commands with shared utility.
    if (isDlxCommand || isAddCommand(command)) {
      const scanResult = await scanPackagesAndLogAlerts({
        acceptRisks,
        apiToken,
        command,
        cwd,
        dlxCommands: DLX_COMMANDS,
        dlxFlags: DLX_FLAGS,
        installCommands: INSTALL_COMMANDS,
        managerName: PNPM,
        rawArgs: rawPnpmArgs,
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

    if (isPnpmResolveScanCommand(command)) {
      const resolveResult = await scanResolvedPnpmDependencies({
        acceptRisks,
        apiToken,
        args: rawPnpmArgs,
        cwd,
        env: withoutSocketTokens({ ...process.env, ...spawnEnv }),
        realPnpmPath,
        spinner,
        terminatorArgs: otherArgs,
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

  const suffixArgs = installArgs ?? [...rawPnpmArgs, ...otherArgs]

  debugFn(
    'notice',
    `spawn: ${PNPM} shadow bin ${realPnpmPath} ${cmdFlagsToString(suffixArgs)}`,
  )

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
      env: withoutSocketTokens({
        ...process.env,
        ...spawnEnv,
      }),
      stdio,
      // On Windows, pnpm is often a .cmd file that requires shell execution.
      // The local spawn helper handles this properly
      // when shell is true.
      shell: constants.WIN32,
    },
    extra,
  )

  // The real pnpm isn't instrumented and runs project code, such as
  // its config hooks and plugins, so it gets no API token.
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
