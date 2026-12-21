import { expect, it, vi } from 'vitest'

import { commandsForBuild, rootAliases } from '../../../../src/commands.mts'
import { DRY_RUN_BAILING_NOW } from '../../../../src/constants.mts'
import { logger } from '../../../../src/utils/logger.mts'
import { meowWithSubcommands } from '../../../../src/utils/meow-with-subcommands.mts'

it.each([
  { command: 'analytics', args: ['org', '30'] },
  { command: 'audit-log', args: ['--org=fixture-org'] },
  { command: 'install completion', args: [] },
  { command: 'manifest auto', args: [] },
  { command: 'manifest conda', args: [] },
  { command: 'package score', args: ['pkg:npm/fixture@1.0.0'] },
  { command: 'package shallow', args: ['pkg:npm/fixture@1.0.0'] },
  { command: 'repository list', args: ['--org=fixture-org'] },
  { command: 'scan list', args: ['--org=fixture-org'] },
  { command: 'scan view', args: ['fixture-scan', '--org=fixture-org'] },
  { command: 'uninstall completion', args: [] },
])(
  'validates and stops $command in dry-run mode',
  async ({ args, command }) => {
    const exitCode = process.exitCode
    process.exitCode = 0
    const log = vi.spyOn(logger, 'log').mockReturnValue(logger)
    try {
      await meowWithSubcommands(
        {
          name: 'socket',
          argv: [...command.split(' '), ...args, '--dry-run'],
          importMeta: import.meta,
          subcommands: commandsForBuild(),
        },
        { aliases: rootAliases },
      )

      expect(log).toHaveBeenCalledWith(DRY_RUN_BAILING_NOW)
      expect(process.exitCode).toBe(0)
    } finally {
      log.mockRestore()
      process.exitCode = exitCode
    }
  },
)
