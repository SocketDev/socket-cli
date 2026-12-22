import { fileURLToPath } from 'node:url'

import { ensureIpcInStdio } from './stdio-ipc.mts'
import constants, {
  CONFIG_KEY_API_PROXY,
  FLAG_LOGLEVEL,
  NODE_MODULES,
  NPM,
  NPX,
} from '../constants.mts'
import {
  isNpmAuditFlag,
  isNpmLoglevelFlag,
  isNpmProgressFlag,
} from '../utils/agent.mts'
import { cmdFlagsToString, isNpmLockfileScanCommand } from '../utils/cmd.mts'
import { getConfigValueOrUndef } from '../utils/config.mts'
import { isDebug } from '../utils/debug.mts'
import { findUp } from '../utils/fs.mts'
import { parseNpmCliArgs } from '../utils/npm-paths.mts'
import { getOwn } from '../utils/objects.mts'
import { getDefaultApiToken, resolveDefaultApiToken } from '../utils/sdk.mts'
import { installNpmLinks, installNpxLinks } from '../utils/shadow-links.mts'
import { withoutSocketTokens } from '../utils/socket-token-env.mts'
import { spawn } from '../utils/spawn.mts'

import type { IpcObject } from '../constants.mts'
import type { SpawnExtra, SpawnOptions, SpawnResult } from '../utils/spawn.mts'

export type ShadowBinOptions = SpawnOptions & {
  ipc?: IpcObject | undefined
}

export type ShadowBinResult = {
  spawnPromise: SpawnResult<string, SpawnExtra | undefined>
}

/**
 * Build the '--node-options=<value>' argument passed to npm so its lifecycle
 * scripts run with our Node permission flags.
 *
 * npm assigns this value to NODE_OPTIONS for the scripts it runs, REPLACING any
 * inherited NODE_OPTIONS. To avoid clobbering the user's configuration we merge,
 * in order, the caller's effective NODE_OPTIONS and any
 * '--node-options=<value>' npm argument ahead of our permission flags (issue
 * #1036).
 *
 * The value is intentionally NOT wrapped in quotes. shadowNpmBase spawns npm
 * without a shell, so any quotes would be passed literally to npm and become
 * part of the NODE_OPTIONS value. Consumers that re-tokenize NODE_OPTIONS on
 * whitespace (e.g. Next.js) then strip the leading quote off '--permission',
 * dropping it while keeping the '--allow-*' flags, which crashes Node >= 24
 * with ERR_MISSING_OPTION (issue #1160).
 */
export function buildNpmNodeOptionsArg(
  envNodeOptions: string | undefined,
  cliNodeOptions: string | undefined,
  permArgs: string[] | readonly string[],
): string {
  const value = [envNodeOptions, cliNodeOptions, cmdFlagsToString(permArgs)]
    .filter(Boolean)
    .join(' ')
  return `--node-options=${value}`
}

