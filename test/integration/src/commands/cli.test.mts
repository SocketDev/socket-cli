import { describe, expect } from 'vitest'

import packageJson from '../../../../package.json' with { type: 'json' }
import constants, {
  API_V0_URL,
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
  FLAG_VERSION,
} from '../../../../src/constants.mts'
import { spawn } from '../../../../src/utils/spawn.mts'
import { cmdit, spawnSocketCli } from '../../../utils.mts'

describe('socket root command', async () => {
  const { binCliPath } = constants

  for (const subcommand of [[], ['config']] as const) {
    const command = ['socket', ...subcommand].join(' ')
    cmdit(
      [...subcommand, FLAG_HELP, FLAG_CONFIG, '{}'],
      `prints only a plain-text header for ${command} help in CI`,
      async cmd => {
        const { code, stderr } = await spawn(
          constants.execPath,
          [binCliPath, ...cmd],
          {
            env: { CI: '1', SOCKET_CLI_NO_API_TOKEN: '1' },
            stripAnsi: false,
          },
        )
        expect(code).toBe(0)
        // The build can bake in Vitest redaction. Check the rest of the line verbatim.
        const { REDACTED } = constants
        const version = stderr.startsWith(`CLI: ${REDACTED} | `)
          ? REDACTED
          : `v${packageJson.version}`
        expect(stderr).toBe(
          `CLI: ${version} | cmd: ${command} | org: (not set) | token: (disabled)`,
        )
      },
    )
  }

  cmdit(
    [FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`
        "CLI for Socket.dev

          Scan project
            socket ci             Check dependencies in CI. Fail on blocking alerts.
            socket scan           Create scans and view their reports.

          Fix vulns
            socket fix            Find upgrades that fix known vulnerabilities.
            socket patch          Apply or roll back Socket security patches.

          Optimize deps
            socket optimize       Apply Socket Registry overrides.

          Inspect packages
            socket package        Look up a package and its Socket score.
            socket dependencies   Find packages used by your organization.

          Create SBOM
            socket manifest       Generate a dependency manifest.
            socket cdxgen         Generate a CycloneDX SBOM.

          Manage org
            socket organization   View organization settings and policies.
            socket repository     Manage registered repositories.
            socket license        View your license policy.

          View security activity
            socket threat-feed    View newly reported package threats (beta).
            socket analytics      View security trends.
            socket audit-log      View activity in your organization.

          Customize CLI
            socket sfw            Set up Socket Firewall for npm and npx.
            socket login          Sign in to Socket.
            socket logout         Sign out of Socket.
            socket config         View or change CLI settings.
            socket install        Install shell tab completion.
            socket uninstall      Remove shell tab completion.

          Deprecated
            socket npm            Use sfw npm.
            socket npx            Use sfw npx.
            socket wrapper        Use socket sfw on or off.
            socket raw-npm        Run npm without Socket checks.
            socket raw-npx        Run npx without Socket checks."
      `)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket\`, cwd: <redacted>"
      `)

      expect(code, 'explicit help should exit with code 0').toBe(0)
      expect(stderr, 'banner includes base command').toContain('`socket`')
    },
  )

  cmdit(
    [FLAG_VERSION, FLAG_CONFIG, '{}'],
    `should support ${FLAG_VERSION}`,
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      // Version output should be a semver string.
      expect(stdout).toMatch(/^\d+\.\d+\.\d+/)
      expect(code, 'version should exit with code 0').toBe(0)
    },
  )

  cmdit(
    ['mootools', FLAG_DRY_RUN, FLAG_CONFIG, '{"apiToken":"fakeToken"}'],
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
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket\`, cwd: <redacted>"
      `)

      expect(code, 'dry-run should exit with code 0 if input ok').toBe(0)
    },
  )
})
