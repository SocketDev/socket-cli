import { describe, expect, it } from 'vitest'

import constants, {
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
} from '../../../../../src/constants.mts'
import { cmdit, spawnSocketCli } from '../../../../utils.mts'

describe('socket ci', async () => {
  const { binCliPath } = constants

  it('rejects incomplete workspace options even when blocking is disabled', async () => {
    const result = await spawnSocketCli(binCliPath, [
      'ci',
      '--disable-blocking',
      '--dry-run',
      '--workspace-name',
      'api',
    ])
    expect(result.code).toBe(2)
    expect(result.stderr + result.stdout).toContain(
      'Use --sub-path and --workspace-name together',
    )
  })

  cmdit(
    ['ci', FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(
        `
        "Alias for \`socket scan create --report\` (creates report and exits with error if unhealthy)

          Usage
            $ socket ci [options]

          Options
            --auto-manifest     Auto generate manifest files where detected? See autoManifest flag in \`socket scan create\`
            --disable-blocking  Return success for findings and infrastructure failures, but keep usage errors non-zero.
            --disable-ignore    Ignore no PR comments and do not show @SocketSecurity ignore instructions.
            --excluded-ecosystems  Skip manifest families, including explicit files. Pass a JSON array, comma-separated names or repeat the flag. Cannot be used with --uv-members or --bazel.
            --exit-code-on-api-error  Exit code for Socket API errors (default: 3). Ignored with --disable-blocking.
            --ignore-authorization  Authorization policy for PR ignore commands: enforce (default), strict, or off.
            --include-dirs      Scan normally skipped directory names at any depth under each target. Pass comma-separated names or repeat the flag. Project ignores and --exclude-paths still apply.
            --include-module-folders  Search node_modules, bower_components and jspm_packages for manifests. Project and path exclusions still apply.
            --json-format       Select a versioned JSON payload. Supported: python-v1 (pull request comparisons only).
            --strict-blocking   Fail for existing blocking alerts as well as alerts introduced by this PR.
            --sub-path          Scan this directory under the scan root. Repeat to combine directories in one scan. Requires --workspace-name.
            --workspace-name    Append this name to the repository slug for a separate scan history. Requires --sub-path.

          This command is intended to use in CI runs to allow automated systems to
          accept or reject a current build. It will use the default org of the
          Socket API token. Exit codes are 0 for success, 1 for blocking findings, 2
          for usage errors, 3 for infrastructure errors, and 130 for interruption.
          --disable-blocking returns 0 for findings and runtime failures, but not
          usage errors. --strict-blocking also fails for blocking alerts on unchanged
          dependencies. --exit-code-on-api-error changes the API failure code.

          The --auto-manifest flag does the same as the one from \`socket scan create\`
          but is not enabled by default since the CI is less likely to be set up with
          all the necessary dev tooling. Enable it if you want the scan to include
          locally generated manifests like for gradle and sbt.

          Examples
            $ socket ci
            $ socket ci --auto-manifest
            $ socket ci --disable-blocking
            $ socket ci --strict-blocking
            $ socket ci --disable-ignore
            $ socket ci --ignore-authorization strict
            $ socket ci --exit-code-on-api-error 5"
      `,
      )
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket ci\`, cwd: <redacted>"
      `)

      expect(code, 'explicit help should exit with code 0').toBe(0)
      expect(stderr, 'banner includes base command').toContain('`socket ci`')
    },
  )

  cmdit(
    ['ci', FLAG_DRY_RUN, FLAG_CONFIG, '{"apiToken":"fakeToken"}'],
    'should require args with just dry-run',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket ci\`, cwd: <redacted>"
      `)

      expect(code, 'dry-run should exit with code 0 if input ok').toBe(0)
    },
  )

  cmdit(
    ['ci', '--include-dirs', '../outside', FLAG_DRY_RUN],
    'rejects invalid discovery settings before CI starts',
    async cmd => {
      const { code, stderr } = await spawnSocketCli(binCliPath, cmd)
      expect(code).toBe(2)
      expect(stderr).toContain('--include-dirs takes directory names')
    },
  )

  cmdit(
    ['ci', '--json-format', 'python-v1'],
    'should reject Python diff JSON outside a pull request',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd, {
        env: {
          GITHUB_REF: '',
          GITHUB_BASE_REF: '',
          GITHUB_EVENT_PATH: '',
          CI_MERGE_REQUEST_IID: '',
          SYSTEM_PULLREQUEST_PULLREQUESTNUMBER: '',
          SYSTEM_PULLREQUEST_PULLREQUESTID: '',
        },
      })
      expect(code).toBe(2)
      expect(JSON.parse(stdout)).toMatchObject({
        schema_version: 'python-v1',
        comparison_status: 'unsupported',
        decision: 'unknown',
        error: {
          message:
            'Python-compatible diff JSON requires a pull request comparison.',
        },
      })
    },
  )
})
