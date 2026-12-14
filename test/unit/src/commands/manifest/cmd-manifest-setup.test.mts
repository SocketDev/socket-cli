import { describe, expect } from 'vitest'

import constants, {
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
} from '../../../../../src/constants.mts'
import { cmdit, spawnSocketCli } from '../../../../utils.mts'

describe('socket manifest setup', async () => {
  const { binCliPath } = constants

  cmdit(
    ['manifest', 'setup', FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(
        `
        "Set manifest defaults for this folder

          Usage
            $ socket manifest setup [CWD=.]

          Options
            --default-on-read-error  Use defaults if socket.json cannot be read. This may overwrite the file.
            --dynamic-sbom-inference  Find .NET, Gradle, Maven and sbt builds. Disable --exclude-paths matches and set up a dynamic SBOM for each remaining build.
            --exclude-paths     Disable matching builds and all nested builds. Use legacy at the root or **/legacy at any depth. Repeat or use commas. No ! patterns.

          Pick build tools, set defaults or skip languages in socket.json.
          Flags take priority. Commit the file to share it with your team.

          Examples
            $ socket manifest setup
            $ socket manifest setup ./proj"
      `,
      )
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket manifest setup\`, cwd: <redacted>"
      `)

      expect(code, 'explicit help should exit with code 0').toBe(0)
      expect(stderr, 'banner includes base command').toContain(
        '`socket manifest setup`',
      )
    },
  )

  cmdit(
    ['manifest', 'setup', FLAG_DRY_RUN, FLAG_CONFIG, '{}'],
    'should require args with just dry-run',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket manifest setup\`, cwd: <redacted>"
      `)

      expect(code, 'dry-run should exit with code 0 if input ok').toBe(0)
    },
  )
})
