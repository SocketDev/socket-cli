import { describe, expect } from 'vitest'

import constants, {
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
} from '../../../../../src/constants.mts'
import { cmdit, spawnSocketCli, testPath } from '../../../../utils.mts'

describe('socket manifest dynamic-sbom-inference', async () => {
  const { binCliPath } = constants

  cmdit(
    ['manifest', 'dynamic-sbom-inference', FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
        cwd: testPath,
      })
      expect(stdout).toMatchInlineSnapshot(`
        "Build a Socket facts SBOM for each .NET, Gradle, Maven and sbt root

          Usage
            $ socket manifest dynamic-sbom-inference [options] [CWD=.]

          Recursively walks CWD, discovers independent gradle, sbt, and maven build
          roots, and generates a Socket facts SBOM for each
          (pom.xml.socket.facts.json, gradle.socket.facts.json, or
          sbt.socket.facts.json, so builds sharing a directory never overwrite each
          other),
          skipping build roots whose build file a parent build already reports for
          one of its subprojects. Unlike \`socket manifest auto\`, this looks beyond
          CWD itself.

          Options
            --build-timeout     Set a time limit per build root (90s, 10m or 1h). Use 0 for no limit. Default: 600s, or 1200s for reach with reachability.build set to "compile".
            --continue-on-resolution-errors  Skip failed builds and builds they block. Coana and CLI errors still stop the run.
            --exclude-paths     Skip paths under --cwd. Use tests at the root or **/tests at any depth. Repeat or use commas. No ! patterns. Other projects may still use excluded JVM or .NET code.
            --ignore-unresolved  Warn and omit unresolved dependencies. Overrides each build\\u2019s socket.json.
            --json              Output as JSON
            --markdown          Output as Markdown
            --skip-tooling      Skip build tools such as plugins and SDKs. Overrides socket.json.
            --verbose           Print debug messages

          Examples

            $ socket manifest dynamic-sbom-inference
            $ socket manifest dynamic-sbom-inference ./monorepo"
      `)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket manifest dynamic-sbom-inference\`, cwd: <redacted>"
      `)

      expect(code, 'explicit help should exit with code 0').toBe(0)
      expect(stderr, 'banner includes base command').toContain(
        '`socket manifest dynamic-sbom-inference`',
      )
    },
  )

  cmdit(
    ['manifest', 'dynamic-sbom-inference', FLAG_DRY_RUN, FLAG_CONFIG, '{}'],
    'should exit with dry-run message before touching disk',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
        cwd: testPath,
      })
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket manifest dynamic-sbom-inference\`, cwd: <redacted>"
      `)

      expect(code, 'dry-run should exit with code 0 if input ok').toBe(0)
    },
  )
})
