#!/usr/bin/env node

import { fileURLToPath, pathToFileURL } from 'node:url'

import meow from 'meow'
import { messageWithCauses, stackWithCauses } from 'pony-cause'

import { isSeaBuild } from './build-target.mts'
import { refreshNativeCompletion } from './commands/install/refresh-native-completion.mts'
import { commandsForBuild, rootAliases } from './commands.mts'
import constants from './constants.mts'
import {
  isNativeCompletionMode,
  nativeCompletionRefreshArg,
} from './paths/completion.mts'
import {
  nativeUpdateCheckArg,
  refreshNativeUpdate,
} from './sea/update-notice.mts'
import { hasCiExitCodePolicy, setCiExitCode } from './utils/ci-exit-code.mts'
import { debugDir, debugFn } from './utils/debug.mts'
import { AuthError, InputError, captureException } from './utils/errors.mts'
import { failMsgWithBadge } from './utils/fail-msg-with-badge.mts'
import { logger } from './utils/logger.mts'
import {
  meowWithSubcommands,
  socketCommandArgs,
} from './utils/meow-with-subcommands.mts'
import { runSelfUpdateCheck } from './utils/self-update.mts'
import { serializeResultJson } from './utils/serialize-result-json.mts'
import {
  finalizeTelemetry,
  setupTelemetryExitHandlers,
  trackCliComplete,
  trackCliError,
  trackCliStart,
} from './utils/telemetry/integration.mts'

const __filename = fileURLToPath(import.meta.url)

// Capture CLI start time at module level for global error handlers.
const cliStartTime = Date.now()

void (async () => {
  if (
    isSeaBuild() &&
    process.argv.length === 3 &&
    process.argv[2] === nativeUpdateCheckArg
  ) {
    await refreshNativeUpdate(
      constants.ENV.INLINED_SOCKET_CLI_VERSION,
      constants.socketAppDataPath,
    )
    return
  }

  if (isSeaBuild() && process.argv[2] === nativeCompletionRefreshArg) {
    const mode = process.argv[3]
    if (isNativeCompletionMode(mode)) {
      await refreshNativeCompletion(mode)
    }
    return
  }

  setupTelemetryExitHandlers()
  // Track CLI start for telemetry.
  await trackCliStart(process.argv)

  await runSelfUpdateCheck()

  const argv = process.argv.slice(2)
  const subcommands = commandsForBuild()
  try {
    await meowWithSubcommands(
      {
        name: constants.SOCKET_CLI_BIN_NAME,
        argv,
        importMeta: { url: `${pathToFileURL(__filename)}` } as ImportMeta,
        subcommands,
      },
      { aliases: rootAliases },
    )

    if (constants.abortSignal.aborted && hasCiExitCodePolicy()) {
      setCiExitCode('interrupted')
    }

    // Track successful CLI completion.
    await trackCliComplete(process.argv, cliStartTime, process.exitCode)
  } catch (e) {
    setCiExitCode(
      e instanceof InputError
        ? 'usage'
        : constants.abortSignal.aborted
          ? 'interrupted'
          : 'infrastructure',
    )

    // Track CLI error for telemetry.
    await trackCliError(process.argv, cliStartTime, e, process.exitCode)
    debugFn('error', 'CLI uncaught error')
    debugDir('error', e)

    let errorBody: string | undefined
    let errorTitle: string
    let errorMessage = ''
    if (e instanceof AuthError) {
      errorTitle = 'Authentication error'
      errorMessage = e.message
    } else if (e instanceof InputError) {
      errorTitle = 'Invalid input'
      errorMessage = e.message
      errorBody = e.body
    } else if (e instanceof Error) {
      errorTitle = 'Unexpected error'
      errorMessage = messageWithCauses(e)
      errorBody = stackWithCauses(e)
    } else {
      errorTitle = 'Unexpected error with no details'
    }

    // Try to parse the flags, find out if --json is set.
    const isJson = (() => {
      const cli = meow({
        argv: socketCommandArgs(subcommands, argv),
        // Prevent meow from potentially exiting early.
        autoHelp: false,
        autoVersion: false,
        flags: {},
        importMeta: { url: `${pathToFileURL(__filename)}` } as ImportMeta,
      })
      return !!cli.flags['json']
    })()

    if (isJson) {
      logger.log(
        serializeResultJson({
          ok: false,
          message: errorTitle,
          cause: errorMessage,
        }),
      )
    } else {
      // Add 2 newlines in stderr to bump below any spinner.
      logger.error('\n')
      logger.fail(failMsgWithBadge(errorTitle, errorMessage))
      if (errorBody) {
        debugDir('inspect', { errorBody })
      }
    }

    await captureException(e)
  }
})().catch(async err => {
  // Fatal error in main async function.
  console.error('Fatal error:', err)

  // Track CLI error for fatal exceptions.
  await trackCliError(process.argv, cliStartTime, err, 1)

  // Finalize telemetry before fatal exit.
  await finalizeTelemetry()

  // eslint-disable-next-line n/no-process-exit
  process.exit(1)
})

// Handle uncaught exceptions.
process.on('uncaughtException', async err => {
  console.error('Uncaught exception:', err)

  // Track CLI error for uncaught exception.
  await trackCliError(process.argv, cliStartTime, err, 1)

  // Finalize telemetry before exit.
  await finalizeTelemetry()

  // eslint-disable-next-line n/no-process-exit
  process.exit(1)
})

// Handle unhandled promise rejections.
process.on('unhandledRejection', async (reason, promise) => {
  console.error('Unhandled rejection at:', promise, 'reason:', reason)

  // Track CLI error for unhandled rejection.
  const error = reason instanceof Error ? reason : new Error(String(reason))
  await trackCliError(process.argv, cliStartTime, error, 1)

  // Finalize telemetry before exit.
  await finalizeTelemetry()

  // eslint-disable-next-line n/no-process-exit
  process.exit(1)
})
