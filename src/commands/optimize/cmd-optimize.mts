import path from 'node:path'

import { handleOptimize } from './handle-optimize.mts'
import { isSeaBuild } from '../../build-target.mts'
import { commonFlags, outputFlags } from '../../flags.mts'
import { getOutputKind } from '../../utils/get-output-kind.mts'
import { logger } from '../../utils/logger.mts'
import { meowOrExit } from '../../utils/meow-with-subcommands.mts'
import {
  getFlagApiRequirementsOutput,
  getFlagListOutput,
} from '../../utils/output-formatting.mts'

import type {
  CliCommandConfig,
  CliCommandContext,
} from '../../utils/meow-with-subcommands.mts'

export const CMD_NAME = 'optimize'

const description = 'Optimize dependencies with @socketregistry overrides'

const hidden = false

export const cmdOptimize = {
  description,
  hidden,
  run,
}

async function run(
  argv: string[] | readonly string[],
  importMeta: ImportMeta,
  { parentName }: CliCommandContext,
): Promise<void> {
  const config: CliCommandConfig = {
    commandName: CMD_NAME,
    description,
    hidden,
    flags: {
      ...commonFlags,
      ...outputFlags,
      listOverrides: {
        type: 'boolean',
        default: false,
        description: 'List pnpm override ownership and use',
      },
      pin: {
        type: 'boolean',
        default: false,
        description: isSeaBuild()
          ? 'Use built-in versions (always pinned)'
          : 'Pin overrides to latest version',
      },
      prune: {
        type: 'boolean',
        default: false,
        description: 'Remove unused pnpm overrides added by Socket',
      },
      prod: {
        type: 'boolean',
        default: false,
        description: 'Add overrides for production dependencies only',
      },
    },
    help: (command, config) => `
    Usage
      $ ${command} [options] [CWD=.]

    API Token Requirements
      ${getFlagApiRequirementsOutput(`${parentName}:${CMD_NAME}`)}

    Options
      ${getFlagListOutput(config.flags)}

    Examples
      $ ${command}
      $ ${command} ./path/to/project --pin
  `,
  }

  const cli = meowOrExit({
    argv,
    config,
    importMeta,
    parentName,
  })

  // An old image command must never fall through to dependency changes.
  const removedFlag = ['images', 'image', 'write', 'csv'].find(flag =>
    Object.hasOwn(cli.flags, flag),
  )
  if (removedFlag) {
    process.exitCode = 1
    logger.fail(
      `--${removedFlag} is no longer supported. Socket Optimize updates package overrides.`,
    )
    return
  }

  const dryRun = !!cli.flags['dryRun']

  const { json, markdown, pin, prod } = cli.flags

  let [cwd = '.'] = cli.input
  // Note: path.resolve vs .join:
  // If given path is absolute then cwd should not affect it.
  cwd = path.resolve(process.cwd(), cwd)

  const outputKind = getOutputKind(json, markdown)

  await handleOptimize({
    cwd,
    dryRun,
    prune: Boolean(cli.flags['prune']),
    listOverrides: Boolean(cli.flags['listOverrides']),
    pin: Boolean(pin),
    outputKind,
    prod: Boolean(prod),
  })
}
