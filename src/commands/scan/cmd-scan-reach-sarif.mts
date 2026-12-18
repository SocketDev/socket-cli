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
    const retry =
      'Run `socket scan reach` to make a new facts file, then try again.'
    let contents: string
    try {
      contents = await fs.readFile(filename, 'utf8')
    } catch (error) {
      const code =
        error instanceof Error && 'code' in error ? error.code : undefined
      let reason = `Check that the file can be read. ${errorMessage(error)}`
      if (code === 'ENOENT') {
        reason =
          'Check the file path, or make a new file with `socket scan reach`.'
      } else if (code === 'EISDIR') {
        reason = 'This path is a folder. Give the path to the facts file.'
      }
      throw new InputError(
        `Could not read reachability facts from ${filename}. ${reason}`,
      )
    }
    let data: unknown
    try {
      data = JSON.parse(contents)
    } catch {
      throw new InputError(
        `Invalid JSON in reachability facts file ${filename}. ${retry}`,
      )
    }
    const { createReachabilitySarif } = await import('./reach-sarif.mts')
    let report: ReturnType<typeof createReachabilitySarif>
    try {
      report = createReachabilitySarif(data, sarifGrouping, sarifReachability)
    } catch (error) {
      if (!(error instanceof InputError)) {
        throw error
      }
      throw new InputError(
        `Could not use ${filename}. ${error.message} ${retry}`,
      )
    }
    const json = JSON.stringify(report, null, 2)
    if (typeof file === 'string' && file && file !== '-') {
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(file, `${json}\n`, { flag: 'wx', mode: 0o600 })
    } else {
      logger.log(json)
    }
  },
}
