import { describe, expect } from 'vitest'

import constants, {
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
} from '../../../../../src/constants.mts'
import { cmdit, spawnSocketCli } from '../../../../utils.mts'

describe('socket manifest dotnet', async () => {
  const { binCliPath } = constants

  cmdit(
    ['manifest', 'dotnet', 'first', 'second', FLAG_DRY_RUN, FLAG_CONFIG, '{}'],
    'rejects multiple positional targets',
    async cmd => {
      const { code, stderr } = await spawnSocketCli(binCliPath, cmd)
      expect(code).toBe(2)
      expect(stderr).toContain('Can only accept one DIR or FILE')
    },
  )

  cmdit(
    ['manifest', 'dotnet', FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`
        "[beta] Generate Socket facts files from .NET solutions and projects

          Usage
            $ socket manifest dotnet [options] [CWD=.|FILE]

          Options
            --bin               Location of the dotnet binary to use, default: dotnet on PATH
            --dotnet-opts       Pass options to dotnet restore. MSBuild properties also apply to project evaluation.
            --exclude-configs   Skip frameworks by comma-separated glob after --include-configs.
            --exclude-paths     Skip paths under --cwd. Use tests at the root or **/tests at any depth. Repeat or use commas. No ! patterns. Other projects may still use excluded JVM or .NET code.
            --ignore-unresolved  Warn and omit unresolved dependencies instead of failing.
            --include-configs   Match frameworks by case-sensitive glob, separated by commas. net8.0 includes net8.0/win-x64. Default: all.
            --skip-tooling      Skip build tools such as plugins and SDKs.
            --verbose           Print debug messages

          Run dotnet restore with your settings (beta). Save NuGet dependencies
          in <file>.socket.facts.json for each solution or project.
          Pass a file (including .slnf) or a folder. Only top-level files count.
          Solutions run first. Projects they cover are skipped.
          Use --ignore-unresolved to warn on missing dependencies.

          Examples

            $ socket manifest dotnet .
            $ socket manifest dotnet ./App.sln
            $ socket manifest dotnet --dotnet-opts="-p:Configuration=Release" ."
      `)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket manifest dotnet\`, cwd: <redacted>"
      `)

      expect(code, 'explicit help should exit with code 0').toBe(0)
      expect(stderr, 'banner includes base command').toContain(
        '`socket manifest dotnet`',
      )
    },
  )

  cmdit(
    ['manifest', 'dotnet', FLAG_DRY_RUN, FLAG_CONFIG, '{}'],
    'should require args with just dry-run',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket manifest dotnet\`, cwd: <redacted>"
      `)

      expect(code, 'dry-run should exit with code 0 if input ok').toBe(0)
    },
  )
})
