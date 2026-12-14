import { describe, expect } from 'vitest'

import constants, {
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
  FLAG_JSON,
  FLAG_MARKDOWN,
  FLAG_ORG,
} from '../../../../../src/constants.mts'
import { cmdit, spawnSocketCli } from '../../../../utils.mts'

describe('socket scan report', async () => {
  const { binCliPath } = constants

  cmdit(
    ['scan', 'report', FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(
        `
        "Check a scan against security and license rules

          Usage
            $ socket scan report [options] <SCAN_ID> [OUTPUT_PATH]

          API Token Requirements
            - Quota: 1 unit
            - Permissions: full-scans:list

          Options
            --enable-gitlab-security  Write a GitLab Dependency Scanning report
            --fold              Group alerts (default 'none')
            --gitlab-security-file  Output path for the GitLab Dependency Scanning report
            --interactive       Ask for input. Use --no-interactive to answer no.
            --json              Output as JSON
            --license           Also report the license policy status. Default: false
            --markdown          Output as Markdown
            --org               Force override the organization slug, overrides the default org from config
            --report-level      Report alerts at this policy level (default warn).
            --short             Report only the healthy status

          Print alerts to stdout or save them to OUTPUT_PATH.
          Each match lists the ecosystem, package, version, file and location.
          Use --fold=version to show each alert once per version.
          Choose pkg, version, file or none.
          Levels from low to high are defer, ignore, monitor, warn and error.
          By default, show warn and error.

          Short responses look like this:
            --json:     \`{healthy:bool}\`
            --markdown: \`healthy = bool\`
            neither:    \`OK/ERR\`

          Examples
            $ socket scan report 000aaaa1-0000-0a0a-00a0-00a0000000a0 --json --fold=version
            $ socket scan report 000aaaa1-0000-0a0a-00a0-00a0000000a0 --license --markdown --short"
      `,
      )
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket scan report\`, cwd: <redacted>"
      `)

      expect(code, 'explicit help should exit with code 0').toBe(0)
      expect(stderr, 'banner includes base command').toContain(
        '`socket scan report`',
      )
    },
  )

  cmdit(
    ['scan', 'report', FLAG_DRY_RUN, FLAG_CONFIG, '{}'],
    'should require args with just dry-run',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`""`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket scan report\`, cwd: <redacted>

        \\u203c Unable to determine the target org. Trying to auto-discover it now...
        i Note: Run \`socket login\` to set a default org.
              Use the --org flag to override the default org.

        \\xd7 Skipping auto-discovery of org in dry-run mode
        \\xd7  Input error:  Please review the input requirements and try again

          \\xd7 Org name by default setting, --org, or auto-discovered (dot is an invalid org, most likely you forgot the org name here?)
          \\xd7 Scan ID to report on (missing)"
      `)

      expect(code, 'dry-run should exit with code 2 if missing input').toBe(2)
    },
  )

  cmdit(
    [
      'scan',
      'report',
      'org',
      'report-id',
      FLAG_DRY_RUN,
      FLAG_ORG,
      'fakeOrg',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should be ok with org name and id',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket scan report\`, cwd: <redacted>"
      `)

      expect(code, 'dry-run should exit with code 0 if input ok').toBe(0)
    },
  )
})
