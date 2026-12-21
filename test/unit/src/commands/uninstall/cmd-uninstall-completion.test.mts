import { describe, expect, it } from 'vitest'

import { teardownTabCompletion } from '../../../../../src/commands/uninstall/teardown-tab-completion.mts'
import constants, {
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
} from '../../../../../src/constants.mts'
import { cmdit, spawnSocketCli } from '../../../../utils.mts'

describe('socket uninstall completion', async () => {
  const { binCliPath } = constants

  cmdit(
    ['uninstall', 'completion', FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(
        `
        "Uninstall bash completion for Socket CLI

          Usage
            $ socket uninstall completion [options] [COMMAND_NAME=socket]

          Remove Bash tab completion.
          If you use an alias, pass its name.

          Options
            (none)

          Examples

            $ socket uninstall completion
            $ socket uninstall completion sd"
      `,
      )
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket uninstall completion\`, cwd: <redacted>"
      `)

      expect(code, 'explicit help should exit with code 0').toBe(0)
      expect(stderr, 'banner includes base command').toContain(
        '`socket uninstall completion`',
      )
    },
  )

  cmdit(
    [
      'uninstall',
      'completion',
      FLAG_DRY_RUN,
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should require args with just dry-run',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket uninstall completion\`, cwd: <redacted>"
      `)

      expect(code, 'dry-run should exit with code 0 if input ok').toBe(0)
    },
  )
})

it('reports an invalid completion command before changing shell files', async () => {
  await expect(teardownTabCompletion('two words')).resolves.toEqual({
    ok: false,
    message: 'Use a command name or path like socket or ./sd.',
  })
})
