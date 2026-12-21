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

describe('socket scan diff', async () => {
  const { binCliPath } = constants

  cmdit(
    [
      'scan',
      'diff',
      'base',
      'head',
      '--file=report.json',
      '--json-file=report.json',
      FLAG_DRY_RUN,
      FLAG_ORG,
      'test-org',
      FLAG_CONFIG,
      '{}',
    ],
    'rejects a report file shared by two output options',
    async cmd => {
      const { code, stderr } = await spawnSocketCli(binCliPath, cmd)
      expect(code).toBe(2)
      expect(stderr).toMatch(
        /output.*(same|different)|(?:same|different).*output/iu,
      )
    },
  )

  cmdit(
    [
      'scan',
      'diff',
      'base',
      'head',
      '--sarif-reachability',
      'reachable',
      FLAG_DRY_RUN,
      FLAG_ORG,
      'test-org',
      FLAG_CONFIG,
      '{}',
    ],
    'needs SARIF to filter by reachability',
    async cmd => {
      const { code, stderr } = await spawnSocketCli(binCliPath, cmd)
      expect(code).toBe(2)
      expect(stderr).toContain(
        '--sarif-reachability reachable requires --sarif',
      )
    },
  )

  cmdit(
    [
      'scan',
      'diff',
      'base',
      'head',
      '--sarif',
      FLAG_MARKDOWN,
      FLAG_DRY_RUN,
      FLAG_ORG,
      'test-org',
      FLAG_CONFIG,
      '{}',
    ],
    'rejects conflicting Markdown and SARIF formats',
    async cmd => {
      const { code, stderr } = await spawnSocketCli(binCliPath, cmd)
      expect(code).toBe(2)
      expect(stderr).toContain('--sarif cannot be combined with --markdown')
    },
  )

  cmdit(
    ['scan', 'diff', FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(
        `
        "See what changed between two Scans

          Usage
            $ socket scan diff [options] <SCAN_ID1> <SCAN_ID2>

          API Token Requirements
            - Permissions: diff-scans:create, diff-scans:list, and full-scans:list

          Compare packages in two scans. Put the older scan first so added
          and removed packages read correctly. Use --json to save large results.

          Options
            --depth             Limit JSON depth. Use 0 for no limit. Ignored with --json or --file.
            --file              Path to a local file where the output should be saved. Use \`-\` to force stdout.
            --interactive       Ask for input. Use --no-interactive to answer no.
            --json              Output as JSON
            --json-file         Save the Python-compatible diff JSON to this file
            --json-format       Use python-v1 to enable --json. Cannot use with --markdown.
            --legal             Save the Socket legal bundle, including the package license inventory
            --legal-format      Choose the legal export format: socket or fossa
            --license-file      Save the Socket license inventory to this file
            --markdown          Output as Markdown
            --org               Force override the organization slug, overrides the default org from config
            --reach-facts       Read reachability from this file (default: .socket.facts.json)
            --report-link-file  Save the report URL to this file when available
            --sarif             Write scan diff findings as a SARIF 2.1.0 report
            --sarif-reachability  Show all or only reachable findings in SARIF
            --save-report       Save the JSON report, summary, report link, and CycloneDX SBOM
            --sbom-file         Export the head scan as CycloneDX JSON to this file
            --strict-blocking   Fail when unchanged blocking alerts are present in the scan diff
            --summary-file      Save the comparison summary to this file

          Examples
            $ socket scan diff aaa0aa0a-aaaa-0000-0a0a-0000000a00a0 aaa1aa1a-aaaa-1111-1a1a-1111111a11a1
            $ socket scan diff aaa0aa0a-aaaa-0000-0a0a-0000000a00a0 aaa1aa1a-aaaa-1111-1a1a-1111111a11a1 --json
            $ socket scan diff aaa0aa0a-aaaa-0000-0a0a-0000000a00a0 aaa1aa1a-aaaa-1111-1a1a-1111111a11a1 --strict-blocking"
      `,
      )
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket scan diff\`, cwd: <redacted>"
      `)

      expect(code, 'explicit help should exit with code 0').toBe(0)
      expect(stderr, 'banner includes base command').toContain(
        '`socket scan diff`',
      )
    },
  )

  cmdit(
    ['scan', 'diff', FLAG_DRY_RUN, FLAG_CONFIG, '{}'],
    'should require args with just dry-run',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`""`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket scan diff\`, cwd: <redacted>

        \\u203c Unable to determine the target org. Trying to auto-discover it now...
        i Note: Run \`socket login\` to set a default org.
              Use the --org flag to override the default org.

        \\xd7 Skipping auto-discovery of org in dry-run mode
        \\xd7  Input error:  Please review the input requirements and try again

          \\xd7 Specify two Scan IDs. (missing both Scan IDs)
            A Scan ID looks like \`aaa0aa0a-aaaa-0000-0a0a-0000000a00a0\`.
          \\xd7 Org name by default setting, --org, or auto-discovered (missing)"
      `)

      expect(code, 'dry-run should exit with code 2 if missing input').toBe(2)
    },
  )

  cmdit(
    [
      'scan',
      'diff',
      FLAG_ORG,
      'fakeOrg',
      FLAG_DRY_RUN,
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
      'x',
      'y',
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
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket scan diff\`, cwd: <redacted>"
      `)

      expect(code, 'dry-run should exit with code 0 if input ok').toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'diff',
      '--json-format',
      'python-v1',
      FLAG_ORG,
      'fakeOrg',
      FLAG_DRY_RUN,
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
      'before-id',
      'after-id',
    ],
    'should select Python JSON without requiring --json',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(code).toBe(0)
      expect(stdout).toBe('[DryRun]: Bailing now')
    },
  )

  cmdit(
    [
      'scan',
      'diff',
      '--json-format',
      'python-v1',
      FLAG_MARKDOWN,
      FLAG_ORG,
      'fakeOrg',
      FLAG_DRY_RUN,
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
      'before-id',
      'after-id',
    ],
    'should reject Python JSON with Markdown output',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(code).toBe(2)
      expect(stdout).toContain('Input error')
      expect(stdout).toContain(
        '--json-format python-v1 cannot be combined with --markdown',
      )
    },
  )
  cmdit(
    [
      'scan',
      'diff',
      '--legal-format',
      'unknown',
      FLAG_ORG,
      'fakeOrg',
      FLAG_DRY_RUN,
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
      'before-id',
      'after-id',
    ],
    'rejects unknown legal export formats before scanning',
    async cmd => {
      const { code, stderr } = await spawnSocketCli(binCliPath, cmd)
      expect(code).toBe(2)
      expect(stderr).toContain('--legal-format must be socket or fossa.')
    },
  )
})
