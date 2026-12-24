import path from 'node:path'
import { fileURLToPath } from 'node:url'

import constants, { YARN } from '../../constants.mts'
import { debugFn } from '../../utils/debug.mts'
import { installYarnLinks } from '../../utils/shadow-links.mts'
import { withoutSocketTokens } from '../../utils/socket-token-env.mts'
import { spawn } from '../../utils/spawn.mts'
import { scanPackagesAndLogAlerts } from '../common.mts'
import { DLX_FLAGS_YARN, parseYarnArgv } from '../pm-argv.mts'
import { ensureIpcInStdio } from '../stdio-ipc.mts'

import type { IpcObject } from '../../constants.mts'
import type {
  SpawnExtra,
  SpawnOptions,
  SpawnResult,
} from '../../utils/spawn.mts'

export type ShadowYarnOptions = SpawnOptions & {
  ipc?: IpcObject | undefined
}

export type ShadowYarnResult = {
  spawnPromise: SpawnResult<string, SpawnExtra | undefined>
}

const DLX_COMMANDS = new Set(['dlx'])

const INSTALL_COMMANDS = new Set([
  'add',
  'install',
  'up',
  'upgrade',
  'upgrade-interactive',
])

export default async function shadowYarnBin(
  args: string[] | readonly string[] = process.argv.slice(2),
  options?: ShadowYarnOptions | undefined,
  extra?: SpawnExtra | undefined,
): Promise<ShadowYarnResult> {
  const opts = { __proto__: null, ...options } as ShadowYarnOptions
  const { env: spawnEnv, ipc, ...spawnOpts } = opts

  let { cwd = process.cwd() } = opts
  if (cwd instanceof URL) {
    cwd = fileURLToPath(cwd)
  }

  const { spinner } = opts
  const wasSpinning = !!spinner?.isSpinning

  spinner?.start()

  // Check for package scanning.
  const parsedArgv = parseYarnArgv(args)
  const { command } = parsedArgv
  const scanResult = await scanPackagesAndLogAlerts({
    acceptRisks:
      !!ipc?.[constants.SOCKET_CLI_SHADOW_ACCEPT_RISKS] ||
      !!constants.ENV.SOCKET_CLI_ACCEPT_RISKS,
    apiToken: ipc?.[constants.SOCKET_CLI_SHADOW_API_TOKEN],
    command,
    cwd: parsedArgv.dir === undefined ? cwd : path.resolve(cwd, parsedArgv.dir),
    dlxCommands: DLX_COMMANDS,
    dlxFlags: DLX_FLAGS_YARN,
    installCommands: INSTALL_COMMANDS,
    managerName: YARN,
    rawArgs: parsedArgv.scanArgs,
    workspace: parsedArgv.workspace,
    spinner,
    viewAllRisks: !!constants.ENV.SOCKET_CLI_VIEW_ALL_RISKS,
  })

  if (scanResult.shouldExit) {
    // eslint-disable-next-line n/no-process-exit
    process.exit(1)
    // This line is never reached in production, but helps tests.
    throw new Error('process.exit called')
  }

  const realYarnPath = await installYarnLinks(constants.shadowBinPath)

  debugFn('notice', `spawn: ${YARN} shadow bin ${realYarnPath}`)

  if (wasSpinning) {
    spinner?.start()
  }

  // Set up stdio with IPC channel.
  const stdio = ensureIpcInStdio(spawnOpts.stdio)

  const spawnPromise = spawn(
    realYarnPath,
    [...args],
    {
      ...spawnOpts,
      cwd,
      env: withoutSocketTokens({
        ...process.env,
        ...spawnEnv,
      }),
      stdio,
      // On Windows, yarn is often a .cmd file that requires shell execution.
      // The local spawn helper handles this properly
      // when shell is true.
      shell: constants.WIN32,
    },
    extra,
  )

  // The real yarn isn't instrumented and runs project code, such as
  // its config hooks and plugins, so it gets no API token.
  const handshake: Record<string, unknown> = {
    [constants.SOCKET_CLI_SHADOW_BIN]: YARN,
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
