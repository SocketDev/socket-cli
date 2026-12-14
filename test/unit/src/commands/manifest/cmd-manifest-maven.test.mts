import { describe, expect } from 'vitest'

import constants, {
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
} from '../../../../../src/constants.mts'
import { cmdit, spawnSocketCli } from '../../../../utils.mts'

describe('socket manifest maven', async () => {
  const { binCliPath } = constants

  cmdit(
    ['manifest', 'maven', FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`
        "[beta] Generate a Socket facts file from a Maven \`pom.xml\` project

          Usage
            $ socket manifest maven [options] [CWD=.]

          Options
            --bin               Location of the maven binary to use, default: ./mvnw if present, else mvn on PATH
            --exclude-configs   Skip Maven scopes by comma-separated glob after --include-configs.
            --exclude-paths     Skip paths under --cwd. Use tests at the root or **/tests at any depth. Repeat or use commas. No ! patterns. Other projects may still use excluded JVM or .NET code.
            --ignore-unresolved  Warn and omit unresolved dependencies instead of failing.
            --include-configs   Match Maven scopes by case-sensitive glob, e.g. compile,runtime. Default: all.
            --maven-opts        Additional options to pass on to maven, e.g. \`-P <profile> -s <settings.xml>\`
            --skip-tooling      Skip build tools such as plugins and SDKs.
            --verbose           Print debug messages

          Save Maven dependencies in pom.xml.socket.facts.json (beta).
          Read metadata only. Use --ignore-unresolved to warn on missing dependencies.
          Use --bin ./mvnw for a wrapper or --maven-opts for extra Maven flags.

          Examples

            $ socket manifest maven .
            $ socket manifest maven --bin=./mvnw .
            $ socket manifest maven --maven-opts="-P release" ."
      `)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket manifest maven\`, cwd: <redacted>"
      `)

      expect(code, 'explicit help should exit with code 0').toBe(0)
      expect(stderr, 'banner includes base command').toContain(
        '`socket manifest maven`',
      )
    },
  )

  cmdit(
    ['manifest', 'maven', FLAG_DRY_RUN, FLAG_CONFIG, '{}'],
    'should require args with just dry-run',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket manifest maven\`, cwd: <redacted>"
      `)

      expect(code, 'dry-run should exit with code 0 if input ok').toBe(0)
    },
  )
})
