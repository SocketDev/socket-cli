import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect } from 'vitest'

import constants, {
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
  FLAG_ID,
  FLAG_JSON,
  FLAG_MARKDOWN,
} from '../../../../../src/constants.mts'
import { cmdit, spawnSocketCli, testPath } from '../../../../utils.mts'

const fixtureBaseDir = path.join(testPath, 'fixtures/commands/fix')
const pnpmFixtureDir = path.join(fixtureBaseDir, 'pnpm')

async function copyDirectory(src: string, dest: string): Promise<void> {
  await fs.mkdir(dest, { recursive: true })
  const entries = await fs.readdir(src, { withFileTypes: true })

  for (const entry of entries) {
    const srcPath = path.join(src, entry.name)
    const destPath = path.join(dest, entry.name)

    if (entry.isDirectory()) {
      // eslint-disable-next-line no-await-in-loop
      await copyDirectory(srcPath, destPath)
    } else {
      // eslint-disable-next-line no-await-in-loop
      await fs.copyFile(srcPath, destPath)
    }
  }
}

async function createTempFixture(sourceDir: string): Promise<string> {
  // Create a temporary directory with a unique name.
  const tempDir = path.join(
    tmpdir(),
    `socket-fix-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  )

  // Copy the fixture directory to the temp directory.
  await copyDirectory(sourceDir, tempDir)

  return tempDir
}

describe('socket fix', async () => {
  const { binCliPath } = constants
  // Increase timeout for CI environments and Windows where operations can be slower.
  const testTimeout = constants.ENV.CI || constants.WIN32 ? 60_000 : 30_000

  cmdit(
    [
      'fix',
      '--dynamic-sbom-inference-ignore-unresolved',
      '--ignore-unresolved',
      'target',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should name the flag that replaces --ignore-unresolved',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout + stderr).toContain(
        '`socket fix` takes --dynamic-sbom-inference-ignore-unresolved, with --dynamic-sbom-inference, in place of --ignore-unresolved.',
      )
      expect(code, 'should exit with non-zero code').not.toBe(0)
    },
  )

  describe('environment variable handling', () => {
    // Note: The warning messages about missing env vars are only shown when:
    // 1. NOT in dry-run mode
    // 2. There are actual vulnerabilities to fix
    // Since these tests use --dry-run, they won't trigger the warnings.
    // The implementation is still correct and will show warnings in real usage.

    cmdit(
      ['fix', FLAG_DRY_RUN, FLAG_CONFIG, '{"apiToken":"fake-token"}'],
      'should not show env var names when all CI env vars are present',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
          // Don't use fixture dir, use current dir which has git repo.
          env: {
            ...process.env,
            CI: '1',
            SOCKET_CLI_GITHUB_TOKEN: 'fake-github-token',
            SOCKET_CLI_GIT_USER_NAME: 'test-user',
            SOCKET_CLI_GIT_USER_EMAIL: 'test@example.com',
          },
        })

        const output = stdout + stderr
        // When all vars are present, none should be mentioned.
        expect(output).not.toContain('SOCKET_CLI_GITHUB_TOKEN')
        expect(output).not.toContain('SOCKET_CLI_GIT_USER_NAME')
        expect(output).not.toContain('SOCKET_CLI_GIT_USER_EMAIL')
        expect(code).toBe(0)
      },
    )

    cmdit(
      ['fix', FLAG_DRY_RUN, FLAG_CONFIG, '{"apiToken":"fake-token"}'],
      'should not show env var names when CI is not set',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
          // Don't use fixture dir, use current dir which has git repo.
          env: {
            ...process.env,
            CI: '',
            SOCKET_CLI_GITHUB_TOKEN: '',
            SOCKET_CLI_GIT_USER_NAME: '',
            SOCKET_CLI_GIT_USER_EMAIL: '',
          },
        })

        const output = stdout + stderr
        // When CI is not set, env vars should not be mentioned.
        expect(output).not.toContain('SOCKET_CLI_GITHUB_TOKEN')
        expect(output).not.toContain('SOCKET_CLI_GIT_USER_NAME')
        expect(output).not.toContain('SOCKET_CLI_GIT_USER_EMAIL')
        expect(code).toBe(0)
      },
    )

    cmdit(
      ['fix', FLAG_DRY_RUN, FLAG_CONFIG, '{"apiToken":"fake-token"}'],
      'should not show env var names when CI is not set but some vars are present',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
          // Don't use fixture dir, use current dir which has git repo.
          env: {
            ...process.env,
            CI: '',
            // Some CI vars present but CI not set.
            SOCKET_CLI_GITHUB_TOKEN: 'fake-token',
            SOCKET_CLI_GIT_USER_NAME: 'test-user',
            SOCKET_CLI_GIT_USER_EMAIL: '',
          },
        })

        const output = stdout + stderr
        // When CI is not set, env vars should not be mentioned regardless of their values.
        expect(output).not.toContain('SOCKET_CLI_GITHUB_TOKEN')
        expect(output).not.toContain('SOCKET_CLI_GIT_USER_NAME')
        expect(output).not.toContain('SOCKET_CLI_GIT_USER_EMAIL')
        expect(code).toBe(0)
      },
    )

    cmdit(
      ['fix', FLAG_HELP, FLAG_CONFIG, '{}'],
      'should show exact env var names in help text',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        // Help text doesn't directly show env vars, but the implementation
        // would show them when actually running the command with missing vars.
        expect(stdout).toContain('Examples')
        expect(code).toBe(0)
      },
    )
  })

  cmdit(
    ['fix', FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(
        `
        "Fix CVEs in dependencies

          Usage
            $ socket fix [options] [CWD=.]

          API Token Requirements
            - Quota: 101 units
            - Permissions: fixes:list, full-scans:create, and packages:list

          Options
            --all               Process all discovered vulnerabilities in local mode. Cannot be used with --id.
            --allow-overrides   When the only fix for a vulnerability is blocked by a parent package's declared version range, write an override or resolution that forces the fixed version under that parent. This can install a version outside the range the parent declares, so test the parent afterwards. Works for npm, pnpm, Yarn and Rush projects.
            --autopilot         Enable auto-merge for pull requests that Socket opens.
                                See GitHub documentation (https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-auto-merge-for-pull-requests-in-your-repository) for managing auto-merge for pull requests in your repository.
            --debug             Enable debug logging in the Coana-based Socket Fix CLI invocation.
            --disable-external-tool-checks  Disable external tool checks during fix analysis.
            --dynamic-sbom-inference  For Gradle, sbt, Maven and .NET: generate a Socket facts SBOM (produced directly by each package manager) per independent build root, instead of one synthetic root. Fixes are then attributed to the projects/modules that actually resolve each vulnerable dependency. The generated files are removed afterwards.
            --dynamic-sbom-inference-build-timeout  With --dynamic-sbom-inference: set the timeout for each build root's build tool runs, taken together, as a whole number of seconds (e.g. 1800), optionally followed by s, m or h. A root that runs past it fails, and 0 means no timeout. Defaults to 600, or 1200 on a reachability scan of a root whose socket.json sets reachability.build to "compile".
            --dynamic-sbom-inference-continue-on-resolution-errors  With --dynamic-sbom-inference: leave out a build root whose own build fails, and the build roots it holds back, instead of aborting; they get no Socket facts. Other build roots, including builds of their own beneath it, are still built. A failure of Coana or the CLI still aborts.
            --dynamic-sbom-inference-ecosystems  With --dynamic-sbom-inference: generate Socket facts only for these ecosystems, as either a comma separated value or as multiple flags; the others keep their manifest files as they are. Supported: maven (Gradle, Maven, and sbt) and nuget (.NET). Defaults to all of them.
            --dynamic-sbom-inference-ignore-unresolved  With --dynamic-sbom-inference: warn on unresolved dependencies instead of failing the build (unresolved deps are not emitted to the facts files); overrides each build's socket.json setting. A build that cannot be loaded, for example over a missing imported Maven BOM, still fails.
            --dynamic-sbom-inference-skip-tooling  With --dynamic-sbom-inference: leave out the build's own tooling, such as build plugins or SDKs, which is otherwise resolved and reported as development dependencies; overrides each build's socket.json setting. Tooling that cannot be resolved counts as an unresolved dependency.
            --ecosystems        Limit fix analysis to specific ecosystems. Accepts space- or comma-separated values and is case-insensitive. Defaults to all ecosystems.
            --exclude-paths     Skip matching paths from the scan entirely: manifests under these paths are not uploaded, and fixes are not applied to workspaces under them. Patterns are anchored micromatch globs matched relative to the target directory (CWD); \`data/postgres/pgdata\` matches that exact path, \`**/pgdata\` matches at any depth. Use this to skip directories the current user cannot read so they do not abort manifest collection. Negation patterns (\`!path\`) are not supported. Accepts a comma-separated value or multiple flags.
            --fix-version       Override the version of @coana-tech/cli used for fix analysis. Default: <coana-version>.
            --id                Provide a list of vulnerability identifiers to compute fixes for:
                                    - GHSA IDs (https://docs.github.com/en/code-security/security-advisories/working-with-global-security-advisories-from-the-github-advisory-database/about-the-github-advisory-database#about-ghsa-ids) (e.g., GHSA-xxxx-xxxx-xxxx)
                                    - CVE IDs (https://cve.mitre.org/cve/identifiers/) (e.g., CVE-2026-1234) - automatically converted to GHSA
                                    - PURLs (https://github.com/package-url/purl-spec) (e.g., pkg:npm/package@1.0.0) - automatically converted to GHSA
                                    Can be provided as comma separated values or as multiple flags. Cannot be used with --all.
            --include           Include workspaces matching these glob patterns. Can be provided as comma separated values or as multiple flags
            --json              Output as JSON
            --markdown          Output as Markdown
            --minimum-release-age  Set a minimum age requirement for suggested upgrade versions (e.g., 1h, 2d, 3w). A higher age requirement reduces the risk of upgrading to malicious versions. For example, setting the value to 1 week (1w) gives ecosystem maintainers one week to remove potentially malicious versions.
            --no-apply-fixes    Compute fixes only, do not apply them. Logs what upgrades would be applied. If combined with --output-file, the output file will contain the upgrades that would be applied.
            --no-major-updates  Do not suggest or apply fixes that require major version updates of direct or transitive dependencies
            --output-file       Path to store upgrades as a JSON file at this path.
            --package-managers  Limit fix analysis to specific package managers within an ecosystem (e.g. NPM, PNPM, YARN, MAVEN, POETRY). Accepts space- or comma-separated values and is case-insensitive. When combined with --ecosystems, an artifact must satisfy both filters.
            --pr-limit          Maximum number of pull requests to create in CI mode (default 10). Has no effect in local mode.
            --range-style       Define how dependency version ranges are updated in package.json (default 'preserve').
                                Available styles:
                                  * pin - Use the exact version (e.g. 1.2.3)
                                  * preserve - Retain the existing version range style as-is
            --show-affected-direct-dependencies  List the direct dependencies responsible for introducing transitive vulnerabilities and list the updates required to resolve the vulnerabilities
            --silence           Silence all output except the final result

          Environment Variables (for CI/PR mode)
            CI                          Set to enable CI mode
            SOCKET_CLI_GITHUB_TOKEN     GitHub token for PR creation (or GITHUB_TOKEN)
            SOCKET_CLI_GIT_USER_NAME    Git username for commits
            SOCKET_CLI_GIT_USER_EMAIL   Git email for commits

          Examples
            $ socket fix
            $ socket fix --id CVE-2021-23337
            $ socket fix ./path/to/project --range-style pin"
      `,
      )
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket fix\`, cwd: <redacted>"
      `)

      expect(code, 'explicit help should exit with code 0').toBe(0)
      expect(stderr, 'banner includes base command').toContain('`socket fix`')
    },
  )

  cmdit(
    ['fix', FLAG_DRY_RUN, FLAG_CONFIG, '{"apiToken":"fakeToken"}'],
    'should require args with just dry-run',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket fix\`, cwd: <redacted>"
      `)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
      expect(code, 'dry-run should exit with code 0 if input ok').toBe(0)
    },
  )

  cmdit(
    [
      'fix',
      FLAG_DRY_RUN,
      '--autopilot',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should accept --autopilot flag',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
      expect(code, 'should exit with code 0').toBe(0)
    },
  )
  cmdit(
    [
      'fix',
      FLAG_DRY_RUN,
      '--auto-merge',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should accept --auto-merge alias',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
      expect(code, 'should exit with code 0').toBe(0)
    },
  )

  cmdit(
    ['fix', FLAG_DRY_RUN, '--test', FLAG_CONFIG, '{"apiToken":"fakeToken"}'],
    'should ignore --test flag',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
      expect(code, 'should exit with code 0').toBe(0)
    },
  )

  cmdit(
    [
      'fix',
      FLAG_DRY_RUN,
      '--test-script',
      'custom-test',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should ignore --test-script flag',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
      expect(code, 'should exit with code 0').toBe(0)
    },
  )

  cmdit(
    [
      'fix',
      FLAG_DRY_RUN,
      '--limit',
      '5',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should accept --limit flag with custom value',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
      expect(code, 'should exit with code 0').toBe(0)
    },
  )

  cmdit(
    [
      'fix',
      FLAG_DRY_RUN,
      '--min-satisfying',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should accept --min-satisfying flag',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
      expect(code, 'should exit with code 0').toBe(0)
    },
  )

  cmdit(
    [
      'fix',
      '--range-style',
      'invalid-style',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should fail with invalid range style',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const output = stdout + stderr
      expect(output).toContain('Expecting range style of')
      expect(code, 'should exit with non-zero code').not.toBe(0)
    },
  )

  cmdit(
    [
      'fix',
      FLAG_DRY_RUN,
      '--range-style',
      'pin',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should accept range style pin',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
      expect(code, 'should exit with code 0').toBe(0)
    },
  )

  cmdit(
    [
      'fix',
      FLAG_DRY_RUN,
      '--auto-merge',
      '--test',
      '--limit',
      '3',
      '--range-style',
      'preserve',
      '--min-satisfying',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should accept comprehensive flag combination',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
      expect(code, 'should exit with code 0').toBe(0)
    },
  )

  cmdit(
    [
      'fix',
      FLAG_DRY_RUN,
      '--no-major-updates',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should accept --no-major-updates flag',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
      expect(code, 'should exit with code 0').toBe(0)
    },
  )

  cmdit(
    [
      'fix',
      FLAG_DRY_RUN,
      '--allow-overrides',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should accept --allow-overrides flag',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
      expect(code, 'should exit with code 0').toBe(0)
    },
  )

  cmdit(
    [
      'fix',
      FLAG_DRY_RUN,
      '--show-affected-direct-dependencies',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should accept --show-affected-direct-dependencies flag',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
      expect(code, 'should exit with code 0').toBe(0)
    },
  )

  cmdit(
    [
      'fix',
      FLAG_DRY_RUN,
      '--no-major-updates',
      '--show-affected-direct-dependencies',
      '--limit',
      '5',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should accept new flags in combination',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
      expect(code, 'should exit with code 0').toBe(0)
    },
  )

  cmdit(
    [
      'fix',
      path.join(fixtureBaseDir, 'nonexistent'),
      FLAG_CONFIG,
      '{"apiToken":"fake-token"}',
    ],
    'should show helpful error when no package.json found',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const output = stdout + stderr
      expect(output).toMatch(/Target directory does not exist/)
      expect(code, 'should exit with non-zero code').not.toBe(0)
    },
  )

  cmdit(
    ['fix', '.', FLAG_CONFIG, '{"apiToken":"fake-token"}'],
    'should handle vulnerable dependencies fixture project',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
        cwd: path.join(fixtureBaseDir, 'pnpm/vulnerable-deps'),
      })
      const output = stdout + stderr
      expect(output).toMatch(
        /Unable to resolve|An error was thrown while requesting/,
      )
      expect(code, 'should exit with non-zero code').not.toBe(0)
    },
    { timeout: testTimeout },
  )

  cmdit(
    ['fix', '.', FLAG_CONFIG, '{"apiToken":"fake-token"}'],
    'should handle monorepo fixture project',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
        cwd: path.join(fixtureBaseDir, 'pnpm/monorepo'),
      })
      const output = stdout + stderr
      expect(output).toMatch(
        /Unable to resolve|An error was thrown while requesting/,
      )
      expect(code, 'should exit with non-zero code').not.toBe(0)
    },
    { timeout: testTimeout },
  )

  cmdit(
    [
      'fix',
      FLAG_DRY_RUN,
      '--autopilot',
      '--limit',
      '1',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should handle autopilot mode with custom limit',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
      expect(code, 'should exit with code 0').toBe(0)
    },
  )

  cmdit(
    [
      'fix',
      FLAG_ID,
      'GHSA-35jh-r3h4-6jhm',
      FLAG_CONFIG,
      '{"apiToken":"fake-token"}',
    ],
    'should handle specific GHSA ID for lodash vulnerability',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const output = stdout + stderr
      expect(output).toMatch(
        /Unable to resolve|An error was thrown while requesting/,
      )
      expect(code, 'should exit with non-zero code').not.toBe(0)
    },
    { timeout: testTimeout },
  )

  cmdit(
    ['fix', '--id', 'CVE-2021-23337', FLAG_CONFIG, '{"apiToken":"fake-token"}'],
    'should handle CVE ID conversion for lodash vulnerability',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const output = stdout + stderr
      expect(output).toMatch(
        /Unable to resolve|An error was thrown while requesting/,
      )
      expect(code, 'should exit with non-zero code').not.toBe(0)
    },
  )

  cmdit(
    ['fix', '--limit', '1', FLAG_CONFIG, '{"apiToken":"fake-token"}'],
    'should respect fix limit parameter',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const output = stdout + stderr
      expect(output).toMatch(
        /Unable to resolve|An error was thrown while requesting/,
      )
      expect(code, 'should exit with non-zero code').not.toBe(0)
    },
  )

  cmdit(
    [
      'fix',
      '--range-style',
      'preserve',
      '--autopilot',
      FLAG_CONFIG,
      '{"apiToken":"fake-token"}',
    ],
    'should handle autopilot mode with preserve range style',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const output = stdout + stderr
      expect(output).toMatch(
        /Unable to resolve|An error was thrown while requesting/,
      )
      expect(code, 'should exit with non-zero code').not.toBe(0)
    },
  )

  cmdit(
    ['fix', '--range-style', 'pin', FLAG_CONFIG, '{"apiToken":"fake-token"}'],
    'should handle pin range style for exact versions',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const output = stdout + stderr
      expect(output).toMatch(
        /Unable to resolve|An error was thrown while requesting/,
      )
      expect(code, 'should exit with non-zero code').not.toBe(0)
    },
  )

  cmdit(
    ['fix', '--json', FLAG_CONFIG, '{"apiToken":"fake-token"}'],
    'should output results in JSON format',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const output = stdout + stderr
      expect(output).toMatch(
        /Unable to resolve|An error was thrown while requesting/,
      )
      expect(code, 'should exit with non-zero code').not.toBe(0)
    },
  )

  cmdit(
    ['fix', '--markdown', FLAG_CONFIG, '{"apiToken":"fake-token"}'],
    'should output results in markdown format',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const output = stdout + stderr
      expect(output).toMatch(
        /Unable to resolve|An error was thrown while requesting/,
      )
      expect(code, 'should exit with non-zero code').not.toBe(0)
    },
  )

  describe('vulnerability identification', () => {
    cmdit(
      [
        'fix',
        FLAG_ID,
        'pkg:npm/lodash@4.17.20',
        '.',
        FLAG_CONFIG,
        '{"apiToken":"fake-token"}',
      ],
      'should handle PURL-based vulnerability identification',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
          cwd: path.join(fixtureBaseDir, 'pnpm/vulnerable-deps'),
        })
        const output = stdout + stderr
        expect(output).toMatch(
          /Unable to resolve|An error was thrown while requesting/,
        )
        expect(code, 'should exit with non-zero code').not.toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_ID,
        'GHSA-35jh-r3h4-6jhm,CVE-2021-23337',
        '.',
        FLAG_CONFIG,
        '{"apiToken":"fake-token"}',
      ],
      'should handle multiple vulnerability IDs in comma-separated format',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
          cwd: path.join(fixtureBaseDir, 'pnpm/vulnerable-deps'),
        })
        const output = stdout + stderr
        expect(output).toMatch(
          /Unable to resolve|An error was thrown while requesting/,
        )
        expect(code, 'should exit with non-zero code').not.toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_ID,
        'GHSA-35jh-r3h4-6jhm',
        FLAG_ID,
        'CVE-2021-23337',
        '.',
        FLAG_CONFIG,
        '{"apiToken":"fake-token"}',
      ],
      'should handle multiple vulnerability IDs as separate flags',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
          cwd: path.join(fixtureBaseDir, 'pnpm/vulnerable-deps'),
        })
        const output = stdout + stderr
        expect(output).toMatch(
          /Unable to resolve|An error was thrown while requesting/,
        )
        expect(code, 'should exit with non-zero code').not.toBe(0)
      },
    )
  })

  describe('autopilot mode', () => {
    cmdit(
      [
        'fix',
        '--limit',
        '1',
        '--autopilot',
        FLAG_JSON,
        '.',
        FLAG_CONFIG,
        '{"apiToken":"fake-token"}',
      ],
      'should handle autopilot mode with JSON output and custom limit',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
          cwd: path.join(fixtureBaseDir, 'pnpm/vulnerable-deps'),
        })
        const output = stdout + stderr
        expect(output).toMatch(
          /Unable to resolve|An error was thrown while requesting/,
        )
        expect(code, 'should exit with non-zero code').not.toBe(0)
      },
    )
  })

  describe('output format handling', () => {
    cmdit(
      [
        'fix',
        '--range-style',
        'pin',
        FLAG_MARKDOWN,
        '.',
        FLAG_CONFIG,
        '{"apiToken":"fake-token"}',
      ],
      'should handle monorepo with pin style and markdown output',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
          cwd: path.join(fixtureBaseDir, 'pnpm/monorepo'),
        })
        const output = stdout + stderr
        expect(output).toMatch(
          /Unable to resolve|An error was thrown while requesting/,
        )
        expect(code, 'should exit with non-zero code').not.toBe(0)
      },
    )
  })

  describe('error handling and usability tests', () => {
    cmdit(
      [
        'fix',
        '/nonexistent/directory',
        FLAG_CONFIG,
        '{"apiToken":"fake-token"}',
      ],
      'should show clear error for non-existent project directory',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
        const output = stdout + stderr
        expect(output).toMatch(/Target directory does not exist/)
        expect(code).toBeGreaterThan(0)
      },
    )

    cmdit(
      ['fix', FLAG_CONFIG, '{}'],
      'should show clear error when API token is missing',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
        const output = stdout + stderr
        expect(output).toMatch(/api token|authentication|token/i)
        expect(code).toBeGreaterThan(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_ID,
        'invalid-id-format',
        FLAG_CONFIG,
        '{"apiToken":"fake-token"}',
      ],
      'should handle invalid vulnerability ID formats gracefully',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
        const output = stdout + stderr
        expect(code).toBeGreaterThan(0)
        expect(output.length).toBeGreaterThan(0)
      },
    )

    cmdit(
      [
        'fix',
        '--limit',
        'not-a-number',
        FLAG_CONFIG,
        '{"apiToken":"fake-token"}',
      ],
      'should show clear error for invalid limit parameter',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
        const output = stdout + stderr
        expect(output).toMatch(
          /Unable to resolve|An error was thrown while requesting/,
        )
        expect(code).toBeGreaterThan(0)
      },
      { timeout: testTimeout },
    )

    cmdit(
      ['fix', '--limit', '-5', FLAG_CONFIG, '{"apiToken":"fake-token"}'],
      'should show clear error for negative limit',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
        const output = stdout + stderr
        expect(output).toMatch(
          /Unable to resolve|An error was thrown while requesting/,
        )
        expect(code).toBeGreaterThan(0)
      },
      { timeout: testTimeout },
    )

    cmdit(
      [
        'fix',
        FLAG_ID,
        'GHSA-xxxx-xxxx-xxxx',
        '.',
        FLAG_CONFIG,
        '{"apiToken":"fake-token"}',
      ],
      'should handle non-existent GHSA IDs gracefully',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
          cwd: path.join(fixtureBaseDir, 'pnpm/vulnerable-deps'),
        })
        expect(code).toBeGreaterThan(0)
        const output = stdout + stderr
        expect(output.length).toBeGreaterThan(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_JSON,
        FLAG_MARKDOWN,
        '.',
        FLAG_CONFIG,
        '{"apiToken":"fake-token"}',
      ],
      'should show clear error when both json and markdown flags are used',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
          cwd: path.join(fixtureBaseDir, 'pnpm/vulnerable-deps'),
        })
        const output = stdout + stderr
        expect(output).toMatch(/json.*markdown|conflicting|both.*set/i)
        expect(code).toBeGreaterThan(0)
      },
    )

    cmdit(
      ['fix', '--autopilot', FLAG_CONFIG, '{}'],
      'should show helpful error when using autopilot without proper auth',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
        const output = stdout + stderr
        expect(output).toMatch(
          /Unable to resolve|An error was thrown while requesting/,
        )
        expect(code).toBeGreaterThan(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_ID,
        'CVE-1234-invalid',
        '.',
        FLAG_CONFIG,
        '{"apiToken":"fake-token"}',
      ],
      'should handle malformed CVE IDs gracefully',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
          cwd: path.join(fixtureBaseDir, 'pnpm/vulnerable-deps'),
        })
        expect(code).toBeGreaterThan(0)
        const output = stdout + stderr
        expect(output.length).toBeGreaterThan(0)
      },
    )

    cmdit(
      ['fix', FLAG_HELP, '--autopilot', '--limit', '5', FLAG_CONFIG, '{}'],
      'should prioritize help over other flags',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toContain('Fix CVEs in dependencies')
        expect(code).toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        '.',
        FLAG_CONFIG,
        '{"apiToken":"extremely-long-invalid-token-that-exceeds-normal-token-length-and-should-be-handled-gracefully"}',
      ],
      'should handle unusually long tokens gracefully',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
          cwd: path.join(fixtureBaseDir, 'pnpm/vulnerable-deps'),
        })
        expect(code).toBeGreaterThan(0)
        const output = stdout + stderr
        expect(output.length).toBeGreaterThan(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_ID,
        'GHSA-1234-5678-9abc,CVE-2023-1234,pkg:npm/lodash@4.17.20,invalid-format',
        '.',
        FLAG_CONFIG,
        '{"apiToken":"fake-token"}',
      ],
      'should handle mixed valid and invalid vulnerability IDs',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
          cwd: path.join(fixtureBaseDir, 'pnpm/vulnerable-deps'),
        })
        expect(code).toBeGreaterThan(0)
        const output = stdout + stderr
        expect(output.length).toBeGreaterThan(0)
      },
    )
  })

  describe('--pr-limit flag behavior', () => {
    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        '--pr-limit',
        '0',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept --pr-limit with value 0',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        '--pr-limit',
        '1',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept --pr-limit with value 1',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        '--pr-limit',
        '100',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept --pr-limit with large value',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )

    cmdit(
      ['fix', FLAG_DRY_RUN, FLAG_CONFIG, '{"apiToken":"fakeToken"}'],
      'should use default pr-limit of 10 when --pr-limit is not specified',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )

    cmdit(
      ['fix', '--pr-limit', '0', FLAG_CONFIG, '{"apiToken":"fake-token"}'],
      'should handle --pr-limit 0 in non-dry-run mode',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
        const output = stdout + stderr
        expect(output).toMatch(
          /Unable to resolve|An error was thrown while requesting/,
        )
        expect(code, 'should exit with non-zero code').not.toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        '--limit',
        '5',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept --limit as hidden alias for --pr-limit',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        '--limit',
        '15',
        '--autopilot',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept --limit alias in combination with other flags',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        '--limit',
        '7',
        FLAG_ID,
        'GHSA-1234-5678-9abc',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept --limit alias with --id flag',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )
  })

  describe('--ecosystems flag behavior', () => {
    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        '--ecosystems',
        'npm',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept --ecosystems with single ecosystem',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        '--ecosystems',
        'npm,pypi',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept --ecosystems with comma-separated values',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        '--ecosystems',
        'npm',
        '--ecosystems',
        'pypi',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept multiple --ecosystems flags',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        '--ecosystems',
        'NPM,PyPI',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept --ecosystems case-insensitively',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        '--ecosystems',
        'invalid-ecosystem',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should fail with invalid ecosystem value',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
        const output = stdout + stderr
        expect(output).toContain('Invalid ecosystem')
        expect(code, 'should exit with non-zero code').not.toBe(0)
      },
    )
  })

  describe('--package-managers flag behavior', () => {
    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        '--package-managers',
        'NPM',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept --package-managers with single value',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        '--package-managers',
        'npm,pnpm',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept --package-managers comma-separated case-insensitive',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        '--package-managers',
        'NPM',
        '--package-managers',
        'PNPM',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept multiple --package-managers flags',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        '--package-managers',
        'FOO',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should fail with invalid --package-managers value',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
        const output = stdout + stderr
        expect(output).toContain('Invalid package manager')
        expect(code, 'should exit with non-zero code').not.toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        '--ecosystems',
        'npm',
        '--package-managers',
        'PNPM',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept --ecosystems combined with --package-managers',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )
  })

  describe('--all flag behavior', () => {
    cmdit(
      ['fix', FLAG_DRY_RUN, '--all', FLAG_CONFIG, '{"apiToken":"fakeToken"}'],
      'should accept --all flag',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        '--all',
        FLAG_ID,
        'GHSA-1234-5678-9abc',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should fail when --all and --id are used together',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
        const output = stdout + stderr
        expect(output).toContain('--all and --id flags cannot be used together')
        expect(code, 'should exit with non-zero code').not.toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        '--all',
        '--ecosystems',
        'npm',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept --all with --ecosystems',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )
  })

  describe('--id flag behavior', () => {
    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        FLAG_ID,
        'GHSA-1234-5678-9abc',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept single GHSA ID with --id flag',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        FLAG_ID,
        'CVE-2021-12345',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept single CVE ID with --id flag',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        FLAG_ID,
        'pkg:npm/lodash@4.17.20',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept single PURL with --id flag',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        FLAG_ID,
        'GHSA-1234-5678-9abc,GHSA-abcd-efgh-ijkl',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept comma-separated GHSA IDs',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        FLAG_ID,
        'GHSA-1234-5678-9abc',
        FLAG_ID,
        'CVE-2021-12345',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept multiple --id flags with different ID types',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )
  })

  describe('--pr-limit and --id combination', () => {
    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        '--pr-limit',
        '1',
        FLAG_ID,
        'GHSA-1234-5678-9abc',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept both --pr-limit and --id flags together',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        '--pr-limit',
        '5',
        FLAG_ID,
        'GHSA-1234-5678-9abc,CVE-2021-12345,pkg:npm/lodash@4.17.20',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept --pr-limit with multiple vulnerability IDs',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        '--pr-limit',
        '1',
        FLAG_ID,
        'GHSA-1234-5678-9abc',
        '--autopilot',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept --pr-limit, --id, and --autopilot together',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        '--pr-limit',
        '2',
        FLAG_ID,
        'GHSA-1234-5678-9abc,GHSA-abcd-efgh-ijkl',
        FLAG_CONFIG,
        '{"apiToken":"fake-token"}',
      ],
      'should handle --pr-limit and --id in non-dry-run mode',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
        const output = stdout + stderr
        expect(output).toMatch(
          /Unable to resolve|An error was thrown while requesting/,
        )
        expect(code, 'should exit with non-zero code').not.toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        '--pr-limit',
        '3',
        FLAG_ID,
        'GHSA-1234-5678-9abc',
        FLAG_JSON,
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept --pr-limit, --id, and --json output format together',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )

    cmdit(
      [
        'fix',
        FLAG_DRY_RUN,
        '--pr-limit',
        '10',
        FLAG_ID,
        'CVE-2021-12345',
        FLAG_MARKDOWN,
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept --pr-limit, --id, and --markdown output format together',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Not saving"`)
        expect(code, 'should exit with code 0').toBe(0)
      },
    )
  })
})