export default async function shadowNpmBase(
  binName: typeof NPM | typeof NPX,
  args: string[] | readonly string[] = process.argv.slice(2),
  options?: ShadowBinOptions | undefined,
  extra?: SpawnExtra | undefined,
): Promise<ShadowBinResult> {
  const {
    env: spawnEnv,
    ipc,
    ...spawnOpts
  } = { __proto__: null, ...options } as ShadowBinOptions

  let cwd = getOwn(spawnOpts, 'cwd') ?? process.cwd()
  if (cwd instanceof URL) {
    cwd = fileURLToPath(cwd)
  }

  const isShadowNpm = binName === NPM
  const terminatorPos = args.indexOf('--')
  const rawBinArgs = terminatorPos === -1 ? args : args.slice(0, terminatorPos)
  const npmArgs = isShadowNpm ? parseNpmCliArgs(args) : undefined
  const progressArg = rawBinArgs.findLast(isNpmProgressFlag) !== '--no-progress'
  const otherArgs = terminatorPos === -1 ? [] : args.slice(terminatorPos)
  const permArgs =
    isShadowNpm && constants.SUPPORTS_NODE_PERMISSION_FLAG
      ? [
          '--permission',
          '--allow-child-process',
          // '--allow-addons',
          // '--allow-wasi',
          // Allow all reads because npm walks up directories looking for config
          // and package.json files.
          '--allow-fs-read=*',
          `--allow-fs-write=${cwd}/*`,
          `--allow-fs-write=${constants.npmGlobalPrefix}/*`,
          `--allow-fs-write=${constants.npmCachePath}/*`,
        ]
      : []

  const useAudit = rawBinArgs.includes('--audit')
  const useDebug = isDebug('stdio')
  const binArgs = rawBinArgs.filter(
    a => !isNpmAuditFlag(a) && !isNpmProgressFlag(a),
  )
  const isSilent = !useDebug && !binArgs.some(isNpmLoglevelFlag)
  // The default value of loglevel is "notice". We default to "error" which is
  // two levels quieter.
  const logLevelArgs = isSilent ? [FLAG_LOGLEVEL, 'error'] : []
  const noAuditArgs =
    useAudit || !(await findUp(NODE_MODULES, { cwd, onlyDirectories: true }))
      ? []
      : ['--no-audit']
  const needsSocketApiToken =
    binName === NPX
      ? rawBinArgs.length > 0 &&
        !rawBinArgs.some(arg =>
          ['--help', '-h', '--version', '-v'].includes(arg),
        )
      : isNpmLockfileScanCommand(npmArgs?.command ?? '')
  const shadowApiToken = needsSocketApiToken
    ? await resolveDefaultApiToken()
    : getDefaultApiToken()

  const stdio = ensureIpcInStdio(getOwn(spawnOpts, 'stdio'))

  const realBinPath = isShadowNpm
    ? await installNpmLinks(constants.shadowBinPath)
    : await installNpxLinks(constants.shadowBinPath)

  const env = { ...process.env, ...constants.processEnv, ...spawnEnv }
  const nodeOptionsFlag = buildNpmNodeOptionsArg(
    env['NODE_OPTIONS'],
    npmArgs?.nodeOptions,
    permArgs,
  )
  const spawnPromise = spawn(
    constants.execPath,
    [
      ...constants.nodeNoWarningsFlags,
      ...constants.nodeDebugFlags,
      ...constants.nodeHardenFlags,
      ...constants.nodeMemoryFlags,
      ...(constants.ENV.INLINED_SOCKET_CLI_SENTRY_BUILD
        ? ['--require', constants.instrumentWithSentryPath]
        : []),
      '--require',
      constants.shadowNpmInjectPath,
      realBinPath,
      ...noAuditArgs,
      // npx stops parsing at the package name. Set a default before it and
      // leave the rest of its arguments for npx and the package to parse.
      ...(isShadowNpm ? [] : [nodeOptionsFlag]),
      '--no-fund',
      // Add '--no-progress' to fix input being swallowed by the npm spinner.
      '--no-progress',
      // Add '--loglevel=error' if a loglevel flag is not provided and the
      // SOCKET_CLI_DEBUG environment variable is not truthy.
      ...logLevelArgs,
      ...binArgs,
      // npm keeps the last value before the terminator. Always supply the
      // merged value, even when empty, to override the project's .npmrc.
      ...(isShadowNpm ? [nodeOptionsFlag] : []),
      ...otherArgs,
    ],
    {
      ...spawnOpts,
      // npm's lifecycle scripts inherit this env. The injected scanner gets
      // the token over IPC.
      env: withoutSocketTokens(env),
      stdio,
    },
    extra,
  )

  spawnPromise.process.send({
    [constants.SOCKET_IPC_HANDSHAKE]: {
      // A proxy configured only through SOCKET_CLI_CONFIG follows the
      // scanner over IPC, so scripts never get its URL or credentials.
      SOCKET_CLI_SHADOW_API_PROXY: getConfigValueOrUndef(CONFIG_KEY_API_PROXY),
      [constants.SOCKET_CLI_SHADOW_API_TOKEN]: shadowApiToken,
      [constants.SOCKET_CLI_SHADOW_BIN]: binName,
      [constants.SOCKET_CLI_SHADOW_PROGRESS]: progressArg,
      ...ipc,
    },
  })

  return { spawnPromise }
}
