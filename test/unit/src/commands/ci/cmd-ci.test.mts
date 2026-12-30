import { describe, expect, it } from 'vitest'

import constants, {
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
} from '../../../../../src/constants.mts'
import { cmdit, spawnSocketCli } from '../../../../utils.mts'

describe('socket ci', async () => {
  const { binCliPath } = constants

  it('rejects two bases even when blocking is disabled', async () => {
    const result = await spawnSocketCli(binCliPath, [
      'ci',
      '--disable-blocking',
      '--dry-run',
      '--base-scan-id',
      'base',
      '--base-commit-sha',
      'a'.repeat(40),
    ])
    expect(result.code).toBe(2)
    expect(result.stderr).toContain(
      'Use either --base-scan-id or --base-commit-sha.',
    )
  })

  it.each([
    ['--base-scan-id', '  ', 'full scan ID'],
    ['--base-commit-sha', 'HEAD', 'full Git commit SHA'],
    ['--baseline-strategy', 'newest', 'must be pr-base or repo-head'],
  ])('rejects invalid %s values', async (flag, value, message) => {
    const result = await spawnSocketCli(binCliPath, [
      'ci',
      flag,
      value,
      '--dry-run',
    ])
    expect(result.code).toBe(2)
    expect(result.stderr).toContain(message)
  })

  it('requires --reach to set a severity, even with blocking off', async () => {
    const result = await spawnSocketCli(binCliPath, [
      'ci',
      '--dry-run',
      '--disable-blocking',
      '--reach-min-severity',
      'high',
    ])
    expect(result.code).toBe(2)
    expect(result.stderr).toContain('--reach-min-severity requires --reach')
  })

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
        "Run \`socket scan create --report\`. Fail on an unhealthy scan.

          Usage
            $ socket ci [options]

          Options
            --auto-manifest     Run \`socket manifest auto\` before the scan.
            --base-commit-sha   Compare with the latest scan for this commit or its nearest scanned parent.
            --baseline-strategy  Choose the automatic PR baseline: pr-base (default) or repo-head.
            --base-scan-id      Compare with this full scan ID.
            --branch            Set the scan branch.
            --commit-sha        Set the scan commit.
            --default-branch    Mark the default branch. Use --no-default-branch to keep the current head.
            --disable-blocking  Exit 0 for findings and system errors. Usage errors still fail.
            --disable-ignore    Ignore no PR comments and do not show @SocketSecurity ignore instructions.
            --enable-gitlab-security  Write a GitLab Dependency Scanning report
            --excluded-ecosystems  Skip manifest types, even named files. Use a JSON array, commas or repeated flags. Conflicts with --uv-members and --bazel.
            --exclude-paths     Skip files in scans and reach checks. Globs start at each --sub-path or the working directory.
            --exit-code-on-api-error  Exit code for Socket API errors (default: 3). Ignored with --disable-blocking.
            --force-scan        Scan a PR even if no package files changed.
            --gitlab-security-file  Output path for the GitLab Dependency Scanning report
            --ignore-authorization  Authorization policy for PR ignore commands: enforce (default), strict, or off.
            --include-dirs      Scan skipped folder names at any depth. Repeat or use commas. Ignore rules and --exclude-paths still apply.
            --include-module-folders  Search node_modules, bower_components and jspm_packages. Exclusions still apply.
            --json-file         Save the Python-compatible diff JSON to this file
            --json-format       Use python-v1 JSON for a PR or an explicit base.
            --legal             Save the Socket legal bundle, including the package license inventory
            --legal-format      Choose the legal export format: socket or fossa
            --license-file      Save the Socket license inventory to this file
            --pr-host           Set the PR host to github.com, gitlab.com or bitbucket.org.
            --pr-number         Link a PR by number. Set its host, owner, repo and base too.
            --pr-owner          Set the PR owner or group.
            --pr-repo           Set the PR repo name.
            --reach             Run full application reachability analysis
            --reach-advisories  Check GHSA or CVE IDs. Repeat or use commas. GitHub maps CVEs to GHSAs. Other IDs get unknown status. Default: all.
            --reach-analysis-memory-limit  Memory per run, e.g. 512MB or 8GB (default 8GB).
            --reach-analysis-timeout  Time per run, e.g. 90s, 10m or 1h (default 10m). Split scans can take longer.
            --reach-concurrency  Limit parallel runs. Allow --reach-analysis-memory-limit for each run.
            --reach-continue-on-analysis-errors  Use saved results on analysis errors instead of stopping. Includes early stops flagged by --reach-incomplete-analysis-as-error.
            --reach-continue-on-install-errors  Use saved results if package installation fails instead of stopping.
            --reach-continue-on-missing-lock-files  Continue if Gradle or sbt lacks a lockfile, version catalog or SBOM.
            --reach-continue-on-no-source-files  Continue if a workspace has no source files for its ecosystem.
            --reach-debug       Show detailed reachability logs.
            --reach-detailed-analysis-log-file  Write a detailed log in each workspace root.
            --reach-disable-analytics  Turn off reachability analytics and caching.
            --reach-disable-dependency-downloads  Use installed dependencies only. Missing packages count as install failures.
            --reach-disable-external-tool-checks  Disable external tool checks during reachability analysis.
            --reach-ecosystems  Check these ecosystems. Repeat or use commas. Default: all (cargo, composer, gem, golang, maven, npm, nuget, pypi).
            --reach-fallback-to-regular-scan  Run a regular scan if reachability fails. By default, the scan stops.
            --reach-incomplete-analysis-as-error  Treat unreachable results from a partial run as errors. Use --reach-continue-on-analysis-errors to keep going.
            --reach-min-severity  Minimum severity: info, low, moderate, high, critical. Default: all. Unrated issues always qualify.
            --reach-output-file  Save reach facts to a new JSON file.
            --reach-retain-facts-file  Keep .socket.facts.json after success. Delete it after review. Scans without --reach can upload stale results.
            --reach-skip-cache  Skip cached settings from past runs.
            --reach-use-npm-cdx-versions  npm only. One CycloneDX file sets versions for one package.json. Add --reach-use-only-pregenerated-sboms.
            --reach-use-only-pregenerated-sboms  Use packages from supplied SBOMs. By default, the CLI also uploads manifests to locate projects.
            --reach-version     Use this @coana-tech/cli version (default <coana-version>).
            --repo              Set the Socket repository slug.
            --report-link-file  Save the report URL to this file when available
            --report-only-full-scan  Report full-scan findings without failing the build for them.
            --sarif-file        Save findings as SARIF.
            --sarif-grouping    Group full results by instance (default) or alert.
            --sarif-reachability  Select all or reachable. Full also accepts potentially or reachable-or-potentially.
            --sarif-scope       Save a diff (default) or full reach report with --reach.
            --save-manifest-tar  Save submitted manifest and generated input files to a compressed tar.gz archive.
            --save-report       Save the JSON report, summary, report link, and CycloneDX SBOM
            --save-submitted-files-list  Write a JSON file listing submitted manifest paths relative to the scan root.
            --sbom-file         Export the head scan as CycloneDX JSON to this file
            --strict-blocking   Fail for existing blocking alerts as well as alerts introduced by this PR.
            --sub-path          Scan a folder under the root. Repeat to combine folders. Needs --workspace-name.
            --summary-file      Save the comparison summary to this file
            --support-file      Save a local JSON file for support. No logs are sent.
            --use-ci-defaults   Use folder, reach and strict settings from a trusted socket.json.
            --workspace         Set the Socket workspace for this repo.
            --workspace-name    Add a suffix to the repo slug for a separate history. Needs --sub-path.

          Check the build with the default org for your API token.
          Exit codes: 0 pass, 1 blocked, 2 bad input, 3 system error, 130 stopped.
          --disable-blocking returns 0 for findings and runtime errors only.
          --strict-blocking also checks unchanged packages for blocking alerts.
          --exit-code-on-api-error sets the code for API errors.
          --auto-manifest needs local build tools such as Gradle or sbt.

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
            'Python-compatible diff JSON requires a pull request comparison or a base.',
        },
      })
    },
  )
})

it('rejects conflicting branch flags before a scan', async () => {
  const result = await spawnSocketCli(constants.binCliPath, [
    'ci',
    '--no-default-branch',
    '--default-branch',
    '--dry-run',
  ])
  expect(result.code).toBe(2)
  expect(result.stderr).toContain(
    'Use either --default-branch or --no-default-branch.',
  )
})

it.each(['--branch', '--commit-sha', '--repo', '--workspace'])(
  'rejects a missing value for %s',
  async flag => {
    const result = await spawnSocketCli(constants.binCliPath, [
      'ci',
      flag,
      '--dry-run',
    ])
    expect(result.code).toBe(2)
    expect(result.stderr).toContain('to ' + flag)
  },
)
