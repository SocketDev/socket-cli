import { once } from 'node:events'
import { createServer } from 'node:http'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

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

describe('socket fix', () => {
  const { binCliPath } = constants

  it('rejects unknown flags before running a fix', async () => {
    const { code, stderr } = await spawnSocketCli(binCliPath, [
      'fix',
      '--unknown-fix-option',
      FLAG_CONFIG,
      '{}',
    ])
    expect(code).toBe(2)
    expect(stderr).toContain('--unknown-fix-option')
  })

  it('exits when the API rejects the organization lookup', async () => {
    const requests: string[] = []
    const api = createServer((req, res) => {
      requests.push(req.url ?? '')
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'Invalid API token' } }))
    })
    api.listen(0, '127.0.0.1')
    try {
      await once(api, 'listening')
      const address = api.address()
      if (!address || typeof address === 'string') {
        throw new Error('Expected an ephemeral TCP port')
      }
      const apiBaseUrl = `http://127.0.0.1:${address.port}/v0/`
      const result = await spawnSocketCli(
        binCliPath,
        [
          'fix',
          FLAG_CONFIG,
          JSON.stringify({ apiBaseUrl, apiToken: 'fake-token' }),
        ],
        {
          env: {
            SOCKET_CLI_API_BASE_URL: apiBaseUrl,
            SOCKET_CLI_API_PROXY: '',
            NO_PROXY: '127.0.0.1',
          },
        },
      )
      expect(requests).toEqual(['/v0/organizations'])
      expect(result.code).toBeGreaterThan(0)
      expect(result.stderr).toMatch(/Unable to resolve/)
    } finally {
      await new Promise<void>((resolve, reject) => {
        api.close(error => (error ? reject(error) : resolve()))
      })
    }
  })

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
            --allow-overrides   Force a fix outside the parent\\u2019s version range when needed. Test the parent after the change. Supports npm, pnpm, Yarn and Rush.
            --autopilot         Enable auto-merge for pull requests that Socket opens.
                                See GitHub documentation (https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-auto-merge-for-pull-requests-in-your-repository) for managing auto-merge for pull requests in your repository.
            --debug             Enable debug logging in the Coana-based Socket Fix CLI invocation.
            --disable-external-tool-checks  Disable external tool checks during fix analysis.
            --dynamic-sbom-inference  Build a Socket facts SBOM per Gradle, sbt, Maven or .NET root. Match fixes to affected projects, then remove generated files.
            --dynamic-sbom-inference-build-timeout  With --dynamic-sbom-inference: set a time limit per build root (90s, 10m or 1h). Use 0 for no limit. Default: 600s, or 1200s for reach with reachability.build set to "compile".
            --dynamic-sbom-inference-continue-on-resolution-errors  With --dynamic-sbom-inference, skip failed builds and builds they block. Coana and CLI errors still stop the run.
            --dynamic-sbom-inference-ecosystems  With --dynamic-sbom-inference, build facts only for these ecosystems. Repeat or use commas. Others keep their manifests. Default: all (maven (Gradle, Maven, and sbt) and nuget (.NET)).
            --dynamic-sbom-inference-ignore-unresolved  With --dynamic-sbom-inference, warn and omit unresolved dependencies. Overrides socket.json. Builds that fail to load still stop the scan.
            --dynamic-sbom-inference-skip-tooling  With --dynamic-sbom-inference: Skip build tools such as plugins and SDKs. Overrides socket.json.
            --ecosystems        Limit fixes to these ecosystems. Use spaces or commas. Case does not matter. Default: all.
            --exclude-paths     Skip uploads and fixes for matching paths. Use pgdata at the root or **/pgdata at any depth. Repeat or use commas. No ! patterns.
            --fix-version       Use this @coana-tech/cli version (default <coana-version>).
            --id                Pick fixes by ID:
                                    - GHSA IDs (https://docs.github.com/en/code-security/security-advisories/working-with-global-security-advisories-from-the-github-advisory-database/about-the-github-advisory-database#about-ghsa-ids) (e.g., GHSA-xxxx-xxxx-xxxx)
                                    - CVE IDs (https://cve.mitre.org/cve/identifiers/) (e.g., CVE-2026-1234) \\u2192 GHSA
                                    - PURLs (https://github.com/package-url/purl-spec) (e.g., pkg:npm/package@1.0.0) \\u2192 GHSA
                                    Repeat --id or use commas. Cannot pair with --all.
            --include           Include workspaces by glob. Repeat or use commas.
            --json              Output as JSON
            --markdown          Output as Markdown
            --minimum-release-age  Set the minimum age of upgrades, e.g. 1h, 2d or 3w.
            --no-apply-fixes    Preview local upgrades. Use --output-file to save the list.
            --no-major-updates  Skip major upgrades for direct and indirect dependencies.
            --output-file       Save upgrades as JSON.
            --package-managers  Filter by package manager, e.g. NPM, YARN or MAVEN. Use spaces or commas. Case does not matter. Both this and --ecosystems must match.
            --pr-limit          Limit PRs in CI (default 10). Ignored locally.
            --range-style       Keep the range style (preserve, default) or use an exact version (pin).
            --show-affected-direct-dependencies  Show which direct dependencies bring in vulnerable packages and how to update them.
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
      ['fix', FLAG_HELP, '--autopilot', '--limit', '5', FLAG_CONFIG, '{}'],
      'should prioritize help over other flags',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toContain('Fix CVEs in dependencies')
        expect(code).toBe(0)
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
        'bun',
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      'should accept Bun as the selected package manager',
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
