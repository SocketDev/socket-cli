import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import constants, {
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
} from '../../../../../src/constants.mts'
import { cmdit, spawnSocketCli } from '../../../../utils.mts'

describe('socket wrapper', async () => {
  const { binCliPath } = constants

  it('migrates legacy aliases to Socket Firewall and removes only Socket aliases', async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-wrapper-'))
    const profile = path.join(home, '.bashrc')
    const env = {
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: home,
      PATH: home,
    }
    const run = (command: string, mode: string) =>
      spawnSocketCli(binCliPath, [command, mode, FLAG_CONFIG, '{}'], { env })
    const userAlias = 'alias localtest="npm test"\n'
    const original = userAlias + 'alias npm="socket npm"\n'
    try {
      await fs.writeFile(profile, original)
      const missing = await run('sfw', 'on')
      expect(missing.code).toBe(1)
      expect(missing.stderr).toContain('sfw on your PATH')
      expect(await fs.readFile(profile, 'utf8')).toBe(original)

      const windows = process.platform === 'win32'
      await fs.writeFile(
        path.join(home, windows ? 'sfw.cmd' : 'sfw'),
        windows ? '@echo off\r\n' : '#!/bin/sh\nprintf "<%s>\\n" "$@"\n',
        { mode: 0o755 },
      )
      const enabled = await run('sfw', 'on')
      expect(enabled.code, enabled.stderr).toBe(0)
      expect(enabled.stderr).toContain(
        'Run `socket sfw off` to remove the aliases.',
      )
      const installed = await fs.readFile(profile, 'utf8')
      expect(installed).toContain('alias npm="sfw npm"')
      expect(installed).toContain('alias npx="sfw npx"')
      expect(installed).not.toContain('alias npm="socket npm"')
      expect((await run('wrapper', 'on')).code).toBe(0)
      expect(await fs.readFile(profile, 'utf8')).toBe(installed)
      if (!windows) {
        const stdout = execFileSync(
          '/bin/bash',
          [
            '--noprofile',
            '--norc',
            '-O',
            'expand_aliases',
            '-c',
            'source "$HOME/.bashrc"\nnpm run "two words"\nnpx example',
          ],
          { encoding: 'utf8', env },
        )
        expect(stdout).toBe('<npm>\n<run>\n<two words>\n<npx>\n<example>\n')
      }
      expect((await run('wrapper', 'off')).code).toBe(0)
      expect(await fs.readFile(profile, 'utf8')).toBe(userAlias)
    } finally {
      await fs.rm(home, { force: true, recursive: true })
    }
  }, 30_000)

  cmdit(
    ['wrapper', FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(
        `
        "Set up Socket Firewall for npm and npx

          Usage
            $ socket wrapper <"on" | "off">

          Options
            (none)

          Install Socket Firewall (sfw), then use on to route npm and npx through it.
          Use off to remove the aliases. Open a new Bash or Zsh session after either change.

          Examples
            $ socket wrapper on
            $ socket wrapper off"
      `,
      )
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket wrapper\`, cwd: <redacted>"
      `)

      expect(code, 'explicit help should exit with code 0').toBe(0)
      expect(stderr, 'banner includes base command').toContain(
        '`socket wrapper`',
      )
    },
  )

  cmdit(
    ['wrapper', FLAG_DRY_RUN, FLAG_CONFIG, '{}'],
    'should require args with just dry-run',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`""`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket wrapper\`, cwd: <redacted>

        \\xd7  Input error:  Please review the input requirements and try again

          \\xd7 Must specify "on" or "off" argument (missing)"
      `)

      expect(code, 'dry-run should exit with code 2 if missing input').toBe(2)
    },
  )

  cmdit(
    ['wrapper', FLAG_DRY_RUN, 'on', FLAG_CONFIG, '{"apiToken":"fakeToken"}'],
    'should require args with just dry-run',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket wrapper\`, cwd: <redacted>"
      `)

      expect(code, 'dry-run should exit with code 0 if input ok').toBe(0)
    },
  )
})
