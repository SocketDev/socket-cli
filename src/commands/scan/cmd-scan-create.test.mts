import path from 'node:path'

import { describe, expect, it } from 'vitest'

import constants, {
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
  FLAG_JSON,
  FLAG_MARKDOWN,
  FLAG_ORG,
} from '../../../src/constants.mts'
import { cmdit, spawnSocketCli, testPath } from '../../../test/utils.mts'

const fixtureBaseDir = path.join(testPath, 'fixtures/commands/scan/create')

describe('socket scan create', async () => {
  const { binCliPath } = constants

  const uvFixture = path.join(testPath, 'fixtures/commands/scan/uv-workspace')
  const uvBaseArgs = [
    'scan',
    'create',
    '--cwd',
    uvFixture,
    '--org',
    'test-org',
    '--repo',
    'test-repo',
    '--branch',
    'main',
    '--dry-run',
    '--no-interactive',
    FLAG_CONFIG,
    '{}',
  ]

  it(
    'accepts uv member directories as targets',
    { timeout: 30_000 },
    async () => {
      const result = await spawnSocketCli(binCliPath, [
        ...uvBaseArgs,
        '--uv-members',
        'packages/api',
        'packages/other',
      ])
      expect(result.code).toBe(0)
      expect(result.stdout).toContain('[DryRun]: Bailing now')
    },
  )

  it.each([
    {
      args: ['--uv-members', 'packages/missing'],
      error: 'directory inside --cwd',
    },
    {
      args: ['--uv-members', '..'],
      error: 'directory inside --cwd',
    },
    {
      args: ['--uv-members', 'packages'],
      error: 'requires a pyproject.toml in every TARGET',
    },
    {
      args: ['--uv-members', 'packages/api', '--auto-manifest'],
      error: 'cannot be combined',
    },
    {
      args: ['--uv-members', 'packages/api', '--dynamic-sbom-inference'],
      error: 'cannot be combined',
    },
  ])(
    'rejects invalid uv member options: $args',
    { timeout: 30_000 },
    async ({ args, error }) => {
      const result = await spawnSocketCli(binCliPath, [...uvBaseArgs, ...args])
      expect(result.code).not.toBe(0)
      expect(result.stdout + result.stderr).toContain(error)
    },
  )

  const bazelFixture = path.join(
    testPath,
    'fixtures/commands/scan/bazel-workspace',
  )
  const bazelBaseArgs = uvBaseArgs.map(a =>
    a === uvFixture ? bazelFixture : a,
  )

  it(
    'scans Bazel targets from the workspace root, whatever socket.json says of --auto-manifest',
    { timeout: 30_000 },
    async () => {
      const result = await spawnSocketCli(binCliPath, [
        ...bazelBaseArgs,
        '--bazel',
        '.',
        '--',
        '//app/...',
        '-//app/legacy/...',
      ])
      expect(result.code).toBe(0)
      expect(result.stdout).toContain('[DryRun]: Bailing now')
    },
  )

  it(
    'takes a declared short flag with its value before `--` in a Bazel scan',
    { timeout: 30_000 },
    async () => {
      const withoutBranch = bazelBaseArgs.filter(
        (a, i, all) => a !== '--branch' && all[i - 1] !== '--branch',
      )
      const result = await spawnSocketCli(binCliPath, [
        ...withoutBranch,
        '--bazel',
        '-b=main',
        '.',
        '--',
        '//app/...',
      ])
      expect(result.code).toBe(0)
      expect(result.stdout).toContain('[DryRun]: Bailing now')
    },
  )

  it(
    'rejects a Bazel workspace root outside the working directory',
    { timeout: 30_000 },
    async () => {
      const result = await spawnSocketCli(binCliPath, [
        ...bazelBaseArgs.map(a =>
          a === bazelFixture ? path.join(bazelFixture, 'app') : a,
        ),
        '--bazel',
        '..',
        '--',
        '//app/...',
      ])
      expect(result.code).not.toBe(0)
      expect(result.stdout + result.stderr).toContain(
        'a Bazel workspace root inside the working directory',
      )
    },
  )

  it.each([
    {
      args: ['--bazel', 'app', '--', '//app/...'],
      error: 'a Bazel workspace root inside the working directory',
    },
    {
      args: ['--bazel', '//app/...', '.', '--', '//lib/...'],
      error: 'a Bazel workspace root inside the working directory',
    },
    {
      args: ['--bazel', '--auto-manifest', '.', '--', '//app/...'],
      error: 'cannot be combined',
    },
    {
      args: ['--bazel', '--exclude-paths', 'app', '.', '--', '//app/...'],
      error: 'instead of --exclude-paths',
    },
    { args: ['--bazel', '.'], error: 'target patterns to scan after `--`' },
    {
      args: ['--bazel', '-//app/legacy/...', '.', '--', '//app/...'],
      error: 'is read as flags',
    },
    {
      args: ['--bazel', '-app/legacy/...', '.', '--', '//app/...'],
      error: 'is read as flags',
    },
    // A pattern of letters only is no short flag the command declares.
    {
      args: ['--bazel', '-app', '.', '--', '//...'],
      error: 'is read as flags',
    },
  ])(
    'rejects invalid Bazel scan options: $args',
    { timeout: 30_000 },
    async ({ args, error }) => {
      const result = await spawnSocketCli(binCliPath, [
        ...bazelBaseArgs,
        ...args,
      ])
      expect(result.code).not.toBe(0)
      expect(result.stdout + result.stderr).toContain(error)
    },
  )

  cmdit(
    ['scan', 'create', FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`
        "Create a new Socket scan and report

          Usage
            $ socket scan create [options] [TARGET...]

          API Token Requirements
            - Quota: 1 unit
            - Permissions: full-scans:create

          Options
            --auto-manifest     Run \`socket manifest auto\` before collecting manifest files, which generates them for ecosystems that need their build tool to resolve dependencies, such as Scala, Gradle, and Kotlin. See \`socket manifest auto --help\`. For Gradle, sbt, Maven and .NET, --dynamic-sbom-inference generates a Socket facts SBOM per build root instead.
            --branch            Branch name
            --commit-hash       Commit hash
            --commit-message    Commit message
            --committers        Committers
            --cwd               working directory, defaults to process.cwd()
            --default-branch    Set the default branch of the repository to the branch of this full-scan. Should only need to be done once, for example for the "main" or "master" branch.
            --dynamic-sbom-inference  For Gradle, sbt, Maven and .NET: generate a Socket facts SBOM (produced directly by each package manager) per independent build root, instead of one synthetic root. Combine with --reach to split the reachability analysis per project/module.
            --dynamic-sbom-inference-build-timeout  With --dynamic-sbom-inference: set the timeout for each build root's build tool runs, taken together, as a whole number of seconds (e.g. 1800), optionally followed by s, m or h. A root that runs past it fails, and 0 means no timeout. Defaults to 600, or 1200 on a reachability scan of a root whose socket.json sets reachability.build to "compile".
            --dynamic-sbom-inference-continue-on-resolution-errors  With --dynamic-sbom-inference: leave out a build root whose own build fails, and the build roots it holds back, instead of aborting; they get no Socket facts. Other build roots, including builds of their own beneath it, are still built. A failure of Coana or the CLI still aborts.
            --dynamic-sbom-inference-ecosystems  With --dynamic-sbom-inference: generate Socket facts only for these ecosystems, as either a comma separated value or as multiple flags; the others keep their manifest files as they are. Supported: maven (Gradle, Maven, and sbt) and nuget (.NET). Defaults to all of them.
            --dynamic-sbom-inference-ignore-unresolved  With --dynamic-sbom-inference: warn on unresolved dependencies instead of failing the build (unresolved deps are not emitted to the facts files); overrides each build's socket.json setting. A build that cannot be loaded, for example over a missing imported Maven BOM, still fails.
            --exclude-paths     List of glob patterns to exclude from the scan, including SCA/SBOM manifest discovery and (when --reach is enabled) full application reachability analysis. Patterns are anchored micromatch globs matched relative to the Socket scan root, which is the command working directory (\`--cwd\` if set), not the reachability target: \`tests\` matches only \`<cwd>/tests\`; use \`**/tests\` to match at any depth. Negation patterns (\`!path\`) are not supported. Accepts a comma-separated value or multiple flags. An excluded JVM build module or .NET project is not analysed as a project of its own, but where a project that is not excluded depends on it, its code is analysed as part of that project. A build module or project outside the scan root cannot be excluded.
            --interactive       Allow for interactive elements, asking for input. Use --no-interactive to prevent any input questions,
                                defaulting them to cancel/no.
            --json              Output as JSON
            --markdown          Output as Markdown
            --org               Force override the organization slug, overrides the default org from config
            --pull-request      Pull request number
            --reach             Run full application reachability analysis
            --read-only         Similar to --dry-run except it can read from remote, stops before it would create an actual report
            --repo              Repository name
            --report            Wait for the scan creation to complete, then basically run \`socket scan report\` on it
            --report-level      Which policy level alerts should be reported (default 'error')
            --set-as-alerts-page  When true and if this is the "default branch" then this Scan will be the one reflected on your alerts page. See help for details. Defaults to true.
            --tmp               Set the visibility (true/false) of the scan in your dashboard.
            --uv-members        Scan each TARGET directory as a uv project, using the versions pinned in its uv.lock or its workspace root uv.lock. Uploads a CycloneDX dependency graph per TARGET in place of manifest discovery, including all extras and dependency groups. Requires uv on PATH; standalone builds use SOCKET_CLI_UV_PATH.
            --workspace         The workspace in the Socket Organization that the repository is in to associate with the full scan.

          Reachability Options (when --reach is used)
            --reach-advisories  List of advisories to run reachability analysis for, as GHSA or CVE IDs, either as a comma separated value or as multiple flags. CVE IDs are converted to GHSA IDs through the GitHub API. Vulnerabilities from other advisories get unknown reachability. Defaults to all advisories.
            --reach-analysis-memory-limit  The maximum memory for the reachability analysis as a whole number optionally followed by MB or GB (e.g. 512MB, 8GB). The default is 8GB.
            --reach-analysis-timeout  Set the timeout for the reachability analysis as a whole number optionally followed by s, m or h (e.g. 90s, 10m, 1h). Defaults to 10m. Split analysis runs may cause the total scan time to exceed this timeout significantly.
            --reach-concurrency  Set the maximum number of concurrent reachability analysis runs. It is recommended to choose a concurrency level that ensures each analysis run has at least the --reach-analysis-memory-limit amount of memory available.
            --reach-continue-on-analysis-errors  Continue reachability analysis when errors occur (timeouts, OOM, parse errors, etc.), falling back to precomputed reachability results. By default, the CLI halts on analysis errors. With --reach-incomplete-analysis-as-error, an unreachable verdict from an analysis that stopped early is an error too.
            --reach-continue-on-install-errors  Continue reachability analysis when package installation fails, falling back to precomputed reachability results. By default, the CLI halts on installation errors.
            --reach-continue-on-missing-lock-files  Continue reachability analysis when a Gradle or SBT project is missing its lock file (or version catalog / pre-generated SBOM). By default, the CLI halts.
            --reach-continue-on-no-source-files  Continue reachability analysis when a workspace contains no source files for its ecosystem. By default, the CLI halts.
            --reach-debug       Enable debug mode for reachability analysis. Provides verbose logging from the reachability CLI.
            --reach-detailed-analysis-log-file  A log file with detailed analysis logs is written to root of each analyzed workspace.
            --reach-disable-analytics  Disable reachability analytics sharing with Socket. Also disables caching-based optimizations.
            --reach-disable-dependency-downloads  Only analyze dependencies that are already installed (e.g. in the project's .venv, vendor directory or module cache). Missing dependencies count as installation failures.
            --reach-disable-external-tool-checks  Disable external tool checks during reachability analysis.
            --reach-ecosystems  List of ecosystems to conduct reachability analysis on, as either a comma separated value or as multiple flags. Supported: cargo, composer, gem, golang, maven, npm, nuget, pypi. Defaults to all supported ecosystems.
            --reach-fallback-to-regular-scan  If reachability analysis fails, continue with a regular SCA scan (without reachability results) instead of halting. By default, the CLI halts on reachability errors.
            --reach-incomplete-analysis-as-error  An analysis that stops early (e.g. at --reach-analysis-timeout or --reach-analysis-memory-limit) can report a vulnerability unreachable because it found no path before it stopped. Report such a vulnerability as an analysis error instead. Analysis errors halt the scan unless --reach-continue-on-analysis-errors is set.
            --reach-retain-facts-file  Keep the \`.socket.facts.json\` reachability report that the analysis writes to the scan directory instead of deleting it after a successful scan. Delete it once inspected: later reachability scans ignore it, but a scan without --reach uploads it as an SBOM carrying stale reachability results.
            --reach-skip-cache  Skip caching-based optimizations. By default, the reachability analysis will use cached configurations from previous runs to speed up the analysis.
            --reach-use-only-pregenerated-sboms  When using this option, the scan is created based only on pre-generated CDX and SPDX files in your project.
            --reach-version     Override the version of @coana-tech/cli used for reachability analysis. Default: <coana-version>.

          Uploads the specified dependency manifest files for Go, Gradle, JavaScript,
          Kotlin, Python, and Scala. Files like "package.json" and "requirements.txt".
          If any folder is specified, the ones found in there recursively are uploaded.

          Details on TARGET:

          - Defaults to the current dir (cwd) if none given
          - Multiple targets can be specified
          - If a target is a file, only that file is checked
          - If it is a dir, the dir is scanned for any supported manifest files
          - Dirs MUST be within the current dir (cwd), you can use --cwd to change it
          - Supports globbing such as "**/package.json", "**/requirements.txt", etc.
          - Ignores any file specified in your project's ".gitignore"
          - Also a sensible set of default ignores from the "ignore-by-default" module

          The --repo and --branch flags tell Socket to associate this Scan with that
          repo/branch. The names will show up on your dashboard on the Socket website.

          Note: for a first run you probably want to set --default-branch to indicate
                the default branch name, like "main" or "master".

          The "alerts page" (https://socket.dev/dashboard/org/YOURORG/alerts) will show
          the results from the last scan designated as the "pending head" on the branch
          configured on Socket to be the "default branch". When creating a scan the
          --set-as-alerts-page flag will default to true to update this. You can prevent
          this by using --no-set-as-alerts-page. This flag is ignored for any branch that
          is not designated as the "default branch". It is disabled when using --tmp.

          You can use \`socket scan setup\` to configure certain repo flag defaults.

          Examples
            $ socket scan create
            $ socket scan create ./proj --json
            $ socket scan create --repo=test-repo --branch=main ./package.json
            $ socket scan create --uv-members ./packages/api ./packages/worker"
      `)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket scan create\`, cwd: <redacted>"
      `)

      expect(code, 'explicit help should exit with code 0').toBe(0)
      expect(stderr, 'banner includes base command').toContain(
        '`socket scan create`',
      )
    },
  )

  cmdit(
    [
      'scan',
      'create',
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
        '`socket scan create` takes --dynamic-sbom-inference-ignore-unresolved, with --dynamic-sbom-inference, in place of --ignore-unresolved.',
      )
      expect(code, 'should exit with non-zero code').not.toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'target',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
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
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket scan create\`, cwd: <redacted>"
      `)

      expect(code, 'dry-run should exit with code 0 if input ok').toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'target',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach-disable-analytics',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should fail when --reach-disable-analytics is used without --reach',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const output = stdout + stderr
      expect(output).toContain(
        'Reachability analysis flags require --reach to be enabled',
      )
      expect(output).toContain('add --reach flag to use --reach-* options')
      expect(
        code,
        'should exit with non-zero code when validation fails',
      ).not.toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'target',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach-debug',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should fail when --reach-debug is used without --reach',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const output = stdout + stderr
      expect(output).toContain(
        'Reachability analysis flags require --reach to be enabled',
      )
      expect(output).toContain('add --reach flag to use --reach-* options')
      expect(
        code,
        'should exit with non-zero code when validation fails',
      ).not.toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'target',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach-retain-facts-file',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should fail when --reach-retain-facts-file is used without --reach',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const output = stdout + stderr
      expect(output).toContain(
        'Reachability analysis flags require --reach to be enabled',
      )
      expect(output).toContain('add --reach flag to use --reach-* options')
      expect(
        code,
        'should exit with non-zero code when validation fails',
      ).not.toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'target',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach-fallback-to-regular-scan',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should fail when --reach-fallback-to-regular-scan is used without --reach',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const output = stdout + stderr
      expect(output).toContain(
        'Reachability analysis flags require --reach to be enabled',
      )
      expect(output).toContain('add --reach flag to use --reach-* options')
      expect(
        code,
        'should exit with non-zero code when validation fails',
      ).not.toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'target',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach-disable-analysis-splitting',
      '--reach-enable-analysis-splitting',
      '--reach-lazy-mode',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should succeed when deprecated no-op reach flags are used without --reach',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(
        code,
        'should exit with code 0 for the deprecated no-op flags',
      ).toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'target',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--dynamic-sbom-inference',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should succeed when --dynamic-sbom-inference is used without --reach',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(stdout + stderr).not.toContain(
        'Reachability analysis flags require --reach to be enabled',
      )
      expect(
        code,
        'should exit with code 0 since it is not a reachability modifier',
      ).toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'target',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--dynamic-sbom-inference',
      '--dynamic-sbom-inference-ecosystems',
      'Maven,NuGet',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should succeed when --dynamic-sbom-inference-ecosystems selects supported ecosystems without --reach',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(code).toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'target',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--exclude-paths',
      'tests',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should succeed when --exclude-paths is used without --reach',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(
        code,
        'should exit with code 0 when --exclude-paths is used standalone',
      ).toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'target',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--exclude-paths',
      '!tests/keep',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should reject --exclude-paths negation patterns',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const output = stdout + stderr
      expect(output).toContain(
        "--exclude-paths does not support negation patterns. Got: '!tests/keep'.",
      )
      expect(code, 'should exit with non-zero code').not.toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'target',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach-analysis-memory-limit',
      '8192',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should succeed when --reach-analysis-memory-limit is used with default value without --reach',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(code, 'should exit with code 0 when using default value').toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'target',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach-analysis-memory-limit',
      '8GB',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should succeed when --reach-analysis-memory-limit equals the default in a different unit (8GB) without --reach',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(code, 'should treat 8GB as the default 8192MB').toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'target',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach-analysis-timeout',
      '0',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should succeed when --reach-analysis-timeout is the zero/omit sentinel without --reach',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(code, 'should treat 0 as the default (omit) timeout').toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'target',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach-analysis-memory-limit',
      '4096',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should fail when --reach-analysis-memory-limit is used with non-default value without --reach',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const output = stdout + stderr
      expect(output).toContain(
        'Reachability analysis flags require --reach to be enabled',
      )
      expect(output).toContain('add --reach flag to use --reach-* options')
      expect(
        code,
        'should exit with non-zero code when validation fails',
      ).not.toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'target',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach-analysis-timeout',
      '3600',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should fail when --reach-analysis-timeout is used without --reach',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const output = stdout + stderr
      expect(output).toContain(
        'Reachability analysis flags require --reach to be enabled',
      )
      expect(output).toContain('add --reach flag to use --reach-* options')
      expect(
        code,
        'should exit with non-zero code when validation fails',
      ).not.toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'target',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach-ecosystems',
      'npm',
      '--reach-ecosystems',
      'pypi',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should fail when --reach-ecosystems is used without --reach',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const output = stdout + stderr
      expect(output).toContain(
        'Reachability analysis flags require --reach to be enabled',
      )
      expect(output).toContain('add --reach flag to use --reach-* options')
      expect(
        code,
        'should exit with non-zero code when validation fails',
      ).not.toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'test/fixtures/commands/scan/simple-npm',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach',
      '--reach-disable-analytics',
      '--reach-analysis-memory-limit',
      '4096',
      '--reach-analysis-timeout',
      '3600',
      '--reach-ecosystems',
      'npm',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should succeed when reachability options are used with --reach',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(code, 'should exit with code 0 when all flags are valid').toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'target',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach-exclude-paths',
      'node_modules',
      '--reach-exclude-paths',
      'dist',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should fail when --reach-exclude-paths is used without --reach',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const output = stdout + stderr
      expect(output).toContain(
        'Reachability analysis flags require --reach to be enabled',
      )
      expect(output).toContain('add --reach flag to use --reach-* options')
      expect(
        code,
        'should exit with non-zero code when validation fails',
      ).not.toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'test/fixtures/commands/scan/simple-npm',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach',
      '--reach-disable-analytics',
      '--reach-analysis-memory-limit',
      '4096',
      '--reach-analysis-timeout',
      '3600',
      '--reach-ecosystems',
      'npm',
      '--reach-exclude-paths',
      'node_modules',
      '--reach-exclude-paths',
      'dist',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should succeed when all reachability options including reachExcludePaths are used with --reach',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(code, 'should exit with code 0 when all flags are valid').toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'test/fixtures/commands/scan/simple-npm',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach',
      '--reach-ecosystems',
      'npm,pypi,cargo',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should succeed when --reach-ecosystems is used with comma-separated values',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(
        code,
        'should exit with code 0 when comma-separated values are used',
      ).toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'test/fixtures/commands/scan/simple-npm',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach',
      '--exclude-paths',
      'tests',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should succeed when --exclude-paths is used with --reach',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(code, 'should exit with code 0 when all flags are valid').toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'test/fixtures/commands/scan/simple-npm',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach',
      '--reach-fallback-to-regular-scan',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should succeed when --reach-fallback-to-regular-scan is used with --reach',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(code, 'should exit with code 0 when all flags are valid').toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'test/fixtures/commands/scan/simple-npm',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach',
      '--reach-exclude-paths',
      'node_modules,dist,build',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should succeed when --reach-exclude-paths is used with comma-separated values',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(
        code,
        'should exit with code 0 when comma-separated values are used',
      ).toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'target',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach-ecosystems',
      'npm,pypi',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should fail when --reach-ecosystems with comma-separated values is used without --reach',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const output = stdout + stderr
      expect(output).toContain(
        'Reachability analysis flags require --reach to be enabled',
      )
      expect(output).toContain('add --reach flag to use --reach-* options')
      expect(
        code,
        'should exit with non-zero code when validation fails',
      ).not.toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'target',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach-exclude-paths',
      'node_modules,dist',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should fail when --reach-exclude-paths with comma-separated values is used without --reach',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const output = stdout + stderr
      expect(output).toContain(
        'Reachability analysis flags require --reach to be enabled',
      )
      expect(output).toContain('add --reach flag to use --reach-* options')
      expect(
        code,
        'should exit with non-zero code when validation fails',
      ).not.toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'test/fixtures/commands/scan/simple-npm',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach',
      '--reach-ecosystems',
      'npm,invalid-ecosystem',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should fail when --reach-ecosystems contains invalid values',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const output = stdout + stderr
      expect(output).toContain('Invalid ecosystem: "invalid-ecosystem"')
      expect(
        code,
        'should exit with non-zero code when invalid ecosystem is provided',
      ).not.toBe(0)
    },
  )

  cmdit(
    ['scann', 'create', FLAG_HELP],
    'should suggest similar command for typos',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const output = stdout + stderr
      expect(output).toContain('Unknown command "scann". Did you mean "scan"?')
      expect(
        code,
        'should exit with non-zero code when command is not found',
      ).toBe(2)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      path.join(fixtureBaseDir, 'nonexistent'),
      FLAG_ORG,
      'test-org',
      FLAG_CONFIG,
      '{"apiToken":"fake-token"}',
    ],
    'should show helpful error message for directories with no manifest files',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const output = stdout + stderr
      // With SDK v4 the supported-manifest-files lookup is org-scoped, so an
      // invalid token now fails at authentication before the glob runs; a valid
      // token still reaches the "no eligible files" message on an empty dir.
      expect(output).toMatch(
        /found no eligible files to scan|An error was thrown while requesting|Socket API error|Authentication failed/,
      )
      expect(
        code,
        'should exit with non-zero code when no files found',
      ).not.toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'test/fixtures/commands/scan/simple-npm',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach',
      '--reach-analysis-memory-limit',
      '1',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should succeed with minimal positive reachability memory limit',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(code, 'should exit with code 0').toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'test/fixtures/commands/scan/simple-npm',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach',
      '--reach-analysis-timeout',
      '0',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should succeed with zero timeout (unlimited)',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(code, 'should exit with code 0').toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'test/fixtures/commands/scan/simple-npm',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach',
      '--reach-ecosystems',
      'npm,invalid,pypi',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should fail when invalid ecosystem mixed with valid ones in --reach mode',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const output = stdout + stderr
      expect(output).toContain('Invalid ecosystem: "invalid"')
      expect(
        code,
        'should exit with non-zero code when invalid ecosystem provided',
      ).not.toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'test/fixtures/commands/scan/simple-npm',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach',
      '--reach-ecosystems',
      'npm',
      '--reach-exclude-paths',
      'vendor,build,dist,target',
      '--reach-analysis-memory-limit',
      '16384',
      '--reach-analysis-timeout',
      '7200',
      '--reach-disable-analytics',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should succeed with comprehensive reachability configuration',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(code, 'should exit with code 0 when all flags are valid').toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'test/fixtures/commands/scan/simple-npm',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach',
      '--json',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should succeed with --reach and --json output format',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(code, 'should exit with code 0').toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'test/fixtures/commands/scan/simple-npm',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach',
      '--markdown',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should succeed with --reach and --markdown output format',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(code, 'should exit with code 0').toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'test/fixtures/commands/scan/simple-npm',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach',
      '--json',
      '--markdown',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should fail when both --json and --markdown are used with --reach',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      const output = stdout + stderr
      expect(output).toContain('The json and markdown flags cannot be both set')
      expect(
        code,
        'should exit with non-zero code when conflicting flags are used',
      ).not.toBe(0)
    },
  )

  cmdit(
    [
      'scan',
      'create',
      FLAG_ORG,
      'fakeOrg',
      'test/fixtures/commands/scan/simple-npm',
      FLAG_DRY_RUN,
      '--repo',
      'xyz',
      '--branch',
      'abc',
      '--reach',
      '--read-only',
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should succeed when combining --reach with --read-only',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(code, 'should exit with code 0').toBe(0)
    },
  )
})
