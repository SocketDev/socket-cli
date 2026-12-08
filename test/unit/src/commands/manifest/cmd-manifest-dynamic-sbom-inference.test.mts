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
        "Recursively discover .NET, Gradle, Maven, and sbt build roots and generate a Socket facts SBOM for each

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
            --build-timeout     Set the timeout for each build root's build tool runs, taken together, as a whole number of seconds (e.g. 1800), optionally followed by s, m or h. A root that runs past it fails, and 0 means no timeout. Defaults to 600, or 1200 on a reachability scan of a root whose socket.json sets reachability.build to "compile".
            --continue-on-resolution-errors  Leave out a build root whose own build fails, and the build roots it holds back, instead of failing the run. Other build roots, including builds of their own beneath it, are still built. A failure of Coana or the CLI still fails the run.
            --exclude-paths     List of glob patterns to exclude from manifest/facts generation. Patterns are anchored micromatch globs matched relative to CWD (\`--cwd\` if set): \`tests\` matches only \`<cwd>/tests\`; use \`**/tests\` to match at any depth. Negation patterns (\`!path\`) are not supported. Accepts a comma-separated value or multiple flags. An excluded JVM build module or .NET project is not analysed as a project of its own, but where a project that is not excluded depends on it, its code is analysed as part of that project. A build module or project outside CWD cannot be excluded.
            --ignore-unresolved  Warn on unresolved dependencies instead of failing the run (unresolved deps are not emitted to the facts files); overrides each build's socket.json setting
            --json              Output as JSON
            --markdown          Output as Markdown
            --skip-tooling      Leave out the build's own tooling, such as build plugins or SDKs, which is otherwise resolved and reported as development dependencies; overrides each build's socket.json setting. Tooling that cannot be resolved counts as an unresolved dependency.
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
