import { describe, expect, it, vi } from 'vitest'

import { cmdThreatFeed } from '../../../../../src/commands/threat-feed/cmd-threat-feed.mts'
import { handleThreatFeed } from '../../../../../src/commands/threat-feed/handle-threat-feed.mts'
import constants, {
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
  FLAG_ORG,
} from '../../../../../src/constants.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import { cmdit, spawnSocketCli } from '../../../../utils.mts'

vi.mock(
  '../../../../../src/commands/threat-feed/handle-threat-feed.mts',
  () => ({
    handleThreatFeed: vi.fn(),
  }),
)

vi.mock('../../../../../src/utils/sdk.mts', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../../src/utils/sdk.mts')
  >()),
  hasDefaultApiToken: () => true,
}))

function runThreatFeed(args: string[]) {
  return cmdThreatFeed.run(
    [...args, '--org', 'test-org', '--json'],
    import.meta,
    {
      parentName: 'socket',
    },
  )
}

describe('threat type selection', () => {
  it('collects positional filters and warns about unused arguments', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => logger)
    try {
      await runThreatFeed(['npm', 'joke', 'v1.2.3', 'widget', 'unused'])
      expect(handleThreatFeed).toHaveBeenLastCalledWith(
        expect.objectContaining({
          ecosystem: 'npm',
          filter: 'joke',
          pkg: 'widget',
          version: 'v1.2.3',
        }),
      )
      expect(info).toHaveBeenCalledWith(expect.stringContaining('unused'))
    } finally {
      info.mockRestore()
    }
  })

  it('skips the API in dry-run mode or when conflicting output flags are given', async () => {
    const originalCode = process.exitCode
    vi.mocked(handleThreatFeed).mockClear()
    try {
      await runThreatFeed(['--dry-run'])
      expect(handleThreatFeed).not.toHaveBeenCalled()
      await runThreatFeed(['--markdown'])
      expect(handleThreatFeed).not.toHaveBeenCalled()
      expect(process.exitCode).toBe(2)
    } finally {
      process.exitCode = originalCode
    }
  })

  it.each([
    'anom',
    'c',
    'fp',
    'joke',
    'mal',
    'secret',
    'spy',
    'tp',
    'typo',
    'u',
    'vuln',
  ])('passes %s through for both option forms', async filter => {
    const expected = expect.objectContaining({ filter })

    await runThreatFeed(['--filter', filter])
    expect(handleThreatFeed).toHaveBeenLastCalledWith(expected)

    await runThreatFeed([filter])
    expect(handleThreatFeed).toHaveBeenLastCalledWith(expected)
  })
})

describe('socket threat-feed', async () => {
  const { binCliPath } = constants

  cmdit(
    ['threat-feed', FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(
        `
        "[Beta] View the threat-feed

          Usage
            $ socket threat-feed [options] [ECOSYSTEM] [TYPE_FILTER]

          API Token Requirements
            - Quota: 1 unit
            - Permissions: threat-feed:list
            - Special access

          This feature requires a Threat Feed license. Please contact
          sales@socket.dev (mailto:sales@socket.dev) if you are interested in purchasing this access.

          Options
            --direction         Order asc or desc by the createdAt attribute
            --eco               Only show threats for a particular ecosystem
            --filter            Filter what type of threats to return
            --interactive       Allow for interactive elements, asking for input. Use --no-interactive to prevent any input questions,
                                defaulting them to cancel/no.
            --json              Output as JSON
            --markdown          Output as Markdown
            --org               Force override the organization slug, overrides the default org from config
            --page              Page token
            --per-page          Number of items per page
            --pkg               Filter by this package name
            --version           Filter by this package version

          Valid ecosystems:

            - gem
            - golang
            - maven
            - npm
            - nuget
            - pypi

          Valid type filters:

            - anom    Anomaly
            - c       Do not filter
            - fp      False Positives
            - joke    Joke / Fake
            - mal     Malware and Possible Malware [default]
            - secret  Secrets
            - spy     Telemetry
            - tp      False Positives and Unreviewed
            - typo    Typo-squat
            - u       Unreviewed
            - vuln    Vulnerability

          Note: if you filter by package name or version, it will do so for anything
                unless you also filter by that ecosystem and/or package name. When in
                doubt, look at the threat-feed and see the names in the name/version
                column. That's what you want to search for.

          You can put filters as args instead, we'll try to match the strings with the
          correct filter type but since this would not allow you to search for a package
          called "mal", you can also specify the filters through flags.

          First arg that matches a typo, eco, or version enum is used as such. First arg
          that matches none of them becomes the package name filter. Rest is ignored.

          Note: The version filter is a prefix search, pkg name is a substring search.

          Examples
            $ socket threat-feed
            $ socket threat-feed maven --json
            $ socket threat-feed typo
            $ socket threat-feed npm joke 1.0.0 --per-page=5 --page=2 --direction=asc"
      `,
      )
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket threat-feed\`, cwd: <redacted>"
      `)

      expect(code, 'explicit help should exit with code 0').toBe(0)
      expect(stderr, 'banner includes base command').toContain(
        '`socket threat-feed`',
      )
    },
  )

  cmdit(
    ['threat-feed', FLAG_DRY_RUN, FLAG_CONFIG, '{}'],
    'should require args with just dry-run',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`""`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket threat-feed\`, cwd: <redacted>

        \\u203c Unable to determine the target org. Trying to auto-discover it now...
        i Note: Run \`socket login\` to set a default org.
              Use the --org flag to override the default org.

        \\xd7 Skipping auto-discovery of org in dry-run mode
        \\xd7  Input error:  Please review the input requirements and try again

          \\xd7 Org name by default setting, --org, or auto-discovered (missing)"
      `)

      expect(code, 'dry-run should exit with code 2 if missing input').toBe(2)
    },
  )

  cmdit(
    [
      'threat-feed',
      FLAG_ORG,
      'boo',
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
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket threat-feed\`, cwd: <redacted>"
      `)

      expect(code, 'dry-run should exit with code 0').toBe(0)
    },
  )

  cmdit(
    ['threat-feed', FLAG_DRY_RUN, FLAG_CONFIG, '{"apiToken":"fakeToken"}'],
    'should report missing org name',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`""`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket threat-feed\`, cwd: <redacted>

        \\u203c Unable to determine the target org. Trying to auto-discover it now...
        i Note: Run \`socket login\` to set a default org.
              Use the --org flag to override the default org.

        \\xd7 Skipping auto-discovery of org in dry-run mode
        \\xd7  Input error:  Please review the input requirements and try again

          \\xd7 Org name by default setting, --org, or auto-discovered (missing)"
      `)

      expect(code, 'dry-run should exit with code 2 if missing input').toBe(2)
    },
  )

  cmdit(
    [
      'threat-feed',
      FLAG_DRY_RUN,
      FLAG_CONFIG,
      '{"apiToken":"fakeToken", "defaultOrg": "fakeOrg"}',
    ],
    'should accept default org',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket threat-feed\`, cwd: <redacted>"
      `)

      expect(code, 'dry-run should exit with code 0 on success').toBe(0)
    },
  )

  cmdit(
    [
      'threat-feed',
      FLAG_ORG,
      'forcedorg',
      FLAG_DRY_RUN,
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    `should accept ${FLAG_ORG} flag`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket threat-feed\`, cwd: <redacted>"
      `)

      expect(code, 'dry-run should exit with code 0').toBe(0)
    },
  )
})
