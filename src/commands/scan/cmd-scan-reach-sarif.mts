import { promises as fs } from 'node:fs'
import path from 'node:path'

import {
  DOT_SOCKET_DOT_FACTS_JSON,
  DRY_RUN_BAILING_NOW,
} from '../../constants.mts'
import { commonFlags } from '../../flags.mts'
import { InputError, errorMessage } from '../../utils/errors.mts'
import { logger } from '../../utils/logger.mts'
import { meowOrExit } from '../../utils/meow-with-subcommands.mts'
import { getFlagListOutput } from '../../utils/output-formatting.mts'

import type { CliSubcommand } from '../../utils/meow-with-subcommands.mts'

const description = 'Export reachability facts as SARIF'

export const cmdScanReachSarif: CliSubcommand = {
  description,
  async run(argv, importMeta, { parentName }) {
    const cli = meowOrExit({
      argv,
      importMeta,
      parentName,
      config: {
        commandName: 'reach-sarif',
        description,
        hidden: false,
        flags: {
          ...commonFlags,
          file: {
            type: 'string',
            description: 'Write the report to a new file (default: stdout)',
          },
          sarifGrouping: {
            type: 'string',
            default: 'instance',
            description: 'Group by instance (default) or alert',
          },
          sarifReachability: {
            type: 'string',
            default: 'all',
            description:
              'Select all, reachable, potentially, or reachable-or-potentially',
          },
        },
        help: (command, config) => `
    Usage
      $ ${command} [FACTS_FILE] [options]

    Read a local reachability report (default: .socket.facts.json).

    Options
      ${getFlagListOutput(config.flags)}`,
      },
    })
    const { file, sarifGrouping, sarifReachability } = cli.flags
    if (cli.input.length > 1) {
      throw new InputError('Specify at most one reachability facts file.')
    }
    if (sarifGrouping !== 'alert' && sarifGrouping !== 'instance') {
      throw new InputError('--sarif-grouping must be instance or alert.')
    }
    if (
      sarifReachability !== 'all' &&
      sarifReachability !== 'reachable' &&
      sarifReachability !== 'potentially' &&
      sarifReachability !== 'reachable-or-potentially'
    ) {
      throw new InputError(
        '--sarif-reachability must be all, reachable, potentially, or reachable-or-potentially.',
      )
    }
    if (cli.flags['dryRun']) {
      logger.log(DRY_RUN_BAILING_NOW)
      return
    }
    const filename = cli.input[0] ?? DOT_SOCKET_DOT_FACTS_JSON
    let data: unknown
    try {
      data = JSON.parse(await fs.readFile(filename, 'utf8'))
    } catch (error) {
      throw new InputError(
        `Could not read reachability facts from ${filename}: ${errorMessage(error)}`,
      )
    }
    const { createReachabilitySarif } = await import('./reach-sarif.mts')
    const report = createReachabilitySarif(
      data,
      sarifGrouping,
      sarifReachability,
    )
    const json = JSON.stringify(report, null, 2)
    if (typeof file === 'string' && file && file !== '-') {
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(file, `${json}\n`, { flag: 'wx', mode: 0o600 })
    } else {
      logger.log(json)
    }
  },
}
