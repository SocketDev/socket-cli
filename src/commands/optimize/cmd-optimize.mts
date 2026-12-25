import path from 'node:path'

import { handleOptimize } from './handle-optimize.mts'
import { isSeaBuild } from '../../build-target.mts'
import { commonFlags, outputFlags } from '../../flags.mts'
import { failCommand } from '../../utils/fail-command.mts'
import { getOutputKind } from '../../utils/get-output-kind.mts'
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
  const native = isSeaBuild()
  const config: CliCommandConfig = {
    commandName: CMD_NAME,
    description,
    hidden,
    flags: {
      ...commonFlags,
      ...outputFlags,
      list: {
        aliases: native ? [] : ['listOverrides'],
        type: 'boolean',
        default: false,
        description: 'Show who added each pnpm override and if it is in use',
      },
      pin: {
        type: 'boolean',
        default: false,
        description: native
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

  // Unknown flags are allowed. A read-only request must never apply changes.
  if (native && Object.hasOwn(cli.flags, 'listOverrides')) {
    failCommand('Use --list instead of --list-overrides.')
    return
  }

  // An old image command must never fall through to dependency changes.
  const removedFlag = ['images', 'image', 'write', 'csv'].find(flag =>
    Object.hasOwn(cli.flags, flag),
  )
  if (removedFlag) {
    failCommand(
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
    listOverrides: Boolean(cli.flags['list']),
    pin: Boolean(pin),
    outputKind,
    prod: Boolean(prod),
  })
}
