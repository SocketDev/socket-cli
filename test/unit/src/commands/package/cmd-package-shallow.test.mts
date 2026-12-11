import { describe, expect } from 'vitest'

import constants, {
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
} from '../../../../../src/constants.mts'
import { cmdit, spawnSocketCli } from '../../../../utils.mts'

describe('socket package shallow', async () => {
  const { binCliPath } = constants

  cmdit(
    ['package', 'shallow', FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(
        `
        "Score packages without their dependencies

          Usage
            $ socket package shallow [options] <<ECOSYSTEM> <PKGNAME> [<PKGNAME> ...] | <PURL> [<PURL> ...]>

          API Token Requirements
            - Quota: 100 units
            - Permissions: packages:list

          Options
            --json              Output as JSON
            --markdown          Output as Markdown

          Score packages without their dependencies.
          Use socket package score to include dependencies.
          The first ecosystem applies to all plain package names.
          Supports npm, pypi, nuget, gem, golang and maven.
          Use pkg:eco/name@version. The pkg: prefix and version are optional.
          If you give a version, use an exact match.

          Examples
            $ socket package shallow npm webtorrent
            $ socket package shallow npm webtorrent@1.9.1
            $ socket package shallow npm/webtorrent@1.9.1
            $ socket package shallow pkg:npm/webtorrent@1.9.1
            $ socket package shallow maven webtorrent babel
            $ socket package shallow npm/webtorrent golang/babel
            $ socket package shallow npm npm/webtorrent@1.0.1 babel"
      `,
      )
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket package shallow\`, cwd: <redacted>"
      `)

      expect(code, 'explicit help should exit with code 0').toBe(0)
      expect(stderr, 'banner includes base command').toContain(
        '`socket package shallow`',
      )
    },
  )

  cmdit(
    ['package', 'shallow', FLAG_DRY_RUN, FLAG_CONFIG, '{}'],
    'should require args with just dry-run',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`""`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket package shallow\`, cwd: <redacted>

        \\xd7  Input error:  Please review the input requirements and try again

          \\xd7 First parameter should be an ecosystem or all args must be purls (bad)
          \\xd7 Expecting at least one package (missing)"
      `)

      expect(code, 'dry-run should exit with code 2 if missing input').toBe(2)
    },
  )

  cmdit(
    [
      'package',
      'shallow',
      'npm',
      'babel',
      FLAG_DRY_RUN,
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should require args with just dry-run',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket package shallow\`, cwd: <redacted>"
      `)

      expect(code, 'dry-run should exit with code 0 if input ok').toBe(0)
    },
  )
})
