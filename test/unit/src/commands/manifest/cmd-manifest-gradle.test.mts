import { describe, expect } from 'vitest'

import constants, {
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
} from '../../../../../src/constants.mts'
import { cmdit, spawnSocketCli } from '../../../../utils.mts'

describe('socket manifest gradle', async () => {
  const { binCliPath } = constants

  cmdit(
    ['manifest', 'gradle', FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(
        `
        "[beta] Build Gradle facts or use --pom for pom.xml

          Usage
            $ socket manifest gradle [options] [CWD=.]

          Options
            --bin               Gradle path. Defaults to ./gradlew, then gradle on PATH.
            --exclude-configs   Facts only. Skip Gradle configs by comma-separated glob after --include-configs.
            --exclude-paths     Skip paths under --cwd. Use tests at the root or **/tests at any depth. Repeat or use commas. No ! patterns. Other projects may still use excluded JVM or .NET code.
            --facts             Write the resolved graph to gradle.socket.facts.json (default).
            --gradle-opts       Additional options to pass on to ./gradlew, see \`./gradlew --help\`
            --ignore-unresolved  Facts only. Warn and omit unresolved dependencies instead of failing.
            --include-configs   Facts only. Match Gradle configs with case-sensitive globs like *CompileClasspath,*RuntimeClasspath. Default: all resolvable configs.
            --pom               Write pom.xml files instead of Gradle facts.
            --skip-tooling      When generating facts: Skip build tools such as plugins and SDKs.
            --verbose           Print debug messages

          Save Gradle dependencies in gradle.socket.facts.json (beta).
          Use the local gradlew and build settings when available.
          Missing dependencies stop the build unless you use --ignore-unresolved.
          Use --pom for one pom.xml per task. Some Gradle features may be lost.

          Examples

            $ socket manifest gradle .
            $ socket manifest gradle --pom .
            $ socket manifest gradle --bin=../gradlew ."
      `,
      )
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket manifest gradle\`, cwd: <redacted>"
      `)

      expect(code, 'explicit help should exit with code 0').toBe(0)
      expect(stderr, 'banner includes base command').toContain(
        '`socket manifest gradle`',
      )
    },
  )

  cmdit(
    ['manifest', 'gradle', FLAG_DRY_RUN, FLAG_CONFIG, '{}'],
    'should require args with just dry-run',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket manifest gradle\`, cwd: <redacted>"
      `)

      expect(code, 'dry-run should exit with code 0 if input ok').toBe(0)
    },
  )

  cmdit(
    ['manifest', 'gradle', '--facts', FLAG_DRY_RUN, FLAG_CONFIG, '{}'],
    'should accept --facts with dry-run',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket manifest gradle\`, cwd: <redacted>"
      `)

      expect(code, '--facts --dry-run should exit with code 0').toBe(0)
    },
  )

  cmdit(
    [
      'manifest',
      'gradle',
      '--dynamic-sbom-inference-skip-tooling',
      'subproject',
      FLAG_DRY_RUN,
      FLAG_CONFIG,
      '{}',
    ],
    'should reject the scan spelling of --skip-tooling before it takes the directory',
    async cmd => {
      const { code, stderr } = await spawnSocketCli(binCliPath, cmd)
      expect(stderr).toContain(
        '`socket manifest gradle` takes --skip-tooling in place of --dynamic-sbom-inference-skip-tooling.',
      )
      expect(code).not.toBe(0)
    },
  )
})
