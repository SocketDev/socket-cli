import path from 'node:path'

import { handleOptimize } from './handle-optimize.mts'
import { isSeaBuild } from '../../build-target.mts'
import { commonFlags, outputFlags } from '../../flags.mts'
import { errorMessage } from '../../utils/errors.mts'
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

const description = 'Optimize dependencies or shrink PNG and SVG files'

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
      images: {
        type: 'boolean',
        description: 'Preview PNG and SVG savings in a file or folder',
      },
      write: {
        type: 'boolean',
        description: 'Write smaller images after checking every pixel',
      },
      csv: {
        type: 'string',
        description: 'Save the image report to a new .csv file',
      },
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
      $ ${command} --images [path] [--write] [--csv report.csv]

    API Token Requirements (dependencies only)
      ${getFlagApiRequirementsOutput(`${parentName}:${CMD_NAME}`)}

    Options
      ${getFlagListOutput(config.flags)}

    Examples
      $ ${command}
      $ ${command} ./path/to/project --pin
      $ ${command} --images ./assets
      $ ${command} --images logo.png --write --csv report.csv
  `,
  }

  const cli = meowOrExit({
    argv,
    config,
    importMeta,
    parentName,
  })

  const dryRun = !!cli.flags['dryRun']

  const { json, markdown, pin, prod } = cli.flags

  let [cwd = '.'] = cli.input
  // Note: path.resolve vs .join:
  // If given path is absolute then cwd should not affect it.
  cwd = path.resolve(process.cwd(), cwd)

  const outputKind = getOutputKind(json, markdown)

  const { csv, images, listOverrides, prune, write } = cli.flags
  if (images || write || csv !== undefined) {
    try {
      if (!images) {
        throw new Error('Use --images with --write or --csv.')
      }
      if (pin || prod || prune || listOverrides || cli.input.length > 1) {
        throw new Error(
          'Use --images with one file or folder and no dependency flags.',
        )
      }
      if (write && cli.input.length !== 1) {
        throw new Error(
          'Choose a file or folder to write. Use . for the current folder.',
        )
      }
      if (dryRun && write) {
        throw new Error('Choose either --dry-run or --write.')
      }
      if (
        csv !== undefined &&
        (typeof csv !== 'string' || !/\.csv$/iu.test(csv))
      ) {
        throw new Error('Use --csv with a new .csv file path.')
      }
      const { runImageCommand } = await import('./images/command.mts')
      await runImageCommand(
        cwd,
        Boolean(write),
        csv,
        outputKind,
        cli.flags['spinner'] !== false,
        dryRun,
      )
    } catch (error) {
      process.exitCode = 1
      logger.fail(errorMessage(error))
    }
    return
  }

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
