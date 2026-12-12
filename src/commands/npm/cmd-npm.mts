import { createRequire } from 'node:module'

import { isSeaBuild } from '../../build-target.mts'
import constants, {
  FLAG_DRY_RUN,
  FLAG_HELP,
  FLAG_JSON,
  NPM,
} from '../../constants.mts'
import { commonFlags, outputFlags } from '../../flags.mts'
import { firewallCommand } from '../../sea/firewall.mts'
import { filterFlags } from '../../utils/cmd.mts'
import { logger } from '../../utils/logger.mts'
import { meowOrExit } from '../../utils/meow-with-subcommands.mts'
import { getFlagApiRequirementsOutput } from '../../utils/output-formatting.mts'
import { isSpawnError } from '../../utils/spawn.mts'
import {
  trackSubprocessExit,
  trackSubprocessStart,
} from '../../utils/telemetry/integration.mts'

import type {
  CliCommandConfig,
  CliCommandContext,
} from '../../utils/meow-with-subcommands.mts'
import type { SpawnResult } from '../../utils/spawn.mts'

const require = createRequire(import.meta.url)

type NpmSpawnOutcome = {
  code: number | null
  signal: NodeJS.Signals | null
}

export async function awaitNpmSpawn(
  spawnPromise: SpawnResult,
  startedAt: number,
  trackExit = trackSubprocessExit,
): Promise<NpmSpawnOutcome> {
  try {
    await spawnPromise
  } catch (error) {
    const { exitCode, signalCode } = spawnPromise.process
    const childExit =
      (isSpawnError(error) && typeof exitCode === 'number' && exitCode >= 0) ||
      !!signalCode
    if (!childExit) {
      throw error
    }
  }
  const { exitCode, signalCode } = spawnPromise.process
  const outcome = { code: exitCode, signal: signalCode }
  await trackExit(NPM, startedAt, outcome.code)
  return outcome
}

export const CMD_NAME = NPM

const description = 'Wraps npm with Socket security scanning'

const hidden = false

export const cmdNpm = isSeaBuild()
  ? firewallCommand(CMD_NAME, description, hidden)
  : {
      description,
      hidden,
      run,
    }

async function run(
  argv: string[] | readonly string[],
  importMeta: ImportMeta,
  context: CliCommandContext,
): Promise<void> {
  const { parentName } = { __proto__: null, ...context } as CliCommandContext
  const config: CliCommandConfig = {
    commandName: CMD_NAME,
    description,
    hidden,
    flags: {
      ...commonFlags,
    },
    help: command => `
    Usage
      $ ${command} ...

    API Token Requirements
      ${getFlagApiRequirementsOutput(`${parentName}:${CMD_NAME}`)}

    Note: Everything after "${NPM}" is passed to the ${NPM} command.
          Only the \`${FLAG_DRY_RUN}\` and \`${FLAG_HELP}\` flags are caught here.

    Use \`socket wrapper on\` to alias this command as \`${NPM}\`.

    Examples
      $ ${command}
      $ ${command} install -g cowsay
      $ ${command} exec cowsay
    `,
  }

  const cli = meowOrExit({
    argv,
    config,
    importMeta,
    parentName,
  })

  const dryRun = !!cli.flags['dryRun']

  if (dryRun) {
    logger.log(constants.DRY_RUN_BAILING_NOW)
    return
  }

  const shadowNpmBin = /*@__PURE__*/ require(constants.shadowNpmBinPath)

  process.exitCode = 1

  // Filter Socket flags from argv but keep --json for npm.
  const argsToForward = filterFlags(argv, { ...commonFlags, ...outputFlags }, [
    FLAG_JSON,
  ])

  // Track subprocess start.
  const subprocessStartTime = await trackSubprocessStart(NPM)

  const { spawnPromise } = await shadowNpmBin(argsToForward, {
    stdio: 'inherit',
  })

  // Preserve the child's exit code or signal after telemetry has flushed.
  const { code, signal } = await awaitNpmSpawn(
    spawnPromise,
    subprocessStartTime,
  )
  if (signal) {
    process.kill(process.pid, signal)
  } else if (typeof code === 'number') {
    // eslint-disable-next-line n/no-process-exit
    process.exit(code)
  }
}
