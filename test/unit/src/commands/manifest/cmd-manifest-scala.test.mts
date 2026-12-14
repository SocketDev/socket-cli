import { describe, expect } from 'vitest'

import constants, {
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
} from '../../../../../src/constants.mts'
import { cmdit, spawnSocketCli } from '../../../../utils.mts'

describe('socket manifest scala', async () => {
  const { binCliPath } = constants

  cmdit(
    ['manifest', 'scala', FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(
        `
        "[beta] Build Scala facts from build.sbt or use --pom for pom.xml

          Usage
            $ socket manifest scala [options] [CWD=.]

          Options
            --bin               Location of sbt binary to use
            --exclude-configs   Facts only. Skip sbt configs by comma-separated glob after --include-configs.
            --exclude-paths     Skip paths under --cwd. Use tests at the root or **/tests at any depth. Repeat or use commas. No ! patterns. Other projects may still use excluded JVM or .NET code.
            --facts             Write the resolved graph to sbt.socket.facts.json (default).
            --ignore-unresolved  Facts only. Warn and omit unresolved dependencies instead of failing.
            --include-configs   Facts only. Match sbt configs by case-sensitive glob. Default: compile,optional,provided,runtime,test.
            --out               With --pom, set the pom.xml path. Facts always go in the project root.
            --pom               Write pom.xml files instead of sbt facts.
            --sbt-opts          Additional options to pass on to sbt, as per \`sbt --help\`
            --skip-tooling      When generating facts: Skip build tools such as plugins and SDKs.
            --stdout            With --pom, print pom.xml instead of writing to --out.
            --verbose           Print debug messages

          Save sbt dependencies in sbt.socket.facts.json (beta).
          Read metadata only. Missing dependencies stop the build unless you
          use --ignore-unresolved. Use --bin to pick sbt.
          With --pom, sbt makePom writes one target per run. Use --out to
          avoid replacing pom.xml at the project root. The POM may omit
          excludeAll(), dependencyOverrides, force() and relativePath.
          For Gradle builds, use socket manifest gradle.

          Examples

            $ socket manifest scala
            $ socket manifest scala --pom .
            $ socket manifest scala ./proj --bin=/usr/bin/sbt --file=boot.sbt"
      `,
      )
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket manifest scala\`, cwd: <redacted>"
      `)

      expect(code, 'explicit help should exit with code 0').toBe(0)
      expect(stderr, 'banner includes base command').toContain(
        '`socket manifest scala`',
      )
    },
  )

  cmdit(
    ['manifest', 'scala', FLAG_DRY_RUN, FLAG_CONFIG, '{}'],
    'should require args with just dry-run',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket manifest scala\`, cwd: <redacted>"
      `)

      expect(code, 'dry-run should exit with code 0 if input ok').toBe(0)
    },
  )

  cmdit(
    ['manifest', 'scala', '--facts', FLAG_DRY_RUN, FLAG_CONFIG, '{}'],
    'should accept --facts with dry-run',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket manifest scala\`, cwd: <redacted>"
      `)

      expect(code, '--facts --dry-run should exit with code 0').toBe(0)
    },
  )

  cmdit(
    [
      'manifest',
      'scala',
      '--facts',
      '--out',
      'pom.xml',
      FLAG_DRY_RUN,
      FLAG_CONFIG,
      '{}',
    ],
    'should reject --out when generating Socket facts',
    async cmd => {
      const { code, stderr } = await spawnSocketCli(binCliPath, cmd)
      expect(stderr, 'rejects --out in facts mode').toContain(
        'The `--out` and `--stdout` options only apply with `--pom`',
      )
      expect(code, '--facts --out should exit with usage error code 2').toBe(2)
    },
  )
})
