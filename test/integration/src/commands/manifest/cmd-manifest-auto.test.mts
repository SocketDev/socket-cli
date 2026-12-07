import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import constants, {
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
} from '../../../../../src/constants.mts'
import { cmdit, spawnSocketCli } from '../../../../utils.mts'

describe('socket manifest auto', async () => {
  const { binCliPath } = constants

  it.each(['auto', 'conda'])(
    'leaves the existing requirements intact when manifest %s finds an invalid entry',
    async command => {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'socket-conda-'))
      try {
        fs.writeFileSync(
          path.join(directory, 'environment.yml'),
          'dependencies:\n  - pip:\n    - demo\n    - unfinished>=\n',
        )
        const output = path.join(directory, 'requirements.txt')
        fs.writeFileSync(output, 'existing')
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, [
          'manifest',
          command,
          FLAG_CONFIG,
          '{}',
          directory,
        ])
        expect(code).toBe(1)
        expect(stderr + stdout).toContain('Invalid pip requirement at entry 2')
        expect(fs.readFileSync(output, 'utf8')).toBe('existing')
      } finally {
        fs.rmSync(directory, { force: true, recursive: true })
      }
    },
  )

  it.each(['auto', 'conda'])(
    'refuses linked output even when manifest %s allows pip options',
    async command => {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'socket-conda-'))
      try {
        fs.writeFileSync(
          path.join(directory, 'environment.yml'),
          'dependencies:\n  - pip:\n    - --no-index\n',
        )
        const target = path.join(directory, 'target.txt')
        fs.writeFileSync(target, 'existing')
        fs.symlinkSync(target, path.join(directory, 'requirements.txt'), 'file')
        const { code, stderr, stdout } = await spawnSocketCli(
          binCliPath,
          ['manifest', command, FLAG_CONFIG, '{}', directory],
          { env: { SOCKET_CLI_ALLOW_PIP_OPTIONS: '1' } },
        )
        expect(code).toBe(1)
        expect(stderr + stdout).toContain('Expected a regular output file')
        expect(fs.readFileSync(target, 'utf8')).toBe('existing')
      } finally {
        fs.rmSync(directory, { force: true, recursive: true })
      }
    },
  )

  cmdit(
    ['manifest', 'auto', FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(
        `
        "Auto-detect build and attempt to generate manifest file

          Usage
            $ socket manifest auto [options] [CWD=.]

          Options
            --exclude-paths     List of glob patterns to exclude from manifest/facts generation. Patterns are anchored micromatch globs matched relative to CWD (\`--cwd\` if set): \`tests\` matches only \`<cwd>/tests\`; use \`**/tests\` to match at any depth. Negation patterns (\`!path\`) are not supported. Accepts a comma-separated value or multiple flags. An excluded JVM build module or .NET project is not analysed as a project of its own, but where a project that is not excluded depends on it, its code is analysed as part of that project. A build module or project outside CWD cannot be excluded.
            --verbose           Enable debug output (only for auto itself; sub-steps need to have it pre-configured), may help when running into errors

          Tries to figure out what language your target repo uses. If it finds a
          supported case then it will try to generate the manifest file for that
          language with the default or detected settings.

          Note: you can exclude languages from being auto-generated if you don't want
                them to. Run \`socket manifest setup\` in the same dir to disable it.

          Examples

            $ socket manifest auto
            $ socket manifest auto ./project/foo"
      `,
      )
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket manifest auto\`, cwd: <redacted>"
      `)

      expect(code, 'explicit help should exit with code 0').toBe(0)
      expect(stderr, 'banner includes base command').toContain(
        '`socket manifest auto`',
      )
    },
  )

  cmdit(
    ['manifest', 'auto', FLAG_DRY_RUN, FLAG_CONFIG, '{"apiToken":"fakeToken"}'],
    'should require args with just dry-run',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket manifest auto\`, cwd: <redacted>"
      `)

      expect(code, 'dry-run should exit with code 0 if input ok').toBe(0)
    },
  )
})
