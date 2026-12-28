import { describe, expect } from 'vitest'

import packageJson from '../../../../package.json' with { type: 'json' }
import constants, {
  API_V0_URL,
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
  FLAG_VERSION,
  REDACTED,
} from '../../../../src/constants.mts'
import { spawn } from '../../../../src/utils/spawn.mts'
import { cmdit, socketCliInvocation, spawnSocketCli } from '../../../utils.mts'

describe('socket root command', async () => {
  const { binCliPath } = constants

  for (const [alias, name] of [
    ['dependencies', 'deps'],
    ['orgs', 'org'],
    ['organization', 'org'],
    ['organization dependencies', 'org deps'],
    ['org dependencies', 'org deps'],
  ] as const) {
    cmdit(
      [...alias.split(' '), FLAG_HELP, FLAG_CONFIG, '{}'],
      `prints the same help as socket ${name}`,
      async cmd => {
        const result = await spawnSocketCli(binCliPath, cmd)
        const canonical = await spawnSocketCli(binCliPath, [
          ...name.split(' '),
          FLAG_HELP,
          FLAG_CONFIG,
          '{}',
        ])
        expect(result.code).toBe(0)
        expect(canonical.code).toBe(0)
        expect(result.stdout).toContain(`socket ${name} `)
        expect(result.stdout).toBe(canonical.stdout)
      },
    )
  }

  for (const subcommand of [[], ['config']] as const) {
    const command = ['socket', ...subcommand].join(' ')
    cmdit(
      [...subcommand, FLAG_HELP, FLAG_CONFIG, '{}'],
      `prints only a plain-text header for ${command} help in CI`,
      async cmd => {
        const [executable, ...args] = socketCliInvocation(binCliPath, cmd)
        const { code, stderr } = await spawn(executable, args, {
          env: { CI: '1', SOCKET_CLI_NO_API_TOKEN: '1' },
          stripAnsi: false,
        })
        expect(code).toBe(0)
        // Both builds print a single plain-text line in CI.
        const nativeVersion = process.env['SOCKET_CLI_NATIVE_TEST_VERSION']
        const version = stderr.includes(REDACTED)
          ? REDACTED
          : `v${nativeVersion ?? packageJson.version}`
        expect(stderr).toBe(
          nativeVersion
            ? `${command} · ${version} · no org · token disabled`
            : `CLI: ${version} | cmd: ${command} | org: (not set) | token: (disabled)`,
        )
      },
    )
  }

  cmdit(
    [FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const native = Boolean(process.env['SOCKET_CLI_NATIVE_TEST_BINARY'])
      expect(stdout).toContain('CLI for Socket.dev')
      for (const command of ['scan', 'fix', 'optimize', 'manifest', 'config']) {
        expect(stdout).toMatch(new RegExp(`^\\s+socket ${command}\\s+\\S`, 'm'))
      }
      expect(stdout).toContain(
        native ? 'Install Node.js packages.' : 'Use sfw npm.',
      )
      if (native) {
        expect(stdout).toMatch(/^\s+socket <command> \[options\]/m)
        expect(stdout).toContain('Set up a Python project or run a tool.')
      } else {
        expect(stdout).toMatchInlineSnapshot(`
          "CLI for Socket.dev

            Scan project
              socket scan           Run scans and view reports.
              socket ci             Check dependencies in CI.

            Fix vulns
              socket fix            Fix vulnerable dependencies.
              socket patch          Apply certified patches.

            Inspect packages
              socket package        Look up package scores.
              socket deps           Find packages in your org.

            Create SBOM
              socket manifest       Generate a Socket manifest.
              socket cdxgen         Generate a CycloneDX SBOM.

            Manage org
              socket repository     Manage repositories.
              socket org            View org settings and policies.
              socket license        View license policy.

            View security activity
              socket analytics      View security trends.
              socket audit-log      View org activity.
              socket threat-feed    View new package threats (beta).

            Customize CLI
              socket sfw            Set up Socket Firewall.
              socket login          Sign in to Socket.
              socket logout         Sign out of Socket.
              socket config         Manage CLI settings.
              socket install        Install tab completion.
              socket uninstall      Remove tab completion.

            Deprecated
              socket npm            Use sfw npm.
              socket npx            Use sfw npx.
              socket optimize       Set package overrides.
              socket wrapper        Use socket sfw on or off.
              socket raw-npm        Run npm without Socket checks.
              socket raw-npx        Run npx without Socket checks."
        `)
      }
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
