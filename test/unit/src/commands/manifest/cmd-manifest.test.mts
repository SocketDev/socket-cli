import { describe, expect } from 'vitest'

import constants, {
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
} from '../../../../../src/constants.mts'
import { cmdit, spawnSocketCli } from '../../../../utils.mts'

describe('socket manifest', async () => {
  const { binCliPath } = constants

  cmdit(
    ['manifest', FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(
        `
        "Generate a dependency manifest for certain ecosystems

          Usage
            $ socket manifest <command>

          Commands
            auto                        Auto-detect build and attempt to generate manifest file
            bazel                       [beta] Build Maven and PyPI manifests for Bazel
            cdxgen                      Run cdxgen for SBOM generation
            conda                       [beta] Convert a Conda environment.yml file to a python requirements.txt
            dotnet                      [beta] Generate Socket facts files from .NET solutions and projects
            dynamic-sbom-inference      Build a Socket facts SBOM for each .NET, Gradle, Maven and sbt root
            gradle                      [beta] Build Gradle facts or use --pom for pom.xml
            kotlin                      [beta] Generate a Socket facts file (or \`pom.xml\` with --pom) for a Kotlin project
            maven                       [beta] Generate a Socket facts file from a Maven \`pom.xml\` project
            scala                       [beta] Build Scala facts from build.sbt or use --pom for pom.xml
            setup                       Set manifest defaults for this folder

          Options

            --no-banner                 Hide the Socket banner
            --no-spinner                Hide the console spinner"
      `,
      )
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket manifest\`, cwd: <redacted>"
      `)

      expect(code, 'explicit help should exit with code 0').toBe(0)
      expect(stderr, 'banner includes base command').toContain(
        '`socket manifest`',
      )
    },
  )

  cmdit(
    [
      'manifest',
      'mootools',
      FLAG_DRY_RUN,
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should require args with just dry-run',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(
        `"[DryRun]: No-op, call a sub-command; ok"`,
      )
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket manifest\`, cwd: <redacted>"
      `)

      expect(code, 'dry-run should exit with code 0 if input ok').toBe(0)
    },
  )
})
