# Socket CLI

[![Socket Badge](https://socket.dev/api/badge/npm/package/socket)](https://socket.dev/npm/package/socket) <!-- coverage-badge:start --><picture><img src="assets/coverage.svg?v=4b7ce6d0e5bf" height="20" alt="Coverage" /></picture><!-- coverage-badge:end -->

[![Follow @SocketSecurity](assets/badge-follow-x.svg)](https://twitter.com/SocketSecurity)
[![Follow @socket.dev on Bluesky](assets/badge-follow-bluesky.svg)](https://bsky.app/profile/socket.dev)

CLI for [Socket.dev](https://socket.dev) — scan dependencies, audit packages, apply security patches, and gate installs from your terminal or CI. This is the 1.x line of the published `socket` package on npm.

## Install

```bash
npm install -g socket
socket --help
```

The `-g` flag installs Socket globally. Node version managers such as
[fnm](https://github.com/Schniz/fnm), [mise](https://mise.jdx.dev/), and
[nvm](https://github.com/nvm-sh/nvm) can use separate Node installations. If `socket`
is missing after switching versions, run `npm install -g socket` with that Node
version active.

Use Node.js 18.20.8 or later to run the CLI. To run `socket optimize` in an
npm project, use npm 10.8.2 or later.

### Bash tab completion

Run `socket install completion` to add a file Bash Completion can load.
The command also prints what to run to register completion in your current
shell, including on systems without Bash Completion.

### Native release candidate

The native release candidate runs without Node.js. The installer requires
`curl` and `jq` and supports Apple silicon and glibc Linux on x64 and ARM64.

```sh
curl -fsSL https://install.socket.dev/cli | sh
```

If the release lookup fails, install the published RC directly.

```sh
curl -fsSL https://install.socket.dev/cli | SOCKET_CLI_VERSION=2.1.1-rc.1 sh
```

The installer verifies the binary's SHA-256 checksum and installs it to
`~/.local/bin/socket`. Make sure `~/.local/bin` is on your `PATH`. You can also
download a native binary from [GitHub Releases](https://github.com/SocketDev/socket-cli/releases).

The native installer sets up Bash completion on a fresh install and refreshes
existing Socket completion on upgrade.

Run `socket --help` to browse commands or `socket --help-text` to print all help.
Use `-n` or `--no-interactive` to skip prompts and menus. Neither means yes.
CI and agents do this by default. Agents also get full text help.
Use `--header=full` (default), `--header=compact` (default in CI), or
`--no-header`. Both `--header=no` and `--header=none` hide the header.

The native RC uses `sfw` on your `PATH` if present. If absent,
it runs the built-in Free edition. Set `SOCKET_CLI_API_TOKEN` or
`SOCKET_API_TOKEN` for Enterprise. Saved logins stay private to the CLI.
For example, `socket pip install requests` runs `sfw pip install requests`.

Socket reads `--help`, `-h`, `--dry-run`, `--header`, `--no-header`, and `--no-spinner`
when they come first. Use `--` to pass them to the tool. For example,
`socket pip -- --help` shows pip’s help.

| Ecosystem | Socket commands |
| --- | --- |
| JavaScript | `socket npm`, `socket npx`, `socket pnpm`, `socket yarn` |
| Python | `socket pip`, `socket uv` |
| Rust | `socket cargo` |
| Go (Enterprise, Linux) | `socket go` |
| Ruby (Enterprise) | `socket gem`, `socket bundle`, `socket bundler` |
| .NET (Enterprise) | `socket nuget` |

You cannot use this mode with Maven, Gradle, or Poetry. [Firewall support matrix](https://github.com/SocketDev/firewall-release/wiki#support-matrix)

In a terminal, the RC checks GitHub Releases while you work. On a later run,
it tells you once about each new build it finds for your system.
The v1 CLI uses its own wrappers and checks npm for updates.

#### Verify a native download

For a [GitHub release](https://github.com/SocketDev/socket-cli/releases)
with `SHA256SUMS`, check the file before you run it. Older releases may
only be available through npm. Set `file` to the
download name and `commit` to the full commit ID for the release tag.
Use the [GitHub CLI](https://cli.github.com/) to check who built it.

```sh
gh attestation verify "$file" --repo SocketDev/socket-cli \
  --signer-workflow SocketDev/socket-cli/.github/workflows/publish-npm.yml \
  --source-ref refs/heads/v1.x --source-digest "$commit"
```

If the check fails or the build record is missing, stop.

## Usage

### Commands

See the [Command reference](docs/commands/README.md) for usage guides.

- `socket npm [args...]` and `socket npx [args...]` - Wraps npm/npx with Socket security scanning

- `socket fix` - Fix CVEs in dependencies

- `socket deps` - List dependencies recorded for your organization

- `socket cdxgen [command]` - Run [cdxgen](https://cyclonedx.github.io/cdxgen/#/?id=getting-started) for SBOM generation

- `socket patch` - Scan for, apply, and manage Socket security patches for vulnerable dependencies

- `socket optimize` - Optimize dependencies with [`@socketregistry`](https://github.com/SocketDev/socket-registry) overrides

#### Patch subcommands

| Command | Description |
|---------|-------------|
| `socket patch scan` | Find and apply available patches (preview with `--dry-run`) |
| `socket patch get <uuid> --org <slug> --save-only` | Download and record a patch for agent-mode apply |
| `socket patch apply` | Apply downloaded patches to `node_modules` |
| `socket patch rollback [purl\|uuid]` | Rollback patches and restore original files |
| `socket patch list [--json]` | List all patches in the local manifest |
| `socket patch remove <purl\|uuid>` | Remove a patch from the manifest (rolls back by default) |
| `socket patch repair` | Download missing blobs and clean up unused blobs |

**Quick start:**

```bash
# Preview and then apply hosted lockfile changes.
socket patch scan --dry-run
socket patch scan

# Or download a specific patch by UUID.
socket patch get <uuid> --org <org-slug> --save-only
socket patch apply

# Agent mode records and applies patches to installed files.
socket patch scan --mode agent
socket patch apply
```

Free patches work without authentication. For paid patches, set `SOCKET_CLI_API_TOKEN` and `SOCKET_CLI_ORG_SLUG`.

Run `socket login` and choose an access level. **Read** lets you look up
packages, alerts, and threats. Choose **Upload and compare scans** to run
`socket scan create`, `socket scan diff`, or `socket ci` on a repo you can
scan. Pick your org in the browser. Run `socket login` again to change access.

The native CLI shows a full-screen menu. The npm package shows the same
choices in a text prompt. With prompts off, the link grants read access only.

If the CLI prints a sign-in link, open it on the same computer. Keep the
command running until sign-in ends. For CI jobs with no browser, set
`SOCKET_CLI_API_TOKEN`.

### Aliases

All aliases support the flags and arguments of the commands they alias.

- `socket ci` - Alias for `socket scan create --report` (creates report and exits with error if unhealthy)

Use Socket Python CLI? [Try Socket CLI in one CI job](docs/migration/python-cli/README.md).

### Choosing scan manifests

Use `socket scan create . --excluded-ecosystems npm,pypi` to skip manifest
families, even for explicit file targets. Names come from your organization's
supported file list. This option also accepts repeated flags and JSON arrays.
Bazel targets and uv members generate their own inputs and cannot use this filter.

Use `--include-dirs coverage,node_modules` to search normally skipped
directories by name anywhere below each target. Other targets keep their usual
scope. Git and project ignore rules, `--exclude-paths`, and Python virtual
environment markers still apply. Including `node_modules` skips symlinked files
and directories across the scan, even when a linked file is an explicit target.

Use `--include-module-folders` to scan installed JavaScript dependencies in
`node_modules`, `bower_components`, and `jspm_packages`. Socket CLI already
searches `jspm_packages` by default. The same ignore rules apply to all three.

Use the same three filters with `socket ci`. For example, `socket ci
--include-module-folders --excluded-ecosystems pypi` scans installed modules
and skips Python manifests. A filtered CI run always scans, since an earlier
run may have used other filters.

### Scanning uv workspace members

Use `--uv-members` to scan selected directories of a uv workspace with the
versions pinned in the workspace's shared `uv.lock`:

```sh
socket scan create --uv-members ./packages/api ./packages/worker
```

Each TARGET is a directory with its own `pyproject.toml`. uv finds the
`uv.lock` in that directory or in its workspace root, so one scan can cover
members of several workspaces. The scan includes each target's transitive and
local workspace dependencies, all extras, and all dependency groups.
Dependencies used only by dependency groups are marked as development
dependencies. Unrelated members and the shared lockfile are not added to the
scan.

This mode requires uv on PATH with support for `uv export --format cyclonedx1.5`,
which uv currently treats as a preview feature. The export runs offline with
`--frozen`, so it uses the existing lockfile without resolving newer versions,
installing packages, or changing the project.

The CLI writes a `socket-uv-cdx.json` SBOM into each target directory, uploads
only those SBOMs in place of regular manifest discovery, and removes them after
the scan, including on failure, Ctrl-C, or SIGTERM. It stops if that file
already exists.
`--read-only` prepares the SBOMs without uploading them, and `--dry-run`
validates the options without running uv.

With `--reach`, pass a single target. Reachability analysis then runs on that
member's directory. `--uv-members` cannot be combined with `--auto-manifest` or
`--dynamic-sbom-inference`.

### Reachability analysis

Socket reachability analysis comes in three forms:

- **Full application reachability** (formerly Tier 1): Analyzes your application together with its dependencies to determine whether vulnerable code is actually invoked from your code through the full dependency graph — the highest-precision reachability analysis. Run it with `socket scan create --reach`.
- **Precomputed reachability** (formerly Tier 2): Determines whether vulnerable code in transitive dependencies is reachable through your direct dependencies, using precomputed static analysis of dependency chains (no access to your application code required). In the CLI this is the fallback used when full application reachability cannot complete (see the `--reach-continue-on-*` flags).
- **Dependency reachability** (formerly Tier 3): Package-level filtering that detects which dependencies are actually used, so CVEs in unused/dead dependencies can be filtered out.

As in the Socket Python CLI, pass `--reach-min-severity` to focus full
reachability analysis on vulnerabilities at or above a severity. For example,
`socket scan create . --reach --reach-min-severity high` checks high and
critical vulnerabilities. The same flag works with `socket scan reach`. Choose
`info`, `low`, `moderate`, `high`, or `critical`. By default, every level
qualifies. Vulnerabilities without a severity still qualify at any setting.
Your scan policy and package alerts stay the same.

#### Network access

Full application reachability (`socket scan reach`, `socket scan create --reach`) downloads its analysis engine, the Coana CLI, on each run and installs your project's dependencies to analyze them. On a restricted network, allow:

| Host | Used for | If blocked |
|---|---|---|
| `api.socket.dev` | Socket API calls, and a signed URL for the engine download | The command fails |
| `storage.googleapis.com` | Downloading the engine and its analyzers (about 120 MB) | The command fails with `Failed to get the Coana CLI <version>: getaddrinfo ENOTFOUND storage.googleapis.com` |
| The package registry of each scanned ecosystem, for example `registry.npmjs.org` | Installing your project's dependencies for analysis | The analysis still completes, but the affected vulnerabilities are reported as `INSTALL ERROR` with no reachability result |

The registry row does not apply when your dependencies are already installed in the scanned directory, for example a `node_modules` directory from an earlier `npm ci`.

The engine caches its analyzers in `$XDG_CACHE_HOME/socket/coana` (`~/.cache/socket/coana` by default). Persist that directory between CI runs to skip downloading them again.

**Behind an HTTP(S) proxy**, set `NODE_USE_ENV_PROXY=1` along with `HTTPS_PROXY`. The CLI does not currently route its own requests through `HTTPS_PROXY` or `SOCKET_CLI_API_PROXY`, and fails with `getaddrinfo EAI_AGAIN api.socket.dev`. `NODE_USE_ENV_PROXY=1` (Node.js 22.21 or later) makes Node.js send them through the proxy:

```bash
HTTPS_PROXY=http://proxy.example.com:3128 NODE_USE_ENV_PROXY=1 socket scan reach .
```

### Flags

#### Output flags

- `--json` - Output as JSON
- `--markdown` - Output as Markdown

#### Other flags

- `--dry-run` - Run without uploading
- `--debug` - Show debug output
- `--help` - Show help
- `--max-old-space-size` - Set Node.js memory limit
- `--max-semi-space-size` - Set Node.js heap size
- `--version` - Show version

### Configuration files

Socket CLI reads [`socket.yml`](https://docs.socket.dev/docs/socket-yml) configuration files.
Supports version 2 format with `projectIgnorePaths` for excluding files from reports.

### Environment variables

- `NO_UPDATE_NOTIFIER` - Disable the startup update check and notice
- `SOCKET_CLI_ACCEPT_RISKS` - Accept npm/npx risks
- `SOCKET_CLI_ALLOW_PIP_OPTIONS` - Set to `1` to allow file includes (`-r`, `-c`), HTTP(S) package indexes, `--no-index`, and SHA-256/384/512 hashes when converting a trusted Conda manifest.
- `SOCKET_CLI_API_TOKEN` - Socket API token
- `SOCKET_CLI_CONFIG` - JSON configuration object
- `SOCKET_CLI_FORCE_UPDATE_NOTIFIER` - Bypass the startup update-check cache
- `SOCKET_CLI_GITHUB_API_URL` - GitHub API base URL
- `SOCKET_CLI_GITHUB_TOKEN` - GitHub token with repo access (alias: `GITHUB_TOKEN`)
- `SOCKET_CLI_GIT_USER_EMAIL` - Git user email (default: `github-actions[bot]@users.noreply.github.com`)
- `SOCKET_CLI_GIT_USER_NAME` - Git user name (default: `github-actions[bot]`)
- `SOCKET_CLI_NO_API_TOKEN` - Disable default API token
- `SOCKET_CLI_NPM_PATH` - Path to npm directory
- `SOCKET_CLI_ORG_SLUG` - Socket organization slug
- `SOCKET_CLI_SOCKET_PATCH_PATH` - Path to an executable socket-patch binary for standalone builds
- `SOCKET_CLI_VIEW_ALL_RISKS` - Show all npm/npx risks
- `SOCKET_COANA_MIRROR_URL` - https mirror to download the reachability engine from

### See also

- [Find the Socket CLI command for your Python job](docs/migration/python-cli/workflow-matrix.md)
- [Socket API Reference](https://docs.socket.dev/reference)
- [Socket GitHub App](https://github.com/apps/socket-security)
- [`@socketsecurity/sdk`](https://github.com/SocketDev/socket-sdk-js)

## Development

Run locally:

```bash
npm install
npm run build
npm exec socket
```

### Add an npm override

In Claude Code, run [`/make-override`](.claude/skills/make-override/SKILL.md)
with the npm package name and an optional version. The skill checks the
license and guides you through writing the replacement and its tests.

Run `pnpm run check:overrides` from the repo root to check the local packages.
The native CLI packs these files when you build it. The npm CLI still uses
published packages. With `--pin`, it picks the exact version in the
[package list](src/utils/registry-manifest.json).
See [how to use an override](docs/commands/optimize.md).

Before you change a pin, [test the npm release](.claude/skills/make-override/references/checks.md#check-a-published-version)
in a clean app.

### Check image assets

Run `pnpm install --frozen-lockfile` with the repo’s development Node version.
Use `pnpm run check:assets` to check PNGs and SVGs across the checkout.
Use `pnpm run assets:optimize` to write smaller files. Both commands accept
a file or directory, such as `pnpm run check:assets assets`.

Before saving a smaller static SVG, Sharp renders both versions at 1× and 2×.
Every RGBA byte must match at both sizes. On failure, the check reports the
first changed pixel and the BlazeDiff count. Termless applies this check to
each checkpoint before building an animation.

Run `pnpm run logo:edit --serve` to open the header designer. **Save design**
writes a JSON file to your system temp folder and fills in the rebuild command.

Run `pnpm run snapshots:header-gleam` after changing the header design.
It builds the PNGs in `scripts/refresh/header` and one 120 FPS sprite sheet
with lighting masks in `src/utils/terminal/header/sprites.generated.json`.
The CLI and Help preview skip frames on slower displays. The gleam and
particle loop keep their own timing.

Header sprites and PNG snapshots must keep every pixel. Other PNGs can use
Slimdeer if each color channel and alpha score at least 0.99 on SSIM and
BlazeDiff finds zero pixels above its 0.05 threshold. The smallest file that
passes its checks wins. Oxipng wins a tie. If every smaller candidate fails,
the original stays in place. Images with animation or custom color profiles
keep their original bytes when the check cannot verify them.
Pass `--lossless` to require exact pixels for every PNG. The first lossless
run downloads and verifies Oxipng 10.2.1, then caches it for later runs.
Run `pnpm run test:assets` for the image and sprite unit tests.

### Development environment variables

- `SOCKET_CLI_API_BASE_URL` - API base URL (default: `https://api.socket.dev/v0/`)
- `SOCKET_CLI_API_PROXY` - Proxy for API requests (aliases: `HTTPS_PROXY`, `https_proxy`, `HTTP_PROXY`, `http_proxy`). Currently not applied to API requests; see [Network access](#network-access) for the `NODE_USE_ENV_PROXY=1` workaround
- `SOCKET_CLI_API_TIMEOUT` - API request timeout in milliseconds
- `SOCKET_CLI_DEBUG` - Enable debug logging
- `DEBUG` - Enable [`debug`](https://socket.dev/npm/package/debug) package logging

## License

MIT

<br/>
<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/socket-combomark-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/socket-combomark-light.svg">
    <img width="324" height="104" alt="Socket" src="assets/socket-combomark-light.svg">
  </picture>
</div>
